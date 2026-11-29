use std::path::Path;
use std::sync::Arc;

use reqwest::Client;
use tokio::sync::Semaphore;
use tokio::task::JoinSet;

use super::super::error::InstanceContentError;
use super::super::file_name::ContentFileName;
use super::super::identify::category_scope;
use super::super::listing;
use super::super::models::{
    ContentCategory, ContentUpdateCandidate, ProviderSource, UpdateCheckResult,
};
use super::super::tracking::read_tracking;
use ingot_artifacts::sources::{Channel, SourceClient};

const UPDATE_CHECK_CONCURRENCY: usize = 6;

pub async fn check_updates(
    instance_dir: &Path,
    category: ContentCategory,
    game_version: &str,
    loader_id: &str,
    http_client: &Client,
) -> Result<UpdateCheckResult, InstanceContentError> {
    let instance_dir_owned = instance_dir.to_path_buf();
    let (items, tracking) = tokio::task::spawn_blocking(move || {
        let list_res = listing::list_content(&instance_dir_owned, category)?;
        let tracking = read_tracking(&instance_dir_owned).unwrap_or_default();
        Ok::<_, InstanceContentError>((list_res.items, tracking))
    })
    .await
    .map_err(|e| InstanceContentError::io(instance_dir, std::io::Error::other(e)))??;

    let scope = category_scope(category, loader_id);
    let semaphore = Arc::new(Semaphore::new(UPDATE_CHECK_CONCURRENCY));
    let mut join_set = JoinSet::new();

    for (idx, item) in items.into_iter().enumerate() {
        let parsed_name = match ContentFileName::parse(&item.file_name, category) {
            Ok(n) => n,
            Err(_) => continue,
        };

        let Some(origin) = tracking.get(parsed_name.base_name()).cloned() else {
            continue;
        };

        let permit = Arc::clone(&semaphore);
        let client_owned = http_client.clone();
        let game_ver = game_version.to_string();
        let scope_owned = scope.clone();

        join_set.spawn(async move {
            let Ok(_guard) = permit.acquire_owned().await else {
                return (idx, None, None);
            };
            let source_client = SourceClient::new(&client_owned);
            let mut warning = None;

            let target_release = match origin.source {
                ProviderSource::Modrinth => {
                    match source_client
                        .modrinth_target(&origin.project_id, &game_ver, &scope_owned.modrinth)
                        .await
                    {
                        Ok(r) => r,
                        Err(e) => {
                            warning = Some(format!(
                                "Modrinth target query failed for {}: {e}",
                                origin.title
                            ));
                            None
                        }
                    }
                }
                ProviderSource::CurseForge => {
                    if !scope_owned.curseforge {
                        None
                    } else {
                        match source_client
                            .cf_target(&origin.project_id, &game_ver, &scope_owned)
                            .await
                        {
                            Ok(r) => r,
                            Err(e) => {
                                warning = Some(format!(
                                    "CurseForge target query failed for {}: {e}",
                                    origin.title
                                ));
                                None
                            }
                        }
                    }
                }
            };

            let Some(release) = target_release else {
                return (idx, None, warning);
            };

            let is_different_version = release.version_id != origin.version_id
                && release.version_number != origin.version_number;

            let Some(target_file) = release.file else {
                return (idx, None, warning);
            };

            let is_different_file = target_file.file_name != parsed_name.base_name();
            if !(is_different_version || is_different_file) {
                return (idx, None, warning);
            }

            let channel_str = match release.channel {
                Channel::Release => "release".to_string(),
                Channel::Beta => "beta".to_string(),
                Channel::Alpha => "alpha".to_string(),
            };

            let candidate = ContentUpdateCandidate {
                file_name: item.file_name,
                current_version: Some(origin.version_number),
                latest_version: release.version_number,
                latest_version_id: release.version_id,
                title: origin.title,
                download_url: target_file.url,
                new_file_name: target_file.file_name,
                channel: channel_str,
                source: origin.source,
                sha1: target_file.sha1,
            };
            (idx, Some(candidate), warning)
        });
    }

    let mut ordered_updates: Vec<(usize, ContentUpdateCandidate)> = Vec::new();
    let mut warnings = Vec::new();
    while let Some(res) = join_set.join_next().await {
        match res {
            Ok((idx, maybe_update, maybe_warning)) => {
                if let Some(warning) = maybe_warning {
                    warnings.push(warning);
                }
                if let Some(update) = maybe_update {
                    ordered_updates.push((idx, update));
                }
            }
            Err(err) => {
                warnings.push(format!("Update check task failed: {err}"));
            }
        }
    }
    ordered_updates.sort_by_key(|(idx, _)| *idx);
    let updates = ordered_updates.into_iter().map(|(_, u)| u).collect();

    Ok(UpdateCheckResult { updates, warnings })
}
