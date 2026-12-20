use ingot_minecraft::instance::{InstanceConfig, ModLoaderType};
use std::fs;
use std::io;
use std::path::Path;

#[derive(serde::Deserialize)]
#[serde(rename_all = "camelCase")]
struct ActiveHorizonSession {
    ticket: String,
    instance_id: String,
}

pub(super) fn cleanup_deleted_instance(
    data_dir: &Path,
    cache_dir: Option<&Path>,
    instance_id: &str,
    deleted_horizon_version: Option<&str>,
    remaining_instances: Option<&[InstanceConfig]>,
) {
    cleanup_instance_launch_files(data_dir, instance_id);

    let (Some(version), Some(remaining)) = (deleted_horizon_version, remaining_instances) else {
        return;
    };

    let has_other_for_version = remaining.iter().any(|instance| {
        instance.loader == ModLoaderType::Horizon && instance.game_version == version
    });
    if !has_other_for_version {
        cleanup_version_resources(data_dir, cache_dir, version);
    }

    let has_any_horizon = remaining
        .iter()
        .any(|instance| instance.loader == ModLoaderType::Horizon);
    if !has_any_horizon {
        cleanup_shared_horizon_state(data_dir);
    }
}

fn cleanup_instance_launch_files(data_dir: &Path, instance_id: &str) {
    cleanup_channel_launch_files(data_dir, "horizon-launch", instance_id);
    cleanup_channel_launch_files(data_dir, "java-launch", instance_id);
}

fn cleanup_channel_launch_files(data_dir: &Path, dir_name: &str, instance_id: &str) {
    let launch_dir = data_dir.join(dir_name);
    let valid_component = !instance_id.is_empty()
        && instance_id
            .chars()
            .all(|ch| ch.is_ascii_alphanumeric() || matches!(ch, '-' | '_'));
    if !valid_component {
        return;
    }
    let Some(active_path) =
        ingot_core::safe_enclosed_filename(&launch_dir, &format!("{instance_id}.active.json"))
    else {
        return;
    };

    match fs::read(&active_path) {
        Ok(bytes) => {
            if let Ok(record) = serde_json::from_slice::<ActiveHorizonSession>(&bytes) {
                if record.instance_id == instance_id
                    && uuid::Uuid::parse_str(&record.ticket).is_ok()
                {
                    for suffix in ["json", "status.json", "stop", "log"] {
                        let name = format!("{}.{suffix}", record.ticket);
                        if let Some(path) = ingot_core::safe_enclosed_filename(&launch_dir, &name) {
                            warn_if_failed("remove launch file", &path, remove_file(&path));
                        }
                    }
                }
            }
            warn_if_failed(
                "remove active session marker",
                &active_path,
                remove_file(&active_path),
            );
        }
        Err(error) if error.kind() == io::ErrorKind::NotFound => {}
        Err(error) => {
            eprintln!(
                "[Horizon Android] Could not inspect active session marker {}: {error}",
                active_path.display()
            );
        }
    }
}

fn cleanup_version_resources(data_dir: &Path, cache_dir: Option<&Path>, version: &str) {
    let local_dir = data_dir.join(".local");
    let clients_dir = local_dir.join("horizon-client");
    let downloads_dir = local_dir.join("downloads");

    if let Some(path) = ingot_core::safe_enclosed_filename(&clients_dir, version) {
        warn_if_failed("remove Horizon resources", &path, remove_dir(&path));
    }
    if let Some(path) = ingot_core::safe_enclosed_filename(&downloads_dir, version) {
        warn_if_failed("remove Horizon download cache", &path, remove_dir(&path));
    }
    remove_dir_if_empty(&clients_dir);
    remove_dir_if_empty(&downloads_dir);
    remove_dir_if_empty(&local_dir);

    if let Some(cache_dir) = cache_dir {
        let system_downloads = cache_dir.join("minecraft-downloads");
        if let Some(path) = ingot_core::safe_enclosed_filename(&system_downloads, version) {
            warn_if_failed(
                "remove Horizon system download cache",
                &path,
                remove_dir(&path),
            );
        }
        remove_dir_if_empty(&system_downloads);
    }
}

fn cleanup_shared_horizon_state(data_dir: &Path) {
    for file_name in [
        "engine-data.zip",
        "engine-data.partial",
        "android-launcher.json",
        "android-launcher.partial",
        "android-error.txt",
    ] {
        let path = data_dir.join(file_name);
        warn_if_failed("remove Horizon state file", &path, remove_file(&path));
    }
    for dir_name in ["logs", "crash-reports", "diagnostics"] {
        let path = data_dir.join(dir_name);
        warn_if_failed("remove Horizon state directory", &path, remove_dir(&path));
    }
}

fn remove_file(path: &Path) -> io::Result<()> {
    let metadata = match fs::symlink_metadata(path) {
        Ok(metadata) => metadata,
        Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok(()),
        Err(error) => return Err(error),
    };
    if metadata.file_type().is_symlink() || !metadata.is_file() {
        return Err(io::Error::new(
            io::ErrorKind::InvalidData,
            "path is not a regular file",
        ));
    }
    fs::remove_file(path)
}

fn remove_dir(path: &Path) -> io::Result<()> {
    let metadata = match fs::symlink_metadata(path) {
        Ok(metadata) => metadata,
        Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok(()),
        Err(error) => return Err(error),
    };
    if metadata.file_type().is_symlink() || !metadata.is_dir() {
        return Err(io::Error::new(
            io::ErrorKind::InvalidData,
            "path is not a plain directory",
        ));
    }
    fs::remove_dir_all(path)
}

fn remove_dir_if_empty(path: &Path) {
    let Ok(metadata) = fs::symlink_metadata(path) else {
        return;
    };
    if metadata.file_type().is_symlink() || !metadata.is_dir() {
        return;
    }
    let _ = fs::remove_dir(path);
}

fn warn_if_failed(operation: &str, path: &Path, result: io::Result<()>) {
    if let Err(error) = result {
        eprintln!(
            "[Horizon Android] Could not {operation} {}: {error}",
            path.display()
        );
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use ingot_minecraft::instance::prepare_instance;

    fn seed_horizon_files(data_dir: &Path, cache_dir: &Path, version: &str) {
        let resources = data_dir.join(".local/horizon-client").join(version);
        let downloads = data_dir.join(".local/downloads").join(version);
        let sys_cache = cache_dir.join("minecraft-downloads").join(version);
        fs::create_dir_all(&resources).unwrap();
        fs::create_dir_all(&downloads).unwrap();
        fs::create_dir_all(&sys_cache).unwrap();
        fs::write(resources.join("android-downloads-v2.json"), b"{}").unwrap();
        fs::write(downloads.join("client.jar"), b"jar").unwrap();
        fs::write(sys_cache.join("asset"), b"asset").unwrap();
        fs::write(data_dir.join("engine-data.zip"), b"zip").unwrap();
        fs::write(data_dir.join("engine-data.partial"), b"part").unwrap();
        fs::write(data_dir.join("android-launcher.json"), b"{}").unwrap();
        fs::write(data_dir.join("android-launcher.partial"), b"{}").unwrap();
        fs::write(data_dir.join("android-error.txt"), b"err").unwrap();
        for dir in ["logs", "crash-reports", "diagnostics"] {
            fs::create_dir_all(data_dir.join(dir)).unwrap();
            fs::write(data_dir.join(dir).join("entry.log"), b"log").unwrap();
        }
        let runtime = data_dir.join("engines/horizon-android/tag");
        fs::create_dir_all(&runtime).unwrap();
        fs::write(runtime.join("libhorizon_runtime.so"), b"so").unwrap();
    }

    #[test]
    fn deleting_last_horizon_instance_removes_shared_resources_and_launch_files() {
        let data = tempfile::tempdir().unwrap();
        let cache = tempfile::tempdir().unwrap();
        seed_horizon_files(data.path(), cache.path(), "26.3");

        let launch_dir = data.path().join("horizon-launch");
        fs::create_dir_all(&launch_dir).unwrap();
        let ticket = uuid::Uuid::new_v4().to_string();
        let instance_id = "inst-1";
        fs::write(
            launch_dir.join(format!("{instance_id}.active.json")),
            format!(r#"{{"ticket":"{ticket}","instanceId":"{instance_id}","pid":42}}"#),
        )
        .unwrap();
        for suffix in ["json", "status.json", "stop", "log"] {
            fs::write(launch_dir.join(format!("{ticket}.{suffix}")), b"x").unwrap();
        }

        cleanup_deleted_instance(
            data.path(),
            Some(cache.path()),
            instance_id,
            Some("26.3"),
            Some(&[]),
        );

        assert!(!data.path().join(".local").exists());
        assert!(!cache.path().join("minecraft-downloads").exists());
        assert!(!data.path().join("engine-data.zip").exists());
        assert!(!data.path().join("engine-data.partial").exists());
        assert!(!data.path().join("android-launcher.json").exists());
        assert!(!data.path().join("android-launcher.partial").exists());
        assert!(!data.path().join("android-error.txt").exists());
        assert!(!data.path().join("logs").exists());
        assert!(!data.path().join("crash-reports").exists());
        assert!(!data.path().join("diagnostics").exists());
        assert!(!launch_dir
            .join(format!("{instance_id}.active.json"))
            .exists());
        for suffix in ["json", "status.json", "stop", "log"] {
            assert!(!launch_dir.join(format!("{ticket}.{suffix}")).exists());
        }
        assert!(data
            .path()
            .join("engines/horizon-android/tag/libhorizon_runtime.so")
            .is_file());
    }

    #[test]
    fn keeps_shared_resources_when_another_horizon_instance_remains() {
        let data = tempfile::tempdir().unwrap();
        let cache = tempfile::tempdir().unwrap();
        seed_horizon_files(data.path(), cache.path(), "26.3");

        let other =
            prepare_instance("Other".into(), "26.3".into(), ModLoaderType::Horizon, None).unwrap();
        cleanup_deleted_instance(
            data.path(),
            Some(cache.path()),
            "deleted-id",
            Some("26.3"),
            Some(&[other]),
        );

        assert!(data
            .path()
            .join(".local/horizon-client/26.3/android-downloads-v2.json")
            .is_file());
        assert!(data.path().join("engine-data.zip").is_file());
        assert!(data.path().join("android-launcher.json").is_file());
        assert!(cache
            .path()
            .join("minecraft-downloads/26.3/asset")
            .is_file());
    }

    #[test]
    fn removes_only_unused_version_when_other_version_exists() {
        let data = tempfile::tempdir().unwrap();
        let cache = tempfile::tempdir().unwrap();
        seed_horizon_files(data.path(), cache.path(), "26.3");
        let other_resources = data.path().join(".local/horizon-client/26.4");
        fs::create_dir_all(&other_resources).unwrap();
        fs::write(other_resources.join("marker.json"), b"{}").unwrap();

        let other =
            prepare_instance("Other".into(), "26.4".into(), ModLoaderType::Horizon, None).unwrap();
        cleanup_deleted_instance(
            data.path(),
            Some(cache.path()),
            "deleted-id",
            Some("26.3"),
            Some(&[other]),
        );

        assert!(!data.path().join(".local/horizon-client/26.3").exists());
        assert!(other_resources.join("marker.json").is_file());
        assert!(data.path().join("engine-data.zip").is_file());
        assert!(data.path().join("android-launcher.json").is_file());
    }

    #[test]
    fn skips_shared_cleanup_when_remaining_instances_could_not_be_read() {
        let data = tempfile::tempdir().unwrap();
        let cache = tempfile::tempdir().unwrap();
        seed_horizon_files(data.path(), cache.path(), "26.3");

        cleanup_deleted_instance(
            data.path(),
            Some(cache.path()),
            "deleted-id",
            Some("26.3"),
            None,
        );

        assert!(data
            .path()
            .join(".local/horizon-client/26.3/android-downloads-v2.json")
            .is_file());
        assert!(data.path().join("engine-data.zip").is_file());
    }

    #[test]
    fn ignores_invalid_instance_id_without_touching_files() {
        let data = tempfile::tempdir().unwrap();
        let launch_dir = data.path().join("horizon-launch");
        fs::create_dir_all(&launch_dir).unwrap();
        let sentinel = data.path().join("keep.active.json");
        fs::write(&sentinel, b"keep").unwrap();

        for invalid_id in ["", "../keep", "a/b", "bad:id", "has space"] {
            cleanup_instance_launch_files(data.path(), invalid_id);
        }

        assert!(sentinel.is_file());
    }

    #[test]
    fn mismatched_instance_id_or_invalid_ticket_preserves_other_launch_files() {
        let data = tempfile::tempdir().unwrap();
        let launch_dir = data.path().join("horizon-launch");
        fs::create_dir_all(&launch_dir).unwrap();

        let other_ticket = uuid::Uuid::new_v4().to_string();
        for suffix in ["json", "status.json", "stop", "log"] {
            fs::write(launch_dir.join(format!("{other_ticket}.{suffix}")), b"keep").unwrap();
        }
        let mismatched_active = launch_dir.join("inst-a.active.json");
        fs::write(
            &mismatched_active,
            format!(r#"{{"ticket":"{other_ticket}","instanceId":"inst-b"}}"#),
        )
        .unwrap();

        cleanup_instance_launch_files(data.path(), "inst-a");

        assert!(!mismatched_active.exists());
        for suffix in ["json", "status.json", "stop", "log"] {
            assert!(launch_dir
                .join(format!("{other_ticket}.{suffix}"))
                .is_file());
        }

        let target_file = launch_dir.join("not-a-uuid.json");
        fs::write(&target_file, b"keep").unwrap();
        let invalid_ticket_active = launch_dir.join("inst-c.active.json");
        fs::write(
            &invalid_ticket_active,
            r#"{"ticket":"not-a-uuid","instanceId":"inst-c"}"#,
        )
        .unwrap();

        cleanup_instance_launch_files(data.path(), "inst-c");

        assert!(!invalid_ticket_active.exists());
        assert!(target_file.is_file());
    }

    #[cfg(unix)]
    #[test]
    fn refuses_to_remove_symlinked_files_or_directories() {
        let data = tempfile::tempdir().unwrap();
        let outside = tempfile::tempdir().unwrap();
        let outside_file = outside.path().join("secret.txt");
        let outside_dir = outside.path().join("real-dir");
        fs::write(&outside_file, b"keep").unwrap();
        fs::create_dir_all(&outside_dir).unwrap();
        fs::write(outside_dir.join("nested.txt"), b"keep").unwrap();

        let linked_file = data.path().join("engine-data.zip");
        let linked_dir = data.path().join("logs");
        std::os::unix::fs::symlink(&outside_file, &linked_file).unwrap();
        std::os::unix::fs::symlink(&outside_dir, &linked_dir).unwrap();

        cleanup_shared_horizon_state(data.path());

        assert!(outside_file.is_file());
        assert!(outside_dir.join("nested.txt").is_file());
        assert!(fs::symlink_metadata(&linked_file)
            .unwrap()
            .file_type()
            .is_symlink());
        assert!(fs::symlink_metadata(&linked_dir)
            .unwrap()
            .file_type()
            .is_symlink());
    }

    #[test]
    fn remove_file_and_remove_dir_reject_wrong_entry_kinds() {
        let temp = tempfile::tempdir().unwrap();
        let dir_path = temp.path().join("a-dir");
        let file_path = temp.path().join("a-file");
        fs::create_dir_all(&dir_path).unwrap();
        fs::write(&file_path, b"data").unwrap();

        assert!(remove_file(&dir_path).is_err());
        assert!(remove_dir(&file_path).is_err());
        assert!(dir_path.is_dir());
        assert!(file_path.is_file());
    }
}
