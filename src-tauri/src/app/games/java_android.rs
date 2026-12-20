use super::android::logs::{self, LogStreamState};
use super::android::session::{AndroidLaunchChannel, HorizonAndroidSessionFiles};
use super::android::status::HorizonAndroidLaunchState;
use super::exit::finish_game;
use crate::system::LauncherSettings;
use ingot_minecraft::instance::{AndroidRenderer, InstanceConfig};
use ingot_minecraft::launcher::arguments::JvmProfile;
use ingot_minecraft::launcher::models::{LaunchError, QuickPlayOptions, StatusFn};
use ingot_minecraft::launcher::prepare::{prepare_launch_environment, LaunchDirectories};
use ingot_minecraft::launcher::process::{ProcessManager, StartingGuard};
use ingot_minecraft::launcher::progress::ProgressCallback;
use ingot_minecraft::launcher::service::{build_java_launch_spec, CommandContext, JavaLaunchSpec};
use ingot_minecraft::logs::LogLevel;
use serde::Serialize;
use std::path::{Path, PathBuf};
use std::time::{Duration, SystemTime, UNIX_EPOCH};
use tauri::{AppHandle, Manager, Runtime};

const STARTUP_HANDSHAKE_TIMEOUT: Duration = Duration::from_secs(30);
const START_TIMEOUT: Duration = Duration::from_secs(60 * 60);
const START_POLL_INTERVAL: Duration = Duration::from_millis(250);
const MONITOR_INTERVAL: Duration = Duration::from_secs(1);

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct JavaAndroidRequest {
    schema: u32,
    runtime_archive: String,
    runtime_major: u32,
    renderer_id: String,
    instance_dir: String,
    natives_dir: String,
    cache_dir: String,
    main_class: String,
    classpath_entries: Vec<String>,
    jvm_args: Vec<String>,
    game_args: Vec<String>,
    has_java_agent: bool,
    log_path: String,
}

pub(super) struct PreparedJavaAndroidLaunch {
    pub(super) spec: JavaLaunchSpec,
    pub(super) runtime_archive: PathBuf,
    pub(super) renderer_id: String,
    pub(super) cache_dir: PathBuf,
    pub(super) redacted_tokens: Vec<String>,
}

pub(super) struct RunningJavaAndroid {
    pub(super) pid: u32,
    pub(super) log_stream: LogStreamState,
}

fn build_request_payload(
    prepared: &PreparedJavaAndroidLaunch,
    log_path: &Path,
) -> JavaAndroidRequest {
    let classpath_entries = prepared
        .spec
        .classpath_entries
        .iter()
        .map(|entry| entry.to_string_lossy().into_owned())
        .collect();
    JavaAndroidRequest {
        schema: 1,
        runtime_archive: prepared.runtime_archive.to_string_lossy().into_owned(),
        runtime_major: ingot_minecraft::java_android_runtime::normalize_runtime_major(
            prepared.spec.java_major,
        ),
        renderer_id: prepared.renderer_id.clone(),
        instance_dir: prepared.spec.instance_dir.to_string_lossy().into_owned(),
        natives_dir: prepared.spec.natives_dir.to_string_lossy().into_owned(),
        cache_dir: prepared.cache_dir.to_string_lossy().into_owned(),
        main_class: prepared.spec.main_class.clone(),
        classpath_entries,
        jvm_args: prepared.spec.jvm_args.clone(),
        game_args: prepared.spec.game_args.clone(),
        has_java_agent: prepared.spec.has_java_agent,
        log_path: log_path.to_string_lossy().into_owned(),
    }
}

#[allow(clippy::too_many_arguments)]
pub(super) async fn prepare_launch<R: Runtime>(
    app: &AppHandle<R>,
    client: &reqwest::Client,
    instance: &InstanceConfig,
    instance_dir: &Path,
    data_dir: &Path,
    global_settings: &LauncherSettings,
    quick_play: Option<&QuickPlayOptions>,
    report_prog: &ProgressCallback,
) -> Result<PreparedJavaAndroidLaunch, LaunchError> {
    let cache_dir = data_dir.join("cache");
    let assets_dir = data_dir.join("assets");
    let libraries_dir = data_dir.join("libraries");

    let prep = prepare_launch_environment(
        &super::preparation::NativePreparation::new(app),
        client,
        instance,
        LaunchDirectories {
            cache: &cache_dir,
            assets: &assets_dir,
            libraries: &libraries_dir,
        },
        global_settings.integrations.asset_workers,
        report_prog.clone(),
    )
    .await?;

    let context = CommandContext {
        instance,
        settings: global_settings,
        instance_dir,
        cache_dir: &cache_dir,
        assets_dir: &assets_dir,
        libraries_dir: &libraries_dir,
        quick_play,
    };
    let spec =
        build_java_launch_spec(client, &prep, context, JvmProfile::Android, report_prog).await?;
    let runtime_archive = prep.java_bin.clone();
    let redacted_tokens = if prep.auth.access_token.is_empty() || prep.auth.access_token == "0" {
        Vec::new()
    } else {
        vec![prep.auth.access_token.clone()]
    };

    let renderer = instance
        .android_renderer
        .unwrap_or(AndroidRenderer::Opengles3Ltw);

    Ok(PreparedJavaAndroidLaunch {
        spec,
        runtime_archive,
        renderer_id: renderer.id().to_owned(),
        cache_dir,
        redacted_tokens,
    })
}

async fn start_activity<R: Runtime>(
    app: &AppHandle<R>,
    files: &HorizonAndroidSessionFiles,
    data_dir: &Path,
    prepared: &PreparedJavaAndroidLaunch,
) -> Result<(), LaunchError> {
    let window = app
        .get_webview_window("main")
        .ok_or_else(|| java_android_error("Ingot's Android window is not available."))?;
    let ticket = serde_json::to_string(files.ticket()).map_err(|error| {
        java_android_error(format!("Could not encode Java Android ticket: {error}"))
    })?;
    let data_dir_json =
        serde_json::to_string(&data_dir.to_string_lossy().into_owned()).map_err(|error| {
            java_android_error(format!("Could not encode Java Android data path: {error}"))
        })?;
    let runtime_json = serde_json::to_string(
        &prepared.runtime_archive.to_string_lossy().into_owned(),
    )
    .map_err(|error| {
        java_android_error(format!(
            "Could not encode Java Android runtime path: {error}"
        ))
    })?;
    let renderer_json = serde_json::to_string(&prepared.renderer_id).map_err(|error| {
        java_android_error(format!("Could not encode Java Android renderer: {error}"))
    })?;
    let script = format!(
        "(() => {{ const host = window.IngotHost; if (!host || !host.launchJavaSession) {{ throw new Error('Java Android bridge is unavailable'); }} host.launchJavaSession({ticket}, {data_dir_json}, {runtime_json}, {renderer_json}); }})()"
    );
    window.eval(&script).map_err(|error| {
        java_android_error(format!("Could not request Java Android launch: {error}"))
    })
}

pub(super) async fn start_and_wait<R: Runtime>(
    app: &AppHandle<R>,
    process_manager: &ProcessManager,
    instance_id: &str,
    starting_guard: &StartingGuard,
    data_dir: &Path,
    prepared: &PreparedJavaAndroidLaunch,
    report_progress: &ProgressCallback,
) -> Result<(HorizonAndroidSessionFiles, RunningJavaAndroid), LaunchError> {
    let files = HorizonAndroidSessionFiles::create_with_payload(
        data_dir,
        AndroidLaunchChannel::Java,
        instance_id,
        |log_path| build_request_payload(prepared, log_path),
    )?;
    if let Err(error) = starting_guard.check_active() {
        files.cleanup_terminal();
        return Err(error);
    }
    if let Err(error) = start_activity(app, &files, data_dir, prepared).await {
        files.cleanup_terminal();
        return Err(error);
    }

    let started_at = tokio::time::Instant::now();
    let mut log_stream = LogStreamState::with_redacted_tokens(prepared.redacted_tokens.clone());
    let mut seen_status = false;
    let reservation_id = starting_guard.reservation_id();

    loop {
        log_stream
            .stream_available(app, process_manager, instance_id, files.log_path())
            .await;

        let status = match files.read_status() {
            Ok(status) => status,
            Err(error) => {
                let _ = files.write_stop_request();
                log_stream
                    .finish(app, process_manager, instance_id, files.log_path())
                    .await;
                return Err(error);
            }
        };

        match status {
            Some(HorizonAndroidLaunchState::Preparing {
                phase,
                current_step,
                total_steps,
                detail,
                ..
            }) => {
                seen_status = true;
                report_progress(&phase, current_step, total_steps, &detail);
            }
            Some(HorizonAndroidLaunchState::Running { pid }) if pid > 0 => {
                return Ok((files, RunningJavaAndroid { pid, log_stream }));
            }
            Some(HorizonAndroidLaunchState::Running { .. }) => {
                return Err(finish_failed_start(
                    app,
                    process_manager,
                    instance_id,
                    &files,
                    &mut log_stream,
                    "Java Android reported an invalid process id.".to_owned(),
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
                )
                .await);
            }
            Some(HorizonAndroidLaunchState::Exited { exit_code, .. }) => {
                return Err(finish_failed_start(
                    app,
                    process_manager,
                    instance_id,
                    &files,
                    &mut log_stream,
                    format!("Java Android exited before launch completed (code {exit_code})."),
                )
                .await);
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
                        "Timed out waiting for Java Android to start.".to_owned(),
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
                "Timed out while starting Java Android.".to_owned(),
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

async fn finish_failed_start<R: Runtime>(
    app: &AppHandle<R>,
    process_manager: &ProcessManager,
    instance_id: &str,
    files: &HorizonAndroidSessionFiles,
    log_stream: &mut LogStreamState,
    message: String,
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
    files.cleanup_terminal();
    java_android_error(message)
}

#[allow(clippy::too_many_arguments)]
pub(super) fn spawn_monitor<R: Runtime>(
    app: AppHandle<R>,
    process_manager: ProcessManager,
    instance: InstanceConfig,
    files: HorizonAndroidSessionFiles,
    mut log_stream: LogStreamState,
    pid: u32,
    proc_start: u64,
    started_at: u64,
    launched_from_cli: bool,
    on_status: StatusFn,
) {
    tokio::spawn(async move {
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
                        eprintln!("[Java Android] Process liveness check failed: {error}");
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
                eprintln!("[Java Android] Could not read exit state: {error}");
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

fn java_android_error(message: impl Into<String>) -> LaunchError {
    LaunchError::ProcessSpawn(std::io::Error::other(message.into()))
}
