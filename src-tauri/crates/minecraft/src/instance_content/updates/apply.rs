use std::fs;
use std::path::{Path, PathBuf};

use reqwest::Client;

use super::super::error::InstanceContentError;
use super::super::file_name::ContentFileName;
use super::super::models::{
    ContentApplyReport, ContentCategory, ContentUpdateCandidate, TrackedOrigin,
};
use super::super::tracking::{read_tracking, write_tracking};
use ingot_artifacts::models::sha1_hex;

struct ValidatedSelection<'a> {
    selection: &'a ContentUpdateCandidate,
    old_name: String,
    old_base: String,
    new_name: String,
    new_base: String,
    dest_name: String,
}

fn validate_selections<'a>(
    selections: &'a [ContentUpdateCandidate],
    category: ContentCategory,
    folder: &Path,
    new_dir: &Path,
    old_dir: &Path,
) -> Result<Vec<ValidatedSelection<'a>>, InstanceContentError> {
    let mut validated = Vec::with_capacity(selections.len());
    for sel in selections {
        let old_parsed = ContentFileName::parse(&sel.file_name, category)?;
        let new_parsed = ContentFileName::parse(&sel.new_file_name, category)?;
        let dest_name = if old_parsed.is_disabled() && !new_parsed.is_disabled() {
            format!("{}.disabled", new_parsed.as_str())
        } else {
            new_parsed.as_str().to_owned()
        };

        let is_safe = ingot_core::safe_enclosed_filename(new_dir, new_parsed.as_str()).is_some()
            && ingot_core::safe_enclosed_filename(old_dir, old_parsed.as_str()).is_some()
            && ingot_core::safe_enclosed_filename(new_dir, &dest_name).is_some()
            && ingot_core::safe_enclosed_filename(folder, old_parsed.as_str()).is_some()
            && ingot_core::safe_enclosed_filename(folder, &dest_name).is_some();
        if !is_safe {
            return Err(InstanceContentError::invalid_file_name(
                new_parsed.as_str().to_owned(),
                "Unsafe content file name",
            ));
        }

        validated.push(ValidatedSelection {
            selection: sel,
            old_name: old_parsed.as_str().to_owned(),
            old_base: old_parsed.base_name().to_owned(),
            new_name: new_parsed.as_str().to_owned(),
            new_base: new_parsed.base_name().to_owned(),
            dest_name,
        });
    }
    Ok(validated)
}

pub async fn apply_updates(
    instance_dir: &Path,
    category: ContentCategory,
    selections: Vec<ContentUpdateCandidate>,
    http_client: &Client,
) -> Result<ContentApplyReport, InstanceContentError> {
    if selections.is_empty() {
        return Ok(ContentApplyReport {
            updated: Vec::new(),
            failed: Vec::new(),
            warnings: Vec::new(),
        });
    }

    let op_id = uuid::Uuid::new_v4().to_string();
    let parent_staging = instance_dir.join(".ingot").join("staging");
    let staging_dir = parent_staging.join(&op_id);
    let new_dir = staging_dir.join("new");
    let old_dir = staging_dir.join("old");
    let folder = instance_dir.join(category.default_subfolder());

    // Validate before creating staging directories so invalid inputs leave no stray dirs.
    let validated = validate_selections(&selections, category, &folder, &new_dir, &old_dir)?;

    fs::create_dir_all(&new_dir).map_err(|e| InstanceContentError::io(&new_dir, e))?;
    fs::create_dir_all(&old_dir).map_err(|e| InstanceContentError::io(&old_dir, e))?;

    // Phase A: Download and verify all selections
    for item in &validated {
        let sel = item.selection;
        let resp = match http_client
            .get(&sel.download_url)
            .send()
            .await
            .and_then(reqwest::Response::error_for_status)
        {
            Ok(r) => r,
            Err(e) => {
                let _ = fs::remove_dir_all(&staging_dir);
                return Err(InstanceContentError::InvalidOperation(format!(
                    "Download failed for {}: {e}",
                    sel.title
                )));
            }
        };

        let bytes = match resp.bytes().await {
            Ok(b) => b,
            Err(e) => {
                let _ = fs::remove_dir_all(&staging_dir);
                return Err(InstanceContentError::InvalidOperation(format!(
                    "Failed to read download stream for {}: {e}",
                    sel.title
                )));
            }
        };

        if let Some(expected_sha1) = &sel.sha1 {
            let actual_sha1 = sha1_hex(&bytes);
            if !actual_sha1.eq_ignore_ascii_case(expected_sha1) {
                let _ = fs::remove_dir_all(&staging_dir);
                return Err(InstanceContentError::InvalidOperation(format!(
                    "Checksum mismatch for {}: expected {}, got {}",
                    sel.title, expected_sha1, actual_sha1
                )));
            }
        }

        let staged_file = new_dir.join(&item.new_name);
        if let Err(e) = fs::write(&staged_file, &bytes) {
            let _ = fs::remove_dir_all(&staging_dir);
            return Err(InstanceContentError::io(staged_file, e));
        }
    }

    // Phase B: Atomic swap with rollback protection
    let mut moved_to_old: Vec<(PathBuf, PathBuf)> = Vec::new();
    let mut moved_to_live: Vec<PathBuf> = Vec::new();
    let mut updated_files: Vec<String> = Vec::new();

    let mut swap_result = Ok(());

    for item in &validated {
        let src_live = folder.join(&item.old_name);
        let backup_old = old_dir.join(&item.old_name);
        let staged_new = new_dir.join(&item.new_name);
        let dest_live = folder.join(&item.dest_name);

        // Move old live file to backup
        if src_live.exists() {
            if let Err(e) = fs::rename(&src_live, &backup_old) {
                swap_result = Err(InstanceContentError::io(src_live, e));
                break;
            }
            moved_to_old.push((src_live.clone(), backup_old));
        }

        // Move staged new file to live
        if let Err(e) = fs::rename(&staged_new, &dest_live) {
            swap_result = Err(InstanceContentError::io(dest_live, e));
            break;
        }
        moved_to_live.push(dest_live);
        updated_files.push(item.dest_name.clone());
    }

    // Rollback if swap failed
    if let Err(swap_err) = swap_result {
        for live_path in moved_to_live {
            let _ = fs::remove_file(live_path);
        }
        for (live_path, backup_path) in moved_to_old {
            let _ = fs::rename(backup_path, live_path);
        }
        let _ = fs::remove_dir_all(&staging_dir);
        return Err(swap_err);
    }

    // Phase C: Update origin tracking
    let mut warnings = Vec::new();
    let mut tracking = read_tracking(instance_dir).unwrap_or_default();
    for item in &validated {
        let sel = item.selection;
        let prev_origin = tracking.remove(&item.old_base);

        let new_origin = TrackedOrigin {
            source: sel.source,
            project_id: prev_origin
                .as_ref()
                .map(|o| o.project_id.clone())
                .unwrap_or_default(),
            project_slug: prev_origin.as_ref().and_then(|o| o.project_slug.clone()),
            version_id: sel.latest_version_id.clone(),
            version_number: sel.latest_version.clone(),
            title: sel.title.clone(),
            icon_url: prev_origin.and_then(|o| o.icon_url),
        };
        tracking.insert(item.new_base.clone(), new_origin);
    }
    if let Err(error) = write_tracking(instance_dir, &tracking) {
        let warning = format!("Could not save content tracking metadata: {error}");
        eprintln!("[Content Updates] {warning}");
        warnings.push(warning);
    }

    // Phase D: Final cleanup of staging
    let _ = fs::remove_dir_all(&staging_dir);

    Ok(ContentApplyReport {
        updated: updated_files,
        failed: Vec::new(),
        warnings,
    })
}

#[cfg(test)]
mod tests {
    use super::super::super::models::ProviderSource;
    use super::super::super::tracking::{read_tracking, tracking_path, write_tracking};
    use super::*;
    use tokio::io::{AsyncReadExt, AsyncWriteExt};
    use tokio::net::TcpListener;

    async fn serve_bytes(payload: &'static [u8]) -> String {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let address = listener.local_addr().unwrap();
        tokio::spawn(async move {
            if let Ok((mut stream, _)) = listener.accept().await {
                let mut buf = [0u8; 1024];
                let _ = stream.read(&mut buf).await;
                let header = format!(
                    "HTTP/1.1 200 OK\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
                    payload.len()
                );
                let _ = stream.write_all(header.as_bytes()).await;
                let _ = stream.write_all(payload).await;
            }
        });
        format!("http://{address}/mod.jar")
    }

    fn candidate(
        file_name: &str,
        new_file_name: &str,
        download_url: String,
        payload: &[u8],
    ) -> ContentUpdateCandidate {
        ContentUpdateCandidate {
            file_name: file_name.to_owned(),
            source: ProviderSource::Modrinth,
            title: "Example Mod".to_owned(),
            current_version: Some("1.0.0".to_owned()),
            latest_version: "2.0.0".to_owned(),
            latest_version_id: "ver-2".to_owned(),
            download_url,
            new_file_name: new_file_name.to_owned(),
            channel: "release".to_owned(),
            sha1: Some(sha1_hex(payload)),
        }
    }

    #[tokio::test]
    async fn invalid_selection_fails_without_creating_staging_directory() {
        let dir = tempfile::tempdir().unwrap();
        let client = Client::new();
        let sel = candidate(
            "../evil.jar",
            "good.jar",
            "http://127.0.0.1:0/never".to_owned(),
            b"data",
        );

        let err = apply_updates(dir.path(), ContentCategory::Mod, vec![sel], &client)
            .await
            .unwrap_err();
        assert!(matches!(err, InstanceContentError::InvalidFileName { .. }));
        assert!(!dir.path().join(".ingot").join("staging").exists());
    }

    #[tokio::test]
    async fn updating_disabled_mod_with_disabled_new_name_avoids_double_suffix_and_uses_base_key() {
        let dir = tempfile::tempdir().unwrap();
        let mods_dir = dir.path().join("mods");
        fs::create_dir_all(&mods_dir).unwrap();
        fs::write(mods_dir.join("example-1.0.jar.disabled"), b"old").unwrap();

        let mut initial_tracking = std::collections::HashMap::new();
        initial_tracking.insert(
            "example-1.0.jar".to_owned(),
            TrackedOrigin {
                source: ProviderSource::Modrinth,
                project_id: "proj-1".to_owned(),
                project_slug: Some("example".to_owned()),
                version_id: "ver-1".to_owned(),
                version_number: "1.0.0".to_owned(),
                title: "Example Mod".to_owned(),
                icon_url: None,
            },
        );
        write_tracking(dir.path(), &initial_tracking).unwrap();

        let payload = b"new-mod-bytes";
        let url = serve_bytes(payload).await;
        let sel = candidate(
            "example-1.0.jar.disabled",
            "example-2.0.jar.disabled",
            url,
            payload,
        );

        let report = apply_updates(dir.path(), ContentCategory::Mod, vec![sel], &Client::new())
            .await
            .unwrap();
        assert_eq!(report.updated, vec!["example-2.0.jar.disabled"]);
        assert!(report.warnings.is_empty());
        assert!(mods_dir.join("example-2.0.jar.disabled").is_file());
        assert!(!mods_dir.join("example-2.0.jar.disabled.disabled").exists());
        assert!(!mods_dir.join("example-1.0.jar.disabled").exists());

        let tracking = read_tracking(dir.path()).unwrap();
        assert!(!tracking.contains_key("example-1.0.jar"));
        assert!(tracking.contains_key("example-2.0.jar"));
        assert!(!tracking.contains_key("example-2.0.jar.disabled"));
    }

    #[tokio::test]
    async fn whitespace_padded_filenames_are_trimmed_consistently() {
        let dir = tempfile::tempdir().unwrap();
        let mods_dir = dir.path().join("mods");
        fs::create_dir_all(&mods_dir).unwrap();
        fs::write(mods_dir.join("old.jar.disabled"), b"old").unwrap();

        let payload = b"trimmed-payload";
        let url = serve_bytes(payload).await;
        let sel = candidate("  old.jar.disabled  ", "  new.jar  ", url, payload);

        let report = apply_updates(dir.path(), ContentCategory::Mod, vec![sel], &Client::new())
            .await
            .unwrap();
        assert_eq!(report.updated, vec!["new.jar.disabled"]);
        assert!(report.warnings.is_empty());
        assert_eq!(
            fs::read(mods_dir.join("new.jar.disabled")).unwrap(),
            payload
        );
        assert!(!mods_dir.join("old.jar.disabled").exists());

        let tracking = read_tracking(dir.path()).unwrap();
        assert!(tracking.contains_key("new.jar"));
    }

    #[tokio::test]
    async fn tracking_write_failure_surfaces_warning_after_successful_swap() {
        let dir = tempfile::tempdir().unwrap();
        let mods_dir = dir.path().join("mods");
        fs::create_dir_all(&mods_dir).unwrap();
        fs::write(mods_dir.join("alpha-1.jar"), b"old").unwrap();
        // Force write_tracking to fail by occupying content.json with a directory.
        fs::create_dir_all(tracking_path(dir.path())).unwrap();

        let payload = b"alpha-2-bytes";
        let url = serve_bytes(payload).await;
        let sel = candidate("alpha-1.jar", "alpha-2.jar", url, payload);

        let report = apply_updates(dir.path(), ContentCategory::Mod, vec![sel], &Client::new())
            .await
            .unwrap();
        assert_eq!(report.updated, vec!["alpha-2.jar"]);
        assert_eq!(fs::read(mods_dir.join("alpha-2.jar")).unwrap(), payload);
        assert_eq!(report.warnings.len(), 1);
        assert!(report.warnings[0].contains("tracking"));
    }
}
