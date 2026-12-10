use super::preparation::NativePreparation;
use ingot_minecraft::horizon::{
    build_horizon_command, create_session_file, ensure_horizon_engine, prepare_horizon_resources,
    HorizonError, HorizonSessionGuard,
};
use ingot_minecraft::instance::InstanceConfig;
use ingot_minecraft::launcher::models::LaunchError;
use ingot_minecraft::launcher::prepare::PreparationEffects;
use ingot_minecraft::launcher::progress::ProgressCallback;
use std::path::{Path, PathBuf};
use tauri::{AppHandle, Runtime};

pub(super) async fn prepare_horizon_game_command<R: Runtime>(
    app: &AppHandle<R>,
    client: &reqwest::Client,
    instance: &InstanceConfig,
    instance_dir: &Path,
    data_dir: &Path,
    asset_workers: ingot_settings::models::AssetWorkers,
    report_prog: &ProgressCallback,
) -> Result<(tokio::process::Command, Option<HorizonSessionGuard>), LaunchError> {
    let cache_dir = data_dir.join("cache");
    let engines_dir = data_dir.join("engines");

    let executable =
        resolve_engine(client, instance, &cache_dir, &engines_dir, report_prog).await?;

    let engine_folder = executable
        .parent()
        .ok_or_else(|| HorizonError::ExecutableNotFound(executable.display().to_string()))?;

    let prep_prog = report_prog.clone();
    let resources_dir = prepare_horizon_resources(
        client,
        engine_folder,
        data_dir,
        asset_workers,
        move |step, curr, total, msg| {
            prep_prog(step, curr as u64, total as u64, msg);
        },
    )
    .await?;

    link_instance_resources(&resources_dir, instance_dir, &instance.game_version);

    let prep_effects = NativePreparation::new(app);
    let auth = prep_effects.resolve_auth().await?;

    let (session_guard, session_path, username) =
        if auth.user_type == "msa" && !auth.access_token.is_empty() && auth.access_token != "0" {
            let guard = create_session_file(
                instance_dir,
                &auth.player_name,
                &auth.uuid_str,
                &auth.access_token,
                auth.xuid.as_deref(),
            )?;
            let path = guard.path().to_path_buf();
            (Some(guard), Some(path), None)
        } else {
            (None, None, Some(auth.player_name.as_str()))
        };

    let fullscreen = instance.fullscreen.unwrap_or(false);
    let command = build_horizon_command(
        &executable,
        instance_dir,
        Some(&resources_dir),
        session_path.as_deref(),
        username,
        fullscreen,
    );

    Ok((command, session_guard))
}

async fn resolve_engine(
    client: &reqwest::Client,
    instance: &InstanceConfig,
    cache_dir: &Path,
    engines_dir: &Path,
    report_prog: &ProgressCallback,
) -> Result<PathBuf, HorizonError> {
    if ingot_minecraft::horizon::manifest::target_platform_asset_name().is_none() {
        return Err(HorizonError::UnsupportedPlatform);
    }

    if let Some(tag) = &instance.loader_version {
        if let Some(binary) =
            ingot_minecraft::horizon::download::installed_horizon_engine(engines_dir, tag)?
        {
            return Ok(binary);
        }
    }
    report_prog(
        "Resolving Horizon",
        1,
        10,
        "Fetching Horizon release metadata...",
    );

    let data_dir = cache_dir
        .parent()
        .ok_or_else(|| HorizonError::Preparation("Invalid cache directory".into()))?;
    let releases = ingot_minecraft::horizon::available_releases(client, data_dir).await?;

    let selected_release = if let Some(ref ver) = instance.loader_version {
        releases
            .iter()
            .find(|r| r.tag == *ver || r.name == *ver)
            .cloned()
            .ok_or_else(|| HorizonError::AssetNotFound(ver.clone()))?
    } else {
        releases
            .iter()
            .find(|release| release.asset_url.is_some())
            .cloned()
            .ok_or_else(|| HorizonError::AssetNotFound("latest".to_string()))?
    };

    let prog = report_prog.clone();
    ensure_horizon_engine(
        client,
        engines_dir,
        &selected_release,
        move |step, curr, total, msg| {
            prog(step, curr as u64, total as u64, msg);
        },
    )
    .await
}

fn link_instance_resources(prepared_dir: &Path, instance_dir: &Path, version: &str) {
    let target = instance_dir
        .join(".local")
        .join("horizon-client")
        .join(version);
    if target.exists() {
        return;
    }
    if let Some(parent) = target.parent() {
        let _ = std::fs::create_dir_all(parent);
    }
    #[cfg(windows)]
    {
        let _ = std::os::windows::fs::symlink_dir(prepared_dir, &target);
    }
    #[cfg(unix)]
    {
        let _ = std::os::unix::fs::symlink(prepared_dir, &target);
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use ingot_minecraft::instance::{prepare_instance, ModLoaderType};

    #[tokio::test]
    async fn pinned_installed_engine_skips_release_lookup() {
        let root = tempfile::tempdir().unwrap();
        let tag = "nightly-fixture";
        let package = root.path().join("horizon").join(tag).join("package");
        std::fs::create_dir_all(&package).unwrap();
        let binary = package.join(ingot_minecraft::horizon::download::client_binary_name());
        std::fs::write(&binary, []).unwrap();
        let instance = prepare_instance(
            "Fixture".into(),
            "26.3".into(),
            ModLoaderType::Horizon,
            Some(tag.into()),
        )
        .unwrap();
        let progress: ProgressCallback = std::sync::Arc::new(|_, _, _, _| {
            panic!("installed engine should skip release resolution")
        });
        let result = resolve_engine(
            &reqwest::Client::new(),
            &instance,
            root.path(),
            root.path(),
            &progress,
        )
        .await
        .unwrap();
        assert_eq!(result, binary);
    }
}
