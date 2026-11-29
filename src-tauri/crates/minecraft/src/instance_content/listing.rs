use std::fs;
use std::path::{Path, PathBuf};
use std::time::{SystemTime, UNIX_EPOCH};

use super::dependencies::check_dependencies;
use super::error::InstanceContentError;
use super::file_name::ContentFileName;
use super::metadata::{is_unexpanded_version_placeholder, read_content_metadata_cached};
use super::models::{
    ContentCategory, ContentListResult, ContentMetadata, ContentOrigin, ContentState,
    InstalledContent,
};
use super::tracking::read_tracking;

struct PendingContentEntry {
    raw_name: String,
    base_name: String,
    path: PathBuf,
    size_bytes: u64,
    modified_at: u64,
    modified_time: Option<SystemTime>,
    state: ContentState,
    origin: ContentOrigin,
    skip_icon: bool,
}

fn origin_version_fallback(origin: &ContentOrigin) -> Option<String> {
    let raw = match origin {
        ContentOrigin::Tracked(tracked) => tracked.version_number.as_str(),
        ContentOrigin::Identified { version_number, .. } => version_number.as_str(),
        ContentOrigin::Unknown => return None,
    };
    let trimmed = raw.trim();
    if is_unexpanded_version_placeholder(trimmed) {
        return None;
    }
    Some(trimmed.to_string())
}

fn build_installed_content(
    entry: PendingContentEntry,
    category: ContentCategory,
    is_pack: bool,
) -> InstalledContent {
    let mut meta = read_content_metadata_cached(
        &entry.path,
        is_pack,
        entry.size_bytes,
        entry.modified_time,
        entry.skip_icon,
    )
    .unwrap_or_else(|| ContentMetadata {
        name: entry.base_name,
        mod_id: None,
        version: None,
        description: None,
        authors: Vec::new(),
        icon_data_url: None,
        dependencies: Vec::new(),
    });

    if meta.version.is_none() {
        meta.version = origin_version_fallback(&entry.origin);
    }

    InstalledContent {
        file_name: entry.raw_name,
        category,
        state: entry.state,
        size_bytes: entry.size_bytes,
        modified_at: entry.modified_at,
        metadata: meta,
        origin: entry.origin,
    }
}

pub fn list_content(
    instance_dir: &Path,
    category: ContentCategory,
) -> Result<ContentListResult, InstanceContentError> {
    let subfolder = category.default_subfolder();
    let folder_path = instance_dir.join(subfolder);

    let entries = match fs::read_dir(&folder_path) {
        Ok(e) => e,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => {
            return Ok(ContentListResult {
                items: Vec::new(),
                dependency_issues: Vec::new(),
            });
        }
        Err(e) => return Err(InstanceContentError::io(folder_path, e)),
    };

    let tracking = read_tracking(instance_dir).unwrap_or_default();
    let is_pack = category != ContentCategory::Mod;
    let mut pending = Vec::new();

    for entry_res in entries {
        let entry = match entry_res {
            Ok(e) => e,
            Err(_) => continue,
        };

        let raw_name = entry.file_name().to_string_lossy().into_owned();
        let parsed_name = match ContentFileName::parse(&raw_name, category) {
            Ok(name) => name,
            Err(_) => continue,
        };

        let fs_meta = match entry.metadata() {
            Ok(m) => m,
            Err(_) => continue,
        };

        // For mods, only files are valid.
        if category == ContentCategory::Mod && !fs_meta.is_file() {
            continue;
        }

        let state = if parsed_name.is_disabled() {
            ContentState::Disabled
        } else {
            ContentState::Enabled
        };

        let base_name = parsed_name.base_name().to_string();
        let tracked = tracking.get(&base_name).cloned();
        let skip_icon = tracked
            .as_ref()
            .and_then(|origin| origin.icon_url.as_ref())
            .is_some();
        let origin = tracked
            .map(ContentOrigin::Tracked)
            .unwrap_or(ContentOrigin::Unknown);

        let (size_bytes, modified_time) = if fs_meta.is_dir() {
            let entry_path = entry.path();
            let mcmeta = fs::metadata(entry_path.join("pack.mcmeta")).ok();
            let png = if skip_icon {
                None
            } else {
                fs::metadata(entry_path.join("pack.png")).ok()
            };
            let stamp_time = mcmeta
                .as_ref()
                .and_then(|m| m.modified().ok())
                .into_iter()
                .chain(png.as_ref().and_then(|m| m.modified().ok()))
                .max()
                .or_else(|| fs_meta.modified().ok());
            let stamp_size = mcmeta.as_ref().map(|m| m.len()).unwrap_or(0)
                + png.as_ref().map(|m| m.len()).unwrap_or(0);
            (stamp_size, stamp_time)
        } else {
            (fs_meta.len(), fs_meta.modified().ok())
        };
        let modified_at = modified_time
            .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
            .map(|d| d.as_secs())
            .unwrap_or(0);

        pending.push(PendingContentEntry {
            raw_name,
            base_name,
            path: entry.path(),
            size_bytes,
            modified_at,
            modified_time,
            state,
            origin,
            skip_icon,
        });
    }

    let mut items: Vec<InstalledContent> = if pending.len() >= 8 {
        let workers = std::thread::available_parallelism()
            .map(|count| count.get().min(6))
            .unwrap_or(4)
            .max(1);
        let chunk_size = pending.len().div_ceil(workers).max(1);
        let mut results: Vec<Vec<InstalledContent>> = Vec::with_capacity(workers);
        std::thread::scope(|scope| -> Result<(), InstanceContentError> {
            let mut handles = Vec::new();
            let mut remaining = pending;
            while !remaining.is_empty() {
                let take = remaining.len().min(chunk_size);
                let chunk: Vec<PendingContentEntry> = remaining.drain(..take).collect();
                handles.push(scope.spawn(move || {
                    chunk
                        .into_iter()
                        .map(|entry| build_installed_content(entry, category, is_pack))
                        .collect::<Vec<_>>()
                }));
            }
            for handle in handles {
                let chunk_items = handle.join().map_err(|_| {
                    InstanceContentError::Metadata("Content listing worker panicked".to_string())
                })?;
                results.push(chunk_items);
            }
            Ok(())
        })?;
        results.into_iter().flatten().collect()
    } else {
        pending
            .into_iter()
            .map(|entry| build_installed_content(entry, category, is_pack))
            .collect()
    };

    items.sort_by_key(|a| a.metadata.name.to_lowercase());

    let dependency_issues = if category == ContentCategory::Mod {
        check_dependencies(&items)
    } else {
        Vec::new()
    };

    Ok(ContentListResult {
        items,
        dependency_issues,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::instance_content::models::{ProviderSource, TrackedOrigin};

    #[test]
    fn tracked_origin_version_replaces_unexpanded_jar_placeholder() {
        let dir = tempfile::tempdir().unwrap();
        let jar_path = dir.path().join("anvilpatch-1.1.1.jar");
        {
            let file = fs::File::create(&jar_path).unwrap();
            let mut zip = zip::ZipWriter::new(file);
            zip.start_file("mcmod.info", zip::write::SimpleFileOptions::default())
                .unwrap();
            std::io::Write::write_all(
                &mut zip,
                br#"[{"modid":"anvilpatch","name":"Anvil Patch - Lawful","version":"${version}"}]"#,
            )
            .unwrap();
            zip.finish().unwrap();
        }
        let fs_meta = fs::metadata(&jar_path).unwrap();
        let entry = PendingContentEntry {
            raw_name: "anvilpatch-1.1.1.jar".to_string(),
            base_name: "anvilpatch-1.1.1.jar".to_string(),
            path: jar_path,
            size_bytes: fs_meta.len(),
            modified_at: 0,
            modified_time: fs_meta.modified().ok(),
            state: ContentState::Enabled,
            origin: ContentOrigin::Tracked(TrackedOrigin {
                source: ProviderSource::Modrinth,
                project_id: "anvilpatch".to_string(),
                project_slug: Some("anvil-patch-lawful".to_string()),
                version_id: "v-111".to_string(),
                version_number: "1.1.1".to_string(),
                title: "Anvil Patch - Lawful".to_string(),
                icon_url: None,
            }),
            skip_icon: true,
        };

        let installed = build_installed_content(entry, ContentCategory::Mod, false);
        assert_eq!(installed.metadata.version.as_deref(), Some("1.1.1"));
    }
}
