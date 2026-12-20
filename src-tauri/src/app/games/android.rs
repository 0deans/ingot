pub(super) mod logs;
pub(super) mod session;
pub(super) mod status;

use super::exit::finish_game;
use ingot_minecraft::horizon::{
    available_releases, create_session_file, HorizonRelease, HorizonSessionGuard,
};
use ingot_minecraft::instance::InstanceConfig;
use ingot_minecraft::launcher::models::{LaunchError, QuickPlayOptions, StatusFn};
use ingot_minecraft::launcher::prepare::PreparationEffects;
use ingot_minecraft::launcher::process::ProcessManager;
use ingot_minecraft::logs::LogLevel;
use session::HorizonAndroidSessionFiles;
use status::HorizonAndroidLaunchState;
use std::path::Path;
use std::path::PathBuf;
use std::time::{Duration, SystemTime, UNIX_EPOCH};
use tauri::{AppHandle, Manager, Runtime};

const GAME_VERSION: &str = "26.3";
const STARTUP_HANDSHAKE_TIMEOUT: Duration = Duration::from_secs(30);
const START_TIMEOUT: Duration = Duration::from_secs(60 * 60);
const RESTART_EXIT_TIMEOUT: Duration = Duration::from_secs(10);
const START_POLL_INTERVAL: Duration = Duration::from_millis(250);
const MONITOR_INTERVAL: Duration = Duration::from_secs(1);

pub(super) struct RunningHorizonAndroid {
    pub(super) pid: u32,
    pub(super) log_stream: logs::LogStreamState,
}

pub(super) fn request_stop<R: Runtime>(
    app: &AppHandle<R>,
    instance_id: &str,
    expected_pid: Option<u32>,
) -> Result<bool, LaunchError> {
    session::request_stop(app, instance_id, expected_pid)
}

pub(super) fn cleanup_finished_session<R: Runtime>(
    app: &AppHandle<R>,
    instance_id: &str,
    pid: u32,
) {
    session::cleanup_finished_session(app, instance_id, pid);
}

pub(super) struct PreparedHorizonAndroidLaunch {
    pub(super) arguments: Vec<String>,
    pub(super) runtime_path: PathBuf,
    pub(super) session_guard: Option<HorizonSessionGuard>,
}

pub(super) async fn prepare_launch<R: Runtime>(
    app: &AppHandle<R>,
    client: &reqwest::Client,
    instance: &InstanceConfig,
    instance_dir: &Path,
    data_dir: &Path,
    quick_play: Option<&QuickPlayOptions>,
    report_progress: &ingot_minecraft::launcher::progress::ProgressCallback,
) -> Result<PreparedHorizonAndroidLaunch, LaunchError> {
    let _horizon_guard = crate::app::state(app).horizon_assets_lock.read().await;
    if instance.game_version != GAME_VERSION {
        return Err(android_error(format!(
            "This Horizon Android build supports Minecraft {GAME_VERSION}; this instance uses {}.",
            instance.game_version
        )));
    }
    let runtime_root = data_dir.join("engines").join("horizon-android");
    let installed_runtime = match instance.loader_version.as_deref() {
        Some(tag) => {
            ingot_minecraft::horizon::android_runtime::installed_runtime_path(&runtime_root, tag)
                .await?
        }
        None => None,
    };
    let runtime_path = if let Some(runtime_path) = installed_runtime {
        report_progress(
            "Horizon ready",
            1,
            1,
            "Using the installed Horizon Android runtime.",
        );
        runtime_path
    } else {
        let releases = available_releases(client, data_dir).await?;
        let selected_release =
            select_android_release(&releases, instance.loader_version.as_deref())?;
        let progress = report_progress.clone();
        let runtime_path = ingot_minecraft::horizon::android_runtime::ensure_runtime(
            client,
            data_dir,
            &runtime_root,
            &selected_release,
            move |step, current, total, detail| {
                progress(step, current as u64, total as u64, detail);
            },
        )
        .await?;
        if instance.loader_version.as_deref()
            == Some(ingot_minecraft::horizon::manifest::ANDROID_EMBEDDED_HORIZON_TAG)
            && runtime_path
                != Path::new(ingot_minecraft::horizon::android_runtime::DEV_RUNTIME_SENTINEL)
        {
            ingot_minecraft::horizon::android_runtime::cache_legacy_runtime_tag(
                &runtime_root,
                &selected_release.tag,
            )
            .await?;
        }
        runtime_path
    };

    let prep = super::preparation::NativePreparation::new(app);
    let auth = prep.resolve_auth().await?;
    let (session_guard, session_path) =
        if auth.user_type == "msa" && !auth.access_token.is_empty() && auth.access_token != "0" {
            let guard = create_session_file(
                instance_dir,
                &auth.player_name,
                &auth.uuid_str,
                &auth.access_token,
                auth.xuid.as_deref(),
            )?;
            let path = guard.path().to_path_buf();
            (Some(guard), Some(path))
        } else {
            (None, None)
        };

    let resources = data_dir
        .join(".local")
        .join("horizon-client")
        .join(&instance.game_version);
    let mut arguments = vec![
        "--resources".to_owned(),
        resources.to_string_lossy().into_owned(),
        "--game-dir".to_owned(),
        instance_dir.to_string_lossy().into_owned(),
    ];

    if let Some(path) = session_path {
        arguments.extend([
            "--session-file".to_owned(),
            path.to_string_lossy().into_owned(),
        ]);
    } else {
        arguments.extend(["--name".to_owned(), auth.player_name]);
    }

    if instance.fullscreen.unwrap_or(false) {
        arguments.push("--fullscreen".to_owned());
    }

    if let Some(quick_play) = quick_play {
        match (&quick_play.world, &quick_play.server) {
            (Some(world), None) => {
                validate_world(instance_dir, world)?;
                arguments.extend(["--quickPlaySingleplayer".to_owned(), world.clone()]);
            }
            (None, Some(server)) => {
                if server.trim().is_empty() {
                    return Err(android_error("Quick play server address is empty."));
                }
                arguments.extend(["--server".to_owned(), server.clone()]);
            }
            (None, None) => {}
            (Some(_), Some(_)) => {
                return Err(android_error(
                    "Choose either a quick-play world or a server for Horizon Android.",
                ));
            }
        }
    }

    Ok(PreparedHorizonAndroidLaunch {
        arguments,
        runtime_path,
        session_guard,
    })
}

async fn start_activity<R: Runtime>(
    app: &AppHandle<R>,
    files: &HorizonAndroidSessionFiles,
    data_dir: &Path,
    runtime_path: &Path,
) -> Result<(), LaunchError> {
    let window = app
        .get_webview_window("main")
        .ok_or_else(|| android_error("Ingot's Android window is not available."))?;
    let ticket = serde_json::to_string(files.ticket()).map_err(|error| {
        android_error(format!("Could not encode Horizon Android ticket: {error}"))
    })?;
    let data_dir =
        serde_json::to_string(&data_dir.to_string_lossy().into_owned()).map_err(|error| {
            android_error(format!(
                "Could not encode Horizon Android data path: {error}"
            ))
        })?;
    let runtime_path = serde_json::to_string(&runtime_path.to_string_lossy().into_owned())
        .map_err(|error| {
            android_error(format!(
                "Could not encode Horizon Android runtime path: {error}"
            ))
        })?;
    let script = format!(
        "(() => {{ const host = window.IngotHost; if (!host || !host.launchHorizonSession) {{ throw new Error('Horizon Android bridge is unavailable'); }} host.launchHorizonSession({ticket}, {data_dir}, {runtime_path}); }})()"
    );
    window.eval(&script).map_err(|error| {
        android_error(format!("Could not request Horizon Android launch: {error}"))
    })
}

fn select_android_release(
    releases: &[HorizonRelease],
    selected_tag: Option<&str>,
) -> Result<HorizonRelease, LaunchError> {
    if let Some(tag) = selected_tag {
        if let Some(release) = releases.iter().find(|release| release.tag == tag) {
            return Ok(release.clone());
        }
        if tag == ingot_minecraft::horizon::manifest::ANDROID_EMBEDDED_HORIZON_TAG {
            if let Some(latest_release) = releases.first() {
                return Ok(latest_release.clone());
            }
        }
        // Existing instances may still reference an older integration patch for the same
        // Horizon commit after newer releases supersede it in the deduplicated catalog.
        if let Some(commit_prefix) = android_commit_tag_prefix(tag) {
            if let Some(upgraded) = releases
                .iter()
                .find(|release| release.tag.starts_with(commit_prefix))
            {
                return Ok(upgraded.clone());
            }
        }
        return Err(android_error(
            "The selected Horizon Android version is not available.",
        ));
    }

    releases
        .first()
        .cloned()
        .ok_or_else(|| android_error("No Horizon Android versions are published yet."))
}

fn android_commit_tag_prefix(tag: &str) -> Option<&str> {
    let rest = tag.strip_prefix("android-")?;
    let (commit, integration) = rest.split_once('-')?;
    if commit.len() < 7
        || integration.len() < 7
        || !commit.bytes().all(|byte| byte.is_ascii_hexdigit())
        || !integration.bytes().all(|byte| byte.is_ascii_hexdigit())
    {
        return None;
    }
    let prefix_len = "android-".len() + commit.len() + 1;
    tag.get(..prefix_len)
}

pub(super) async fn start_and_wait<R: Runtime>(
    app: &AppHandle<R>,
    process_manager: &ProcessManager,
    instance_id: &str,
    starting_guard: &ingot_minecraft::launcher::process::StartingGuard,
    data_dir: &Path,
    prepared: &PreparedHorizonAndroidLaunch,
    report_progress: &ingot_minecraft::launcher::progress::ProgressCallback,
) -> Result<(HorizonAndroidSessionFiles, RunningHorizonAndroid), LaunchError> {
    let files = HorizonAndroidSessionFiles::create(data_dir, instance_id, &prepared.arguments)?;
    if let Err(error) = starting_guard.check_active() {
        files.cleanup_terminal();
        return Err(error);
    }
    if let Err(error) = start_activity(app, &files, data_dir, &prepared.runtime_path).await {
        files.cleanup_terminal();
        return Err(error);
    }
    wait_for_session_ready(
        app,
        process_manager,
        instance_id,
        starting_guard,
        files,
        data_dir,
        prepared,
        report_progress,
    )
    .await
}

#[allow(clippy::too_many_arguments)]
async fn wait_for_session_ready<R: Runtime>(
    app: &AppHandle<R>,
    process_manager: &ProcessManager,
    instance_id: &str,
    starting_guard: &ingot_minecraft::launcher::process::StartingGuard,
    mut files: HorizonAndroidSessionFiles,
    data_dir: &Path,
    prepared: &PreparedHorizonAndroidLaunch,
    report_progress: &ingot_minecraft::launcher::progress::ProgressCallback,
) -> Result<(HorizonAndroidSessionFiles, RunningHorizonAndroid), LaunchError> {
    let mut started_at = tokio::time::Instant::now();
    let mut log_stream = logs::LogStreamState::default();
    let mut preparing_process: Option<crate::running::Entry> = None;
    let mut seen_status = false;
    let mut restarted = false;
    let reservation_id = starting_guard.reservation_id();

    loop {
        log_stream
            .stream_available(app, process_manager, instance_id, files.log_path())
            .await;

        let status = match files.read_status() {
            Ok(status) => status,
            Err(error) => {
                let _ = files.write_stop_request();
                return Err(finish_failed_start(
                    app,
                    process_manager,
                    instance_id,
                    &files,
                    &mut log_stream,
                    error.to_string(),
                    false,
                )
                .await);
            }
        };
        match status {
            Some(HorizonAndroidLaunchState::Preparing {
                pid,
                phase,
                current_step,
                total_steps,
                detail,
            }) => {
                seen_status = true;
                report_progress(&phase, current_step, total_steps, &detail);
                if let Some(pid) = pid.filter(|value| *value > 0) {
                    let needs_capture = preparing_process
                        .as_ref()
                        .is_none_or(|entry| entry.pid != pid);
                    if needs_capture {
                        let captured =
                            tokio::task::spawn_blocking(move || crate::running::process_start(pid))
                                .await;
                        match captured {
                            Ok(Some(proc_start)) => {
                                preparing_process = Some(crate::running::Entry {
                                    id: instance_id.to_owned(),
                                    pid,
                                    started_at: 0,
                                    proc_start,
                                });
                            }
                            Ok(None) => {
                                return Err(finish_failed_start(
                                    app,
                                    process_manager,
                                    instance_id,
                                    &files,
                                    &mut log_stream,
                                    resolve_unexpected_exit_message(&files),
                                    true,
                                )
                                .await);
                            }
                            Err(error) => {
                                eprintln!(
                                    "[Horizon Android] Startup liveness capture failed: {error}"
                                );
                            }
                        }
                    }
                }
                if let Some(entry) = preparing_process.clone() {
                    let alive =
                        match tokio::task::spawn_blocking(move || crate::running::is_alive(&entry))
                            .await
                        {
                            Ok(alive) => alive,
                            Err(error) => {
                                eprintln!(
                                    "[Horizon Android] Startup liveness check failed: {error}"
                                );
                                true
                            }
                        };
                    if !alive {
                        return Err(finish_failed_start(
                            app,
                            process_manager,
                            instance_id,
                            &files,
                            &mut log_stream,
                            resolve_unexpected_exit_message(&files),
                            true,
                        )
                        .await);
                    }
                }
            }
            Some(HorizonAndroidLaunchState::Running { pid }) if pid > 0 => {
                return Ok((files, RunningHorizonAndroid { pid, log_stream }));
            }
            Some(HorizonAndroidLaunchState::Running { .. }) => {
                return Err(finish_failed_start(
                    app,
                    process_manager,
                    instance_id,
                    &files,
                    &mut log_stream,
                    "Horizon Android reported an invalid process id.".to_owned(),
                    true,
                )
                .await);
            }
            Some(HorizonAndroidLaunchState::Failed { message }) => {
                return Err(finish_failed_start(
                    app,
                    process_manager,
                    instance_id,
                    &files,
                    &mut log_stream,
                    message,
                    true,
                )
                .await);
            }
            Some(HorizonAndroidLaunchState::Exited { exit_code, restart }) => {
                if !should_restart_after_exit(exit_code, restart, restarted) {
                    let message = if restart && exit_code == 0 {
                        "Horizon Android requested a restart more than once.".to_owned()
                    } else {
                        format!(
                            "Horizon Android exited before launch completed (code {exit_code})."
                        )
                    };
                    return Err(finish_failed_start(
                        app,
                        process_manager,
                        instance_id,
                        &files,
                        &mut log_stream,
                        message,
                        true,
                    )
                    .await);
                }
                log_stream
                    .finish(app, process_manager, instance_id, files.log_path())
                    .await;
                logs::emit_launcher_log(
                    app,
                    process_manager,
                    instance_id,
                    "[Ingot] Resource installation finished; restarting Horizon Android into the game.",
                    LogLevel::Launcher,
                );
                report_progress(
                    "Starting Horizon Android",
                    1,
                    1,
                    "Restarting into the game window",
                );
                let exited = match wait_for_process_exit(
                    process_manager,
                    instance_id,
                    reservation_id,
                    preparing_process.as_ref(),
                )
                .await
                {
                    Ok(exited) => exited,
                    Err(LaunchError::ReservationCancelled) => {
                        files.cleanup_terminal();
                        return Err(LaunchError::ReservationCancelled);
                    }
                    Err(error) => {
                        return Err(finish_failed_start(
                            app,
                            process_manager,
                            instance_id,
                            &files,
                            &mut log_stream,
                            error.to_string(),
                            true,
                        )
                        .await);
                    }
                };
                if !exited {
                    return Err(finish_failed_start(
                        app,
                        process_manager,
                        instance_id,
                        &files,
                        &mut log_stream,
                        "Timed out waiting for Horizon Android to finish restarting.".to_owned(),
                        true,
                    )
                    .await);
                }
                files.cleanup_terminal();
                starting_guard.check_active()?;
                let next_files =
                    HorizonAndroidSessionFiles::create(data_dir, instance_id, &prepared.arguments)?;
                if let Err(error) =
                    start_activity(app, &next_files, data_dir, &prepared.runtime_path).await
                {
                    next_files.cleanup_terminal();
                    return Err(error);
                }
                files = next_files;
                log_stream = logs::LogStreamState::default();
                preparing_process = None;
                seen_status = false;
                started_at = tokio::time::Instant::now();
                restarted = true;
                continue;
            }
            None => {
                if !seen_status && started_at.elapsed() >= STARTUP_HANDSHAKE_TIMEOUT {
                    let _ = files.write_stop_request();
                    return Err(finish_failed_start(
                        app,
                        process_manager,
                        instance_id,
                        &files,
                        &mut log_stream,
                        "Timed out waiting for Horizon Android to start.".to_owned(),
                        false,
                    )
                    .await);
                }
            }
        }

        if started_at.elapsed() >= START_TIMEOUT {
            let _ = files.write_stop_request();
            return Err(finish_failed_start(
                app,
                process_manager,
                instance_id,
                &files,
                &mut log_stream,
                "Timed out while starting Horizon Android.".to_owned(),
                false,
            )
            .await);
        }

        tokio::select! {
            _ = process_manager.wait_for_starting_cancelled(instance_id, reservation_id) => {
                let _ = files.write_stop_request();
                log_stream
                    .finish(app, process_manager, instance_id, files.log_path())
                    .await;
                return Err(LaunchError::ReservationCancelled);
            }
            _ = tokio::time::sleep(START_POLL_INTERVAL) => {}
        }
    }
}

fn should_restart_after_exit(exit_code: i32, restart: bool, already_restarted: bool) -> bool {
    exit_code == 0 && restart && !already_restarted
}

async fn wait_for_process_exit(
    process_manager: &ProcessManager,
    instance_id: &str,
    reservation_id: u64,
    entry: Option<&crate::running::Entry>,
) -> Result<bool, LaunchError> {
    let Some(entry) = entry else {
        tokio::select! {
            _ = process_manager.wait_for_starting_cancelled(instance_id, reservation_id) => {
                return Err(LaunchError::ReservationCancelled);
            }
            _ = tokio::time::sleep(Duration::from_millis(500)) => {
                return Ok(true);
            }
        }
    };
    let deadline = tokio::time::Instant::now() + RESTART_EXIT_TIMEOUT;
    loop {
        let candidate = entry.clone();
        let alive = tokio::task::spawn_blocking(move || crate::running::is_alive(&candidate))
            .await
            .map_err(|error| {
                android_error(format!(
                    "Horizon Android restart liveness check failed: {error}"
                ))
            })?;
        if !alive {
            return Ok(true);
        }
        if tokio::time::Instant::now() >= deadline {
            return Ok(false);
        }
        tokio::select! {
            _ = process_manager.wait_for_starting_cancelled(instance_id, reservation_id) => {
                return Err(LaunchError::ReservationCancelled);
            }
            _ = tokio::time::sleep(START_POLL_INTERVAL) => {}
        }
    }
}

pub(super) async fn fail_after_dead_running_process<R: Runtime>(
    app: &AppHandle<R>,
    process_manager: &ProcessManager,
    instance_id: &str,
    files: &HorizonAndroidSessionFiles,
    log_stream: &mut logs::LogStreamState,
) -> LaunchError {
    let message = match files.read_status() {
        Ok(Some(HorizonAndroidLaunchState::Failed { message })) => message,
        Ok(Some(HorizonAndroidLaunchState::Exited { exit_code, .. })) => {
            format!("Horizon Android exited immediately after start (code {exit_code}).")
        }
        _ => "Horizon Android did not report a live native process.".to_owned(),
    };
    finish_failed_start(
        app,
        process_manager,
        instance_id,
        files,
        log_stream,
        message,
        false,
    )
    .await
}

fn resolve_unexpected_exit_message(files: &HorizonAndroidSessionFiles) -> String {
    match files.read_status() {
        Ok(Some(HorizonAndroidLaunchState::Failed { message })) => message,
        Ok(Some(HorizonAndroidLaunchState::Exited { exit_code, .. })) => {
            format!("Horizon Android exited before launch completed (code {exit_code}).")
        }
        _ => "Horizon Android stopped unexpectedly during resource preparation.".to_owned(),
    }
}

async fn finish_failed_start<R: Runtime>(
    app: &AppHandle<R>,
    process_manager: &ProcessManager,
    instance_id: &str,
    files: &HorizonAndroidSessionFiles,
    log_stream: &mut logs::LogStreamState,
    message: String,
    cleanup_files: bool,
) -> LaunchError {
    log_stream
        .finish(app, process_manager, instance_id, files.log_path())
        .await;
    logs::emit_launcher_log(
        app,
        process_manager,
        instance_id,
        &format!("[Ingot] Failed: {message}"),
        LogLevel::Error,
    );
    if cleanup_files {
        files.cleanup_terminal();
    }
    android_error(message)
}

#[allow(clippy::too_many_arguments)]
pub(super) fn spawn_monitor<R: Runtime>(
    app: AppHandle<R>,
    process_manager: ProcessManager,
    instance: InstanceConfig,
    files: HorizonAndroidSessionFiles,
    mut log_stream: logs::LogStreamState,
    pid: u32,
    proc_start: u64,
    started_at: u64,
    launched_from_cli: bool,
    session_guard: Option<HorizonSessionGuard>,
    on_status: StatusFn,
) {
    tokio::spawn(async move {
        let _session_guard = session_guard;
        let entry = crate::running::Entry {
            id: instance.id.clone(),
            pid,
            started_at,
            proc_start,
        };

        loop {
            log_stream
                .stream_available(&app, &process_manager, &instance.id, files.log_path())
                .await;

            let alive_entry = entry.clone();
            let alive =
                match tokio::task::spawn_blocking(move || crate::running::is_alive(&alive_entry))
                    .await
                {
                    Ok(alive) => alive,
                    Err(error) if error.is_cancelled() => return,
                    Err(error) => {
                        eprintln!("[Horizon Android] Process liveness check failed: {error}");
                        true
                    }
                };
            if !alive {
                break;
            }
            tokio::time::sleep(MONITOR_INTERVAL).await;
        }

        log_stream
            .finish(&app, &process_manager, &instance.id, files.log_path())
            .await;

        let (clean, exit_code, exit_banner, banner_level) = match files.read_status() {
            Ok(Some(HorizonAndroidLaunchState::Exited { exit_code, .. })) => (
                exit_code == 0,
                Some(exit_code),
                if exit_code == 0 {
                    "[Ingot] Process exited normally (code 0).".to_owned()
                } else {
                    format!("[Ingot] Failed: Process exited with code {exit_code}.")
                },
                if exit_code == 0 {
                    LogLevel::Launcher
                } else {
                    LogLevel::Error
                },
            ),
            Ok(Some(HorizonAndroidLaunchState::Failed { message })) => (
                false,
                None,
                format!("[Ingot] Failed: {message}"),
                LogLevel::Error,
            ),
            Ok(_) => (
                false,
                None,
                "[Ingot] Process terminated.".to_owned(),
                LogLevel::Launcher,
            ),
            Err(error) => {
                eprintln!("[Horizon Android] Could not read exit state: {error}");
                (
                    false,
                    None,
                    "[Ingot] Process terminated.".to_owned(),
                    LogLevel::Launcher,
                )
            }
        };
        logs::emit_launcher_log(
            &app,
            &process_manager,
            &instance.id,
            &exit_banner,
            banner_level,
        );
        let ended_at = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map(|duration| duration.as_secs())
            .unwrap_or(started_at);
        finish_game(
            &app,
            &process_manager,
            &instance,
            pid,
            started_at,
            ended_at,
            clean,
            exit_code,
            launched_from_cli,
            &on_status,
        )
        .await;
        files.cleanup_for(&instance.id, pid);
    });
}

fn validate_world(instance_dir: &Path, world: &str) -> Result<(), LaunchError> {
    let mut components = Path::new(world).components();
    let is_folder = matches!(
        (components.next(), components.next()),
        (Some(std::path::Component::Normal(_)), None)
    );
    if !is_folder {
        return Err(android_error("Quick-play world must be a folder name."));
    }
    if !instance_dir
        .join("saves")
        .join(world)
        .join("level.dat")
        .is_file()
    {
        return Err(android_error(format!(
            "Quick-play world '{world}' was not found in this instance."
        )));
    }
    Ok(())
}

fn android_error(message: impl Into<String>) -> LaunchError {
    LaunchError::Horizon(ingot_minecraft::horizon::HorizonError::Preparation(
        message.into(),
    ))
}

#[cfg(test)]
mod tests {
    use super::*;
    use ingot_minecraft::horizon::HorizonChannel;

    fn release(tag: &str) -> HorizonRelease {
        HorizonRelease {
            tag: tag.to_owned(),
            name: format!("Horizon Android 26.3 ({tag})"),
            published_at: Some("2026-12-17T20:36:04Z".to_owned()),
            channel: HorizonChannel::Stable,
            target_game_version: GAME_VERSION.to_owned(),
            asset_url: None,
            asset_name: None,
            asset_size: None,
        }
    }

    #[test]
    fn select_android_release_upgrades_superseded_integration_patch_for_same_commit() {
        let releases = vec![release("android-cb2cd02e374f-8a8fea7596cf")];
        let selected =
            select_android_release(&releases, Some("android-cb2cd02e374f-cbff76922762")).unwrap();
        assert_eq!(selected.tag, "android-cb2cd02e374f-8a8fea7596cf");
    }

    #[test]
    fn select_android_release_rejects_unknown_commit_tag() {
        let releases = vec![release("android-cb2cd02e374f-8a8fea7596cf")];
        let result = select_android_release(&releases, Some("android-deadbeef1234-cbff76922762"));
        assert!(result.is_err());
    }

    #[test]
    fn restart_is_permitted_once_for_clean_exit() {
        assert!(should_restart_after_exit(0, true, false));
        assert!(!should_restart_after_exit(0, true, true));
        assert!(!should_restart_after_exit(0, false, false));
        assert!(!should_restart_after_exit(1, true, false));
    }
}
