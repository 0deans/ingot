use crate::instance::{InstanceConfig, ModLoaderType};
use crate::loader::{resolve_loader_profile, LoaderProfile};
use crate::version::{fetch_asset_index, fetch_version_package, VersionPackage};
use ingot_artifacts::downloader::{
    download_file_chunked, download_files_concurrent, is_download_task_cached, DownloadError,
    DownloadTask,
};
use std::collections::HashSet;
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::Arc;

pub type PreparationFuture<'a, T> = std::pin::Pin<
    Box<dyn std::future::Future<Output = Result<T, super::models::LaunchError>> + Send + 'a>,
>;

pub trait PreparationEffects: Sync {
    fn ensure_java<'a>(
        &'a self,
        client: &'a reqwest::Client,
        major_version: u32,
        custom_path: Option<&'a str>,
        progress: Option<ingot_artifacts::java::JavaProgressFn>,
    ) -> PreparationFuture<'a, PathBuf>;
    fn resolve_auth(&self) -> PreparationFuture<'_, ResolvedAuth>;
}

pub use super::authlib::setup_ely_authlib_agent;

pub struct ResolvedAuth {
    pub player_name: String,
    pub uuid_str: String,
    pub access_token: String,
    pub user_type: &'static str,
    pub xuid: Option<String>,
    pub is_ely: bool,
}

pub struct LaunchPreparation {
    pub version_pkg: VersionPackage,
    pub loader_profile: Option<LoaderProfile>,
    pub java_bin: PathBuf,
    pub required_java: u32,
    pub client_jar_dest: PathBuf,
    pub classpath_entries: Vec<PathBuf>,
    pub native_jars: Vec<PathBuf>,
    pub auth: ResolvedAuth,
}

use super::progress::ProgressCallback;

pub struct LaunchDirectories<'a> {
    pub cache: &'a Path,
    pub assets: &'a Path,
    pub libraries: &'a Path,
}

pub async fn prepare_launch_environment(
    effects: &impl PreparationEffects,
    client: &reqwest::Client,
    instance: &InstanceConfig,
    directories: LaunchDirectories<'_>,
    asset_workers: ingot_settings::models::AssetWorkers,
    report_prog: ProgressCallback,
) -> Result<LaunchPreparation, super::models::LaunchError> {
    let LaunchDirectories {
        cache: cache_dir,
        assets: assets_dir,
        libraries: libraries_dir,
    } = directories;
    fs::create_dir_all(cache_dir)?;
    fs::create_dir_all(assets_dir)?;
    fs::create_dir_all(libraries_dir)?;

    // Step 1: Version Package
    report_prog("Resolving Version", 1, 10, "Fetching version metadata...");
    let version_pkg = fetch_version_package(client, cache_dir, &instance.game_version)
        .await
        .map_err(super::models::LaunchError::VersionPackage)?;

    // Step 2: Loader Profile (if modded)
    let loader_profile: Option<LoaderProfile> = match instance.loader {
        ModLoaderType::Vanilla | ModLoaderType::Horizon => None,
        ref loader => {
            let resolved_version = match instance.loader_version.as_deref().map(str::trim) {
                Some(v) if !v.is_empty() => v.to_string(),
                _ => {
                    let versions = crate::loader::fetch_loader_versions(
                        client,
                        loader,
                        &instance.game_version,
                    )
                    .await
                    .map_err(|_| super::models::LaunchError::LoaderVersionNotSelected)?;
                    versions
                        .into_iter()
                        .next()
                        .ok_or(super::models::LaunchError::LoaderVersionNotSelected)?
                }
            };
            report_prog(
                "Resolving Mod Loader",
                2,
                10,
                &format!("Fetching {:?} profile...", loader),
            );
            let profile = resolve_loader_profile(
                client,
                cache_dir,
                loader,
                &instance.game_version,
                &resolved_version,
            )
            .await
            .map_err(super::models::LaunchError::LoaderProfile)?;
            Some(profile)
        }
    };

    // Step 3: Java Runtime
    report_prog(
        "Checking Java Runtime",
        3,
        10,
        "Detecting Java environment...",
    );
    let required_java = version_pkg
        .java_version
        .as_ref()
        .filter(|j| j.major_version > 0)
        .map(|j| j.major_version)
        .unwrap_or_else(|| {
            ingot_artifacts::java::get_required_java_version(&instance.game_version, None)
        });

    let java_prog = {
        let rp = report_prog.clone();
        Arc::new(move |cur: u64, tot: u64, det: &str| {
            rp("Java Setup", cur, tot, det);
        })
    };

    let java_bin = effects
        .ensure_java(
            client,
            required_java,
            instance.java_path.as_deref(),
            Some(java_prog),
        )
        .await?;

    // Step 4: Client Jar
    let client_jar_dest = cache_dir
        .join("versions")
        .join(&instance.game_version)
        .join(format!("{}.jar", instance.game_version));

    if let Some(downloads) = &version_pkg.downloads {
        if let Some(client_artifact) = &downloads.client {
            let client_task = DownloadTask {
                url: client_artifact.url.clone(),
                dest: client_jar_dest.clone(),
                sha1: client_artifact.sha1.clone(),
                size: client_artifact.size,
            };

            if !is_download_task_cached(&client_task) {
                report_prog(
                    "Downloading Client",
                    4,
                    10,
                    "Downloading Minecraft client jar...",
                );
                let dl_cb = {
                    let rp = report_prog.clone();
                    Arc::new(move |cur: u64, tot: u64| {
                        rp(
                            "Downloading Client",
                            cur,
                            tot,
                            &format!(
                                "client.jar ({:.1}MB / {:.1}MB)",
                                cur as f64 / 1_048_576.0,
                                tot as f64 / 1_048_576.0
                            ),
                        );
                    })
                };
                download_file_chunked(
                    client,
                    &client_artifact.url,
                    &client_jar_dest,
                    client_artifact.sha1.as_deref(),
                    Some(dl_cb),
                )
                .await?;
            }
        }
    }

    // Step 5: Libraries
    let android_substitutions = if cfg!(target_os = "android") {
        let raw = include_bytes!("../../../../android/java-substitutions.json");
        Some(
            super::substitutions::LibrarySubstitutions::from_json(raw)
                .map_err(|err| super::models::LaunchError::Io(std::io::Error::other(err)))?,
        )
    } else {
        None
    };
    let library_plan = super::library_plan::build_library_plan_with_substitutions(
        &version_pkg,
        loader_profile.as_ref(),
        libraries_dir,
        super::library_plan::LibraryTargetPlatform::host(),
        android_substitutions.as_ref(),
    );
    let library_tasks = library_plan.downloads;
    let classpath_entries = library_plan.classpath_entries;
    let native_jars = library_plan.native_jars;

    let missing_libs: Vec<DownloadTask> = filter_uncached_tasks(library_tasks).await;

    if !missing_libs.is_empty() {
        let count = missing_libs.len();
        report_prog(
            "Downloading Libraries",
            5,
            10,
            &format!("Downloading {} libraries...", count),
        );
        let lib_cb = {
            let rp = report_prog.clone();
            Arc::new(move |cur: usize, tot: usize, file_name: &str| {
                rp(
                    "Downloading Libraries",
                    cur as u64,
                    tot as u64,
                    &format!("Library {}/{} ({})", cur, tot, file_name),
                );
            })
        };
        let lib_concurrency = if cfg!(target_os = "android") { 8 } else { 16 };
        download_files_concurrent(client, missing_libs, lib_concurrency, Some(lib_cb)).await?;
    }

    // Step 6: Assets
    if let Some(asset_ref) = &version_pkg.asset_index {
        let asset_index = fetch_asset_index(client, assets_dir, asset_ref)
            .await
            .map_err(super::models::LaunchError::VersionPackage)?;

        let mut asset_tasks = Vec::new();
        let mut seen_asset_dests = HashSet::new();
        for (_, obj) in asset_index.objects {
            let task = prepare_asset_task(assets_dir, obj)?;
            if seen_asset_dests.insert(task.dest.clone()) {
                asset_tasks.push(task);
            }
        }

        let missing_assets: Vec<DownloadTask> = filter_uncached_tasks(asset_tasks).await;

        if !missing_assets.is_empty() {
            let count = missing_assets.len();
            report_prog(
                "Downloading Assets",
                6,
                10,
                &format!("Downloading {} assets...", count),
            );
            let asset_cb = {
                let rp = report_prog.clone();
                Arc::new(move |cur: usize, tot: usize, _: &str| {
                    rp(
                        "Downloading Assets",
                        cur as u64,
                        tot as u64,
                        &format!("Assets {}/{}", cur, tot),
                    );
                })
            };
            download_files_concurrent(
                client,
                missing_assets,
                asset_workers.count(),
                Some(asset_cb),
            )
            .await?;
        }
    }

    report_prog("Verifying Files", 7, 10, "All game files verified");

    // Step 7: Resolve active account and auth
    let auth = effects.resolve_auth().await?;

    Ok(LaunchPreparation {
        version_pkg,
        loader_profile,
        java_bin,
        required_java,
        client_jar_dest,
        classpath_entries,
        native_jars,
        auth,
    })
}

fn prepare_asset_task(
    assets_dir: &Path,
    object: crate::version::AssetObject,
) -> Result<DownloadTask, DownloadError> {
    if object.hash.len() != 40 {
        return Err(DownloadError::InvalidAssetHash);
    }
    if !object.hash.bytes().all(|byte| byte.is_ascii_hexdigit()) {
        return Err(DownloadError::InvalidAssetHash);
    }
    let prefix = object
        .hash
        .get(..2)
        .ok_or(DownloadError::InvalidAssetHash)?;
    let destination = assets_dir.join("objects").join(prefix).join(&object.hash);
    let url = format!(
        "https://resources.download.minecraft.net/{}/{}",
        prefix, object.hash
    );
    Ok(DownloadTask {
        url,
        dest: destination,
        sha1: Some(object.hash),
        size: Some(object.size),
    })
}

async fn filter_uncached_tasks(tasks: Vec<DownloadTask>) -> Vec<DownloadTask> {
    if tasks.is_empty() {
        return Vec::new();
    }
    if tasks.len() <= 32 {
        return tasks
            .into_iter()
            .filter(|t| !is_download_task_cached(t))
            .collect();
    }
    let worker_count = std::thread::available_parallelism()
        .map(|n| n.get())
        .unwrap_or(4)
        .clamp(2, 16);
    let chunk_size = (tasks.len() / worker_count).max(32);
    let chunks: Vec<Vec<DownloadTask>> = tasks
        .chunks(chunk_size)
        .map(|chunk| chunk.to_vec())
        .collect();

    let mut handles = Vec::with_capacity(chunks.len());
    for chunk in chunks {
        handles.push(tokio::task::spawn_blocking(move || {
            chunk
                .into_iter()
                .filter(|t| !is_download_task_cached(t))
                .collect::<Vec<_>>()
        }));
    }

    let mut missing = Vec::new();
    for handle in handles {
        if let Ok(chunk_missing) = handle.await {
            missing.extend(chunk_missing);
        }
    }
    missing
}

#[cfg(test)]
mod tests;
