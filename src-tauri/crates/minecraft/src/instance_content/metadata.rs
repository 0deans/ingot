//! Archive and directory orchestration for extracting mod and pack content metadata.

mod parsers;

use std::collections::HashMap;
use std::fs::{self, File};
use std::io::{BufReader, Read};
use std::path::{Path, PathBuf};
use std::sync::{OnceLock, RwLock};
use std::time::SystemTime;

use ingot_artifacts::metadata::read_zip_text;

pub(super) use self::parsers::is_unexpanded_version_placeholder;
use self::parsers::{
    encode_png_data_url, pack_name_from_file_name, parse_bukkit_plugin_yml, parse_fabric_mod_json,
    parse_forge_mods_toml, parse_mcmod_info, parse_pack_mcmeta_description, parse_quilt_mod_json,
    ManifestParse, MAX_ICON_BYTES,
};
use super::models::ContentMetadata;

type ContentMetadataCacheKey = (PathBuf, bool, u64, Option<SystemTime>, bool);

const MAX_METADATA_CACHE_ENTRIES: usize = 2048;

fn metadata_cache() -> &'static RwLock<HashMap<ContentMetadataCacheKey, Option<ContentMetadata>>> {
    static CACHE: OnceLock<RwLock<HashMap<ContentMetadataCacheKey, Option<ContentMetadata>>>> =
        OnceLock::new();
    CACHE.get_or_init(|| RwLock::new(HashMap::new()))
}

pub fn read_content_metadata(path: &Path, is_pack: bool) -> Option<ContentMetadata> {
    read_content_metadata_with_options(path, is_pack, false)
}

pub fn read_content_metadata_with_options(
    path: &Path,
    is_pack: bool,
    skip_icon: bool,
) -> Option<ContentMetadata> {
    if is_pack {
        read_pack_metadata(path, skip_icon)
    } else {
        read_jar_metadata(path, skip_icon)
    }
}

pub fn read_content_metadata_cached(
    path: &Path,
    is_pack: bool,
    size_bytes: u64,
    modified_time: Option<SystemTime>,
    skip_icon: bool,
) -> Option<ContentMetadata> {
    let key = (
        path.to_path_buf(),
        is_pack,
        size_bytes,
        modified_time,
        skip_icon,
    );
    if modified_time.is_some() {
        if let Ok(guard) = metadata_cache().read() {
            if let Some(cached) = guard.get(&key) {
                return cached.clone();
            }
        }
    }

    let parsed = read_content_metadata_with_options(path, is_pack, skip_icon);
    if modified_time.is_some() {
        if let Ok(mut guard) = metadata_cache().write() {
            if guard.len() >= MAX_METADATA_CACHE_ENTRIES {
                guard.clear();
            }
            guard.insert(key, parsed.clone());
        }
    }
    parsed
}

fn read_zip_icon<R: Read + std::io::Seek>(
    zip: &mut zip::ZipArchive<R>,
    icon_path: &str,
) -> Option<String> {
    let clean = icon_path.trim_start_matches('/');
    let mut entry = zip.by_name(clean).ok()?;
    if entry.size() > MAX_ICON_BYTES as u64 {
        return None;
    }
    let mut bytes = Vec::new();
    entry.read_to_end(&mut bytes).ok()?;
    encode_png_data_url(&bytes)
}

fn apply_manifest_outcome<R: Read + std::io::Seek>(
    zip: &mut zip::ZipArchive<R>,
    outcome: ManifestParse,
    skip_icon: bool,
) -> Option<Option<ContentMetadata>> {
    match outcome {
        ManifestParse::Parsed(mut parsed) => {
            if !skip_icon {
                parsed.metadata.icon_data_url = parsed
                    .icon_candidates
                    .iter()
                    .find_map(|candidate| read_zip_icon(zip, candidate));
            }
            Some(Some(parsed.metadata))
        }
        ManifestParse::MissingRequired => Some(None),
        ManifestParse::NotMatched => None,
    }
}

fn read_jar_metadata(path: &Path, skip_icon: bool) -> Option<ContentMetadata> {
    let file = File::open(path).ok()?;
    let mut zip = zip::ZipArchive::new(BufReader::new(file)).ok()?;

    // 1. Fabric mod
    if let Some(text) = read_zip_text(&mut zip, "fabric.mod.json") {
        if let Some(result) =
            apply_manifest_outcome(&mut zip, parse_fabric_mod_json(&text), skip_icon)
        {
            return result;
        }
    }

    // 2. Quilt mod
    if let Some(text) = read_zip_text(&mut zip, "quilt.mod.json") {
        if let Some(result) =
            apply_manifest_outcome(&mut zip, parse_quilt_mod_json(&text), skip_icon)
        {
            return result;
        }
    }

    // 3. Forge (mods.toml) / NeoForge (neoforge.mods.toml)
    if let Some(toml_text) = read_zip_text(&mut zip, "META-INF/neoforge.mods.toml")
        .or_else(|| read_zip_text(&mut zip, "META-INF/mods.toml"))
    {
        let manifest_mf = read_zip_text(&mut zip, "META-INF/MANIFEST.MF");
        if let Some(result) = apply_manifest_outcome(
            &mut zip,
            parse_forge_mods_toml(&toml_text, manifest_mf.as_deref()),
            skip_icon,
        ) {
            return result;
        }
    }

    // 4. Legacy Forge mcmod.info
    if let Some(text) = read_zip_text(&mut zip, "mcmod.info") {
        let manifest_mf = read_zip_text(&mut zip, "META-INF/MANIFEST.MF");
        if let Some(result) = apply_manifest_outcome(
            &mut zip,
            parse_mcmod_info(&text, manifest_mf.as_deref()),
            skip_icon,
        ) {
            return result;
        }
    }

    // 5. Bukkit / Spigot / Paper plugins
    let yaml = read_zip_text(&mut zip, "paper-plugin.yml")
        .or_else(|| read_zip_text(&mut zip, "plugin.yml"))?;
    parse_bukkit_plugin_yml(&yaml)
}

fn read_pack_metadata(path: &Path, skip_icon: bool) -> Option<ContentMetadata> {
    let (description, icon_data_url, strip_zip_suffix) = if path.is_dir() {
        let mcmeta_text = fs::read_to_string(path.join("pack.mcmeta")).ok()?;
        let description = parse_pack_mcmeta_description(&mcmeta_text)?;
        let icon_data_url = if skip_icon {
            None
        } else {
            let icon_path = path.join("pack.png");
            fs::metadata(&icon_path)
                .ok()
                .filter(|meta| meta.is_file() && meta.len() <= MAX_ICON_BYTES as u64)
                .and_then(|_| fs::read(&icon_path).ok())
                .and_then(|bytes| encode_png_data_url(&bytes))
        };
        (description, icon_data_url, false)
    } else {
        let file = File::open(path).ok()?;
        let mut zip = zip::ZipArchive::new(BufReader::new(file)).ok()?;
        let mcmeta_text = read_zip_text(&mut zip, "pack.mcmeta")?;
        let description = parse_pack_mcmeta_description(&mcmeta_text)?;
        let icon_data_url = if skip_icon {
            None
        } else {
            read_zip_icon(&mut zip, "pack.png")
        };
        (description, icon_data_url, true)
    };

    let raw_name = path.file_name().map(|n| n.to_string_lossy().into_owned());
    let name = pack_name_from_file_name(raw_name.as_deref(), strip_zip_suffix);

    Some(ContentMetadata {
        name,
        mod_id: None,
        version: None,
        description,
        authors: Vec::new(),
        icon_data_url,
        dependencies: Vec::new(),
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Write;

    #[test]
    fn content_metadata_cache_skips_icon_when_requested_and_invalidates_on_change() {
        let dir = tempfile::tempdir().unwrap();
        let jar_path = dir.path().join("example.jar");
        {
            let file = File::create(&jar_path).unwrap();
            let mut zip = zip::ZipWriter::new(file);
            zip.start_file("fabric.mod.json", zip::write::SimpleFileOptions::default())
                .unwrap();
            zip.write_all(br#"{"id":"example","name":"Example Mod","version":"1.0.0"}"#)
                .unwrap();
            zip.finish().unwrap();
        }
        let meta1 = fs::metadata(&jar_path).unwrap();
        let parsed1 = read_content_metadata_cached(
            &jar_path,
            false,
            meta1.len(),
            meta1.modified().ok(),
            true,
        )
        .unwrap();
        assert_eq!(parsed1.name, "Example Mod");
        assert!(parsed1.icon_data_url.is_none());

        {
            let file = File::create(&jar_path).unwrap();
            let mut zip = zip::ZipWriter::new(file);
            zip.start_file("fabric.mod.json", zip::write::SimpleFileOptions::default())
                .unwrap();
            zip.write_all(br#"{"id":"example","name":"Example Mod Updated","version":"2.0.0"}"#)
                .unwrap();
            zip.finish().unwrap();
        }
        let meta2 = fs::metadata(&jar_path).unwrap();
        let parsed2 = read_content_metadata_cached(
            &jar_path,
            false,
            meta2.len(),
            meta2.modified().ok(),
            true,
        )
        .unwrap();
        assert_eq!(parsed2.name, "Example Mod Updated");
        assert_eq!(parsed2.version.as_deref(), Some("2.0.0"));
    }
}
