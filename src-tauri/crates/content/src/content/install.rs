//! Installation routines for individual content files and full modpack instances.
use super::error::ContentError;
use ingot_minecraft::instance::{self, InstanceConfig, ModLoaderType};
use serde::Deserialize;
use std::{
    collections::HashMap,
    fs,
    io::{Read, Seek},
    path::Path,
};
use zip::ZipArchive;

pub(crate) mod atlauncher_pack;
mod curseforge_pack;
mod curseforge_resolver;
pub(crate) mod ftb_pack;
mod modrinth_pack;
pub(crate) mod pack;
#[cfg(test)]
mod pack_tests;
mod support;
pub(crate) mod technic_pack;

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct ModrinthIndex {
    pub(crate) name: Option<String>,
    pub(crate) dependencies: Option<HashMap<String, String>>,
    pub(crate) files: Option<Vec<ModrinthIndexFile>>,
}

#[derive(Debug, Deserialize)]
pub(crate) struct ModrinthIndexFile {
    pub(crate) path: String,
    pub(crate) downloads: Vec<String>,
    #[serde(flatten)]
    integrity: support::Integrity,
    pub(super) env: Option<HashMap<String, String>>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct CurseForgeManifest {
    pub(crate) minecraft: CurseForgeManifestMinecraft,
    pub(crate) name: Option<String>,
    pub(crate) files: Option<Vec<CurseForgeManifestFile>>,
    pub(crate) overrides: Option<String>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct CurseForgeManifestMinecraft {
    pub(crate) version: String,
    pub(crate) mod_loaders: Option<Vec<CurseForgeManifestModLoader>>,
}

#[derive(Debug, Deserialize)]
pub(crate) struct CurseForgeManifestModLoader {
    pub(crate) id: String,
}

#[derive(Debug, Deserialize)]
pub(crate) struct CurseForgeManifestFile {
    #[serde(rename = "projectID")]
    pub(crate) project_id: u32,
    #[serde(rename = "fileID")]
    pub(crate) file_id: u32,
}

/// Maps content project type string to the appropriate target subfolder within an instance.
pub(crate) fn target_subfolder_for_project_type(project_type: &str) -> &'static str {
    match project_type.to_lowercase().as_str() {
        "mod" => "mods",
        "resourcepack" => "resourcepacks",
        "shader" => "shaderpacks",
        _ => "mods",
    }
}

/// Parses the loader type and optional loader version from Modrinth dependencies.
pub(crate) fn parse_modrinth_loader(
    deps: &HashMap<String, String>,
) -> (ModLoaderType, Option<String>) {
    if let Some(lv) = deps.get("fabric-loader") {
        (ModLoaderType::Fabric, Some(lv.clone()))
    } else if let Some(lv) = deps.get("forge") {
        (ModLoaderType::Forge, Some(lv.clone()))
    } else if let Some(lv) = deps.get("neoforge") {
        (ModLoaderType::NeoForge, Some(lv.clone()))
    } else if let Some(lv) = deps.get("quilt-loader") {
        (ModLoaderType::Quilt, Some(lv.clone()))
    } else {
        (ModLoaderType::Vanilla, None)
    }
}

/// Parses the loader type and optional loader version from CurseForge manifest loaders.
pub(crate) fn parse_curseforge_loader(
    loaders: &[CurseForgeManifestModLoader],
) -> (ModLoaderType, Option<String>) {
    let Some(primary) = loaders.first() else {
        return (ModLoaderType::Vanilla, None);
    };

    let id = primary.id.to_lowercase();
    if let Some(ver) = id.strip_prefix("fabric-") {
        (ModLoaderType::Fabric, Some(ver.to_string()))
    } else if let Some(ver) = id.strip_prefix("forge-") {
        (ModLoaderType::Forge, Some(ver.to_string()))
    } else if let Some(ver) = id.strip_prefix("neoforge-") {
        (ModLoaderType::NeoForge, Some(ver.to_string()))
    } else if let Some(ver) = id.strip_prefix("quilt-") {
        (ModLoaderType::Quilt, Some(ver.to_string()))
    } else {
        (ModLoaderType::Vanilla, None)
    }
}

/// Constructs a fallback CDN URL for a CurseForge file if none was directly provided.
#[cfg(test)]
pub(crate) fn construct_curseforge_cdn_url(file_id: u32, file_name: &str) -> String {
    curseforge_resolver::construct_curseforge_cdn_url_with_base(
        curseforge_resolver::DEFAULT_CURSEFORGE_CDN_BASE,
        file_id,
        file_name,
    )
}

/// Extracts overrides directory from a modpack archive to the target instance directory.
pub(crate) fn extract_zip_overrides<R: Read + Seek>(
    zip: &mut ZipArchive<R>,
    prefixes: &[&str],
    dest_dir: &Path,
) -> Result<(), std::io::Error> {
    for i in 0..zip.len() {
        let mut file = zip.by_index(i).map_err(std::io::Error::other)?;

        let file_name = file.name().to_string();
        let subpath = prefixes
            .iter()
            .find_map(|prefix| file_name.strip_prefix(*prefix));

        let Some(subpath) = subpath else {
            continue;
        };
        let subpath = subpath.trim_end_matches('/');
        if subpath.is_empty() {
            continue;
        }
        if let Some(mode) = file.unix_mode() {
            let kind = mode & 0o170000;
            if kind != 0 && kind != 0o100000 && kind != 0o040000 {
                return Err(std::io::Error::other(
                    "Modpack overrides must contain plain files or directories",
                ));
            }
        }
        let out_path = ingot_core::safe_enclosed_path(dest_dir, subpath)
            .ok_or_else(|| std::io::Error::other("Unsafe modpack override path"))?;

        if file.is_dir() {
            fs::create_dir_all(&out_path)?;
        } else {
            if let Some(parent) = out_path.parent() {
                fs::create_dir_all(parent)?;
            }
            let mut outfile = fs::File::create(&out_path)?;
            // Technic and legacy modpack archives often contain entries with invalid header CRC32
            // checksums despite valid uncompressed payload bytes. Since Crc32Reader only returns
            // this error at EOF after writing all uncompressed bytes, we tolerate it.
            if let Err(error) = std::io::copy(&mut file, &mut outfile) {
                if !support::is_invalid_checksum_error(&error) {
                    return Err(error);
                }
            }
            outfile.sync_all()?;
        }
    }
    Ok(())
}

/// Installs a single content file (mod, resource pack, or shader) into an instance directory.
pub async fn install_content_file(
    client: &reqwest::Client,
    instance_dir: &Path,
    project_type: &str,
    download_url: &str,
    filename: &str,
) -> Result<String, ContentError> {
    install_content_file_with_policy(
        client,
        instance_dir,
        project_type,
        download_url,
        filename,
        ContentPublication::Replace,
    )
    .await
}

pub async fn install_new_content_file(
    client: &reqwest::Client,
    instance_dir: &Path,
    project_type: &str,
    download_url: &str,
    filename: &str,
) -> Result<String, ContentError> {
    install_content_file_with_policy(
        client,
        instance_dir,
        project_type,
        download_url,
        filename,
        ContentPublication::Create,
    )
    .await
}

#[derive(Clone, Copy)]
enum ContentPublication {
    Replace,
    Create,
}

async fn install_content_file_with_policy(
    client: &reqwest::Client,
    instance_dir: &Path,
    project_type: &str,
    download_url: &str,
    filename: &str,
    publication: ContentPublication,
) -> Result<String, ContentError> {
    let subfolder = target_subfolder_for_project_type(project_type);
    let directory = instance_dir.join(subfolder);
    let filename = filename.to_owned();
    let clean_name = filename.clone();
    let target_file = tokio::task::spawn_blocking(move || {
        let target = ingot_core::safe_enclosed_filename(&directory, &filename)
            .ok_or_else(|| ContentError::InvalidFilename(filename.clone()))?;
        fs::create_dir_all(&directory).map_err(ContentError::Io)?;

        if matches!(publication, ContentPublication::Create) {
            match fs::symlink_metadata(&target) {
                Ok(_) => return Err(ContentError::FileAlreadyExists(filename)),
                Err(error) if error.kind() == std::io::ErrorKind::NotFound => {}
                Err(error) => return Err(ContentError::Io(error)),
            }
        }

        Ok::<_, ContentError>(target)
    })
    .await
    .map_err(ContentError::Task)??;

    let bytes = support::fetch(client, download_url).await?;
    tokio::task::spawn_blocking(move || match publication {
        ContentPublication::Replace => publish_content_file(&target_file, &bytes),
        ContentPublication::Create => publish_new_content_file(&target_file, &bytes),
    })
    .await
    .map_err(ContentError::Task)??;

    Ok(format!("Installed {clean_name} into {subfolder}"))
}

fn publish_new_content_file(destination: &Path, bytes: &[u8]) -> Result<(), ContentError> {
    use std::io::Write;

    let directory = destination
        .parent()
        .ok_or(ContentError::MissingField("destination directory"))?;
    let filename = destination
        .file_name()
        .ok_or(ContentError::MissingField("destination filename"))?
        .to_string_lossy()
        .into_owned();

    let mut staged = tempfile::NamedTempFile::new_in(directory).map_err(ContentError::Io)?;
    staged.write_all(bytes).map_err(ContentError::Io)?;
    staged.as_file().sync_all().map_err(ContentError::Io)?;

    staged.persist_noclobber(destination).map_err(|error| {
        if error.error.kind() == std::io::ErrorKind::AlreadyExists {
            return ContentError::FileAlreadyExists(filename);
        }
        ContentError::Io(error.error)
    })?;
    Ok(())
}

fn publish_content_file(destination: &Path, bytes: &[u8]) -> Result<(), ContentError> {
    use std::io::Write;
    let directory = destination
        .parent()
        .ok_or(ContentError::MissingField("destination directory"))?;
    let mut staged = tempfile::NamedTempFile::new_in(directory).map_err(ContentError::Io)?;
    staged.write_all(bytes).map_err(ContentError::Io)?;
    staged.as_file().sync_all().map_err(ContentError::Io)?;
    staged
        .persist(destination)
        .map_err(|error| ContentError::Io(error.error))?;
    Ok(())
}

pub struct ModpackInstaller {
    pub client: reqwest::Client,
    pub instances: std::sync::Arc<ingot_core::metadata::MetadataRepository<InstanceConfig>>,
    pub root: std::path::PathBuf,
    pub curseforge_base: String,
    pub on_progress: Option<ingot_minecraft::launcher::progress::ProgressCallback>,
}

impl ModpackInstaller {
    pub async fn install(
        &self,
        name: &str,
        source: &str,
        download_url: &str,
        filename: &str,
    ) -> Result<InstanceConfig, ContentError> {
        let bytes = support::fetch_with_progress(
            &self.client,
            download_url,
            "Installing Modpack",
            "Downloading modpack archive",
            self.on_progress.as_ref(),
        )
        .await?;
        let prepared = pack::prepare_modpack(pack::PrepareModpackParams {
            client: &self.client,
            curseforge_base: &self.curseforge_base,
            root: &self.root,
            bytes,
            source,
            filename,
            name,
            manifest_url: Some(download_url),
            on_progress: self.on_progress.as_ref(),
        })
        .await?;

        self.finalize_prepared(prepared).await
    }

    pub async fn install_local(
        &self,
        name: &str,
        archive_path: &Path,
    ) -> Result<InstanceConfig, ContentError> {
        let path = archive_path.to_owned();
        let (bytes, filename) = tokio::task::spawn_blocking(move || {
            let metadata = fs::symlink_metadata(&path).map_err(ContentError::Io)?;
            if !metadata.is_file() {
                return Err(ContentError::InvalidFilename(
                    path.to_string_lossy().into_owned(),
                ));
            }
            const MAX_LOCAL_PACK_BYTES: u64 = 512 * 1024 * 1024;
            if metadata.len() > MAX_LOCAL_PACK_BYTES {
                return Err(ContentError::Io(std::io::Error::new(
                    std::io::ErrorKind::InvalidData,
                    "Modpack archive exceeds the 512 MiB limit",
                )));
            }
            let filename = path
                .file_name()
                .and_then(|value| value.to_str())
                .ok_or_else(|| ContentError::InvalidFilename(path.to_string_lossy().into_owned()))?
                .to_owned();
            let bytes = fs::read(&path).map_err(ContentError::Io)?;
            Ok::<_, ContentError>((bytes, filename))
        })
        .await
        .map_err(ContentError::Task)??;

        let source = if filename.to_ascii_lowercase().ends_with(".mrpack") {
            "modrinth"
        } else {
            "curseforge"
        };
        let prepared = pack::prepare_modpack(pack::PrepareModpackParams {
            client: &self.client,
            curseforge_base: &self.curseforge_base,
            root: &self.root,
            bytes,
            source,
            filename: &filename,
            name,
            manifest_url: None,
            on_progress: self.on_progress.as_ref(),
        })
        .await?;

        self.finalize_prepared(prepared).await
    }

    async fn finalize_prepared(
        &self,
        mut prepared: pack::PreparedModpack,
    ) -> Result<InstanceConfig, ContentError> {
        if prepared.loader != ModLoaderType::Vanilla
            && prepared
                .loader_version
                .as_deref()
                .map(str::trim)
                .unwrap_or("")
                .is_empty()
        {
            if let Ok(versions) = ingot_minecraft::loader::fetch_loader_versions(
                &self.client,
                &prepared.loader,
                &prepared.game_version,
            )
            .await
            {
                if let Some(first) = versions.into_iter().next() {
                    prepared.loader_version = Some(first);
                }
            }
        }

        let config = instance::prepare_instance(
            prepared.name,
            prepared.game_version,
            prepared.loader,
            prepared.loader_version,
        )
        .map_err(ContentError::Instance)?;
        let repository = std::sync::Arc::clone(&self.instances);
        let root = self.root.clone();
        tokio::task::spawn_blocking(move || {
            // Publication owns the stage until the repository has recorded its outcome.
            let stage = prepared.stage;
            publish_modpack(&repository, &root, config, stage.path())
        })
        .await
        .map_err(ContentError::Task)?
    }
}

fn publish_modpack(
    repository: &ingot_core::metadata::MetadataRepository<InstanceConfig>,
    parent: &Path,
    config: InstanceConfig,
    staging: &Path,
) -> Result<InstanceConfig, ContentError> {
    let destination = ingot_core::safe_enclosed_filename(parent, &config.id)
        .ok_or_else(|| ContentError::InvalidFilename(config.id.clone()))?;
    repository
        .publish(
            staging,
            &destination,
            config.clone(),
            |records, candidate| {
                if records.iter().any(|record| record.id == candidate.id) {
                    return Err(ingot_core::metadata::MetadataError::Conflict(
                        "Instance already exists".into(),
                    ));
                }
                Ok(())
            },
        )
        .map_err(ContentError::Metadata)?;
    Ok(config)
}
