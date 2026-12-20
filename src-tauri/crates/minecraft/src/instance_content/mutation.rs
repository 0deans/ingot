use std::fs;
use std::path::Path;

use super::error::InstanceContentError;
use super::file_name::ContentFileName;
use super::models::ContentCategory;
use super::tracking::{read_tracking, write_tracking};

pub fn set_enabled(
    instance_dir: &Path,
    category: ContentCategory,
    file_name: &str,
    enabled: bool,
) -> Result<String, InstanceContentError> {
    let parsed = ContentFileName::parse(file_name, category)?;
    if parsed.is_disabled() == !enabled {
        // Already in desired state
        return Ok(parsed.to_string());
    }

    let folder = instance_dir.join(category.default_subfolder());
    let src_path = folder.join(parsed.as_str());
    if !src_path.exists() {
        return Err(InstanceContentError::NotFound(parsed.to_string()));
    }

    let target = parsed.with_enabled_state(enabled);
    let target_path = folder.join(target.as_str());

    if target_path.exists() {
        return Err(InstanceContentError::NameConflict(target.to_string()));
    }

    fs::rename(&src_path, &target_path).map_err(|e| InstanceContentError::io(target_path, e))?;

    Ok(target.to_string())
}

pub fn set_enabled_bulk(
    instance_dir: &Path,
    category: ContentCategory,
    file_names: &[String],
    enabled: bool,
) -> Result<Vec<String>, InstanceContentError> {
    let mut updated = Vec::with_capacity(file_names.len());
    for file_name in file_names {
        let res = set_enabled(instance_dir, category, file_name, enabled)?;
        updated.push(res);
    }
    Ok(updated)
}

pub fn delete_content(
    instance_dir: &Path,
    category: ContentCategory,
    file_names: &[String],
) -> Result<Vec<String>, InstanceContentError> {
    let folder = instance_dir.join(category.default_subfolder());
    let mut tracking = read_tracking(instance_dir).unwrap_or_default();
    let mut tracking_changed = false;
    let mut deleted = Vec::new();

    for raw in file_names {
        let parsed = ContentFileName::parse(raw, category)?;
        let path = folder.join(parsed.as_str());

        if path.is_file() {
            fs::remove_file(&path).map_err(|e| InstanceContentError::io(&path, e))?;
            deleted.push(parsed.to_string());
        } else if path.is_dir() {
            fs::remove_dir_all(&path).map_err(|e| InstanceContentError::io(&path, e))?;
            deleted.push(parsed.to_string());
        }

        if tracking.remove(parsed.base_name()).is_some() {
            tracking_changed = true;
        }
    }

    if tracking_changed {
        let _ = write_tracking(instance_dir, &tracking);
    }

    Ok(deleted)
}

pub fn import_local_file(
    instance_dir: &Path,
    category: ContentCategory,
    source_path: &Path,
) -> Result<String, InstanceContentError> {
    if category == ContentCategory::DataPack {
        return Err(InstanceContentError::InvalidOperation(
            "Datapacks belong inside a specific world's datapacks folder.".into(),
        ));
    }
    let metadata =
        fs::symlink_metadata(source_path).map_err(|e| InstanceContentError::io(source_path, e))?;
    if !metadata.is_file() {
        return Err(InstanceContentError::InvalidOperation(
            "Selected path is not a regular file.".into(),
        ));
    }
    let raw_name = source_path
        .file_name()
        .and_then(|name| name.to_str())
        .ok_or_else(|| {
            InstanceContentError::invalid_file_name(
                source_path.display().to_string(),
                "File name must be valid UTF-8",
            )
        })?;
    let parsed = ContentFileName::parse(raw_name, category)?;
    let folder = instance_dir.join(category.default_subfolder());
    fs::create_dir_all(&folder).map_err(|e| InstanceContentError::io(&folder, e))?;
    let target_path = ingot_core::safe_enclosed_filename(&folder, parsed.as_str())
        .ok_or_else(|| InstanceContentError::invalid_file_name(parsed.as_str(), "Unsafe path"))?;
    if target_path.exists() {
        return Err(InstanceContentError::NameConflict(parsed.to_string()));
    }

    let mut source_file =
        fs::File::open(source_path).map_err(|e| InstanceContentError::io(source_path, e))?;
    let mut staged = tempfile::NamedTempFile::new_in(&folder)
        .map_err(|e| InstanceContentError::io(&folder, e))?;
    std::io::copy(&mut source_file, staged.as_file_mut())
        .map_err(|e| InstanceContentError::io(&target_path, e))?;
    staged
        .as_file()
        .sync_all()
        .map_err(|e| InstanceContentError::io(&target_path, e))?;
    staged.persist_noclobber(&target_path).map_err(|error| {
        if error.error.kind() == std::io::ErrorKind::AlreadyExists {
            return InstanceContentError::NameConflict(parsed.to_string());
        }
        InstanceContentError::io(&target_path, error.error)
    })?;
    Ok(parsed.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn import_local_file_copies_mod_and_rejects_conflicts_and_datapacks() {
        let dir = tempfile::tempdir().unwrap();
        let instance_dir = dir.path().join("instance");
        let source_dir = dir.path().join("source");
        fs::create_dir_all(&source_dir).unwrap();
        let mod_file = source_dir.join("example.jar");
        fs::write(&mod_file, b"jar-bytes").unwrap();

        let imported = import_local_file(&instance_dir, ContentCategory::Mod, &mod_file).unwrap();
        assert_eq!(imported, "example.jar");
        assert_eq!(
            fs::read(instance_dir.join("mods").join("example.jar")).unwrap(),
            b"jar-bytes"
        );

        let conflict =
            import_local_file(&instance_dir, ContentCategory::Mod, &mod_file).unwrap_err();
        assert!(matches!(conflict, InstanceContentError::NameConflict(_)));

        let datapack_err =
            import_local_file(&instance_dir, ContentCategory::DataPack, &mod_file).unwrap_err();
        assert!(matches!(
            datapack_err,
            InstanceContentError::InvalidOperation(_)
        ));
    }
}
