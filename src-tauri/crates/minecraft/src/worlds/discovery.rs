use super::dimensions::{has_nether, has_the_end};
use super::error::WorldError;
use super::level_dat::{parse_level_dat, read_external_world_seed};
use super::models::WorldSummary;
use base64::engine::general_purpose::STANDARD as BASE64;
use base64::Engine;
use std::collections::HashMap;
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::{Mutex, OnceLock};
use std::time::UNIX_EPOCH;

#[derive(Clone, Copy)]
struct CachedWorldSize {
    level_dat_modified_ns: u128,
    level_dat_len: u64,
    size_bytes: u64,
}

fn world_size_cache() -> &'static Mutex<HashMap<PathBuf, CachedWorldSize>> {
    static CACHE: OnceLock<Mutex<HashMap<PathBuf, CachedWorldSize>>> = OnceLock::new();
    CACHE.get_or_init(|| Mutex::new(HashMap::new()))
}

fn cached_dir_size(world_dir: &Path, level_dat: &Path) -> u64 {
    let stamp = fs::metadata(level_dat).ok().and_then(|meta| {
        let modified = meta.modified().ok()?.duration_since(UNIX_EPOCH).ok()?;
        Some((modified.as_nanos(), meta.len()))
    });
    if let Some((modified_ns, len)) = stamp {
        if let Ok(cache) = world_size_cache().lock() {
            if let Some(entry) = cache.get(world_dir) {
                if entry.level_dat_modified_ns == modified_ns && entry.level_dat_len == len {
                    return entry.size_bytes;
                }
            }
        }
        let size_bytes = calculate_dir_size(world_dir);
        if let Ok(mut cache) = world_size_cache().lock() {
            if cache.len() >= 256 {
                cache.clear();
            }
            cache.insert(
                world_dir.to_path_buf(),
                CachedWorldSize {
                    level_dat_modified_ns: modified_ns,
                    level_dat_len: len,
                    size_bytes,
                },
            );
        }
        return size_bytes;
    }
    calculate_dir_size(world_dir)
}

pub fn calculate_dir_size(path: &Path) -> u64 {
    let mut total = 0u64;
    let Ok(entries) = fs::read_dir(path) else {
        return 0;
    };
    for entry in entries.flatten() {
        let Ok(file_type) = entry.file_type() else {
            continue;
        };
        if file_type.is_symlink() {
            continue;
        }
        if file_type.is_file() {
            if let Ok(meta) = entry.metadata() {
                total += meta.len();
            }
        } else if file_type.is_dir() {
            total += calculate_dir_size(&entry.path());
        }
    }
    total
}

pub fn inspect_single_world(
    world_dir: &Path,
    instance_id: &str,
    instance_name: &str,
) -> Result<Option<WorldSummary>, WorldError> {
    if !world_dir.is_dir() {
        return Ok(None);
    }

    let folder_name = world_dir
        .file_name()
        .map(|name| name.to_string_lossy().into_owned())
        .unwrap_or_default();
    if folder_name.is_empty()
        || folder_name == "qp_world"
        || folder_name.starts_with(".qp_")
        || folder_name.starts_with(".staging_")
        || folder_name == ".ingot-trash"
    {
        return Ok(None);
    }

    let level_dat = world_dir.join("level.dat");
    if !level_dat.is_file() {
        return Ok(None);
    }

    let level_bytes = fs::read(&level_dat).unwrap_or_default();
    let parsed = parse_level_dat(&level_bytes, &folder_name).unwrap_or_else(|_| {
        super::level_dat::ParsedLevelDat {
            display_name: folder_name.clone(),
            game_mode: "Survival".to_string(),
            is_hardcore: false,
            seed: None,
            last_played: None,
            version_name: None,
        }
    });

    const MAX_WORLD_ICON_BYTES: u64 = 512 * 1024;
    let mut icon = None;
    let icon_path = world_dir.join("icon.png");
    if let Ok(meta) = fs::metadata(&icon_path) {
        if meta.is_file() && meta.len() <= MAX_WORLD_ICON_BYTES {
            if let Ok(icon_bytes) = fs::read(&icon_path) {
                let b64 = BASE64.encode(&icon_bytes);
                icon = Some(format!("data:image/png;base64,{b64}"));
            }
        }
    }

    let size_bytes = cached_dir_size(world_dir, &level_dat);
    let nether_present = has_nether(world_dir);
    let the_end_present = has_the_end(world_dir);
    let seed = parsed.seed.or_else(|| read_external_world_seed(world_dir));

    Ok(Some(WorldSummary {
        folder_name,
        display_name: parsed.display_name,
        instance_id: instance_id.to_string(),
        instance_name: instance_name.to_string(),
        game_mode: parsed.game_mode,
        is_hardcore: parsed.is_hardcore,
        seed,
        last_played: parsed.last_played,
        size_bytes,
        version_name: parsed.version_name,
        icon,
        has_nether: nether_present,
        has_the_end: the_end_present,
    }))
}

pub fn get_instance_worlds(
    instance_dir: &Path,
    instance_id: &str,
    instance_name: &str,
) -> Result<Vec<WorldSummary>, WorldError> {
    let saves_dir = instance_dir.join("saves");
    if !saves_dir.is_dir() {
        return Ok(Vec::new());
    }

    let entries = fs::read_dir(&saves_dir)?;
    let mut worlds = Vec::new();

    for entry in entries.flatten() {
        if let Some(world) = inspect_single_world(&entry.path(), instance_id, instance_name)? {
            worlds.push(world);
        }
    }

    worlds.sort_by_key(|w| std::cmp::Reverse(w.last_played));
    Ok(worlds)
}
