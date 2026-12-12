mod logs;
mod session;
mod status;

use super::exit::finish_game;
use ingot_minecraft::horizon::{
    available_releases, create_session_file, HorizonRelease, HorizonSessionGuard,
};
use ingot_minecraft::instance::InstanceConfig;
use ingot_minecraft::launcher::models::{LaunchError, QuickPlayOptions, StatusFn};
use ingot_minecraft::launcher::prepare::PreparationEffects;
use ingot_minecraft::launcher::process::ProcessManager;
pub(super) use session::HorizonAndroidSessionFiles;
use status::HorizonAndroidLaunchState;
use std::path::Path;
use std::path::PathBuf;
use std::time::{Duration, SystemTime, UNIX_EPOCH};
use tauri::{AppHandle, Manager, Runtime};

const GAME_VERSION: &str = "26.3";
const START_TIMEOUT: Duration = Duration::from_secs(60 * 60);
const START_POLL_INTERVAL: Duration = Duration::from_millis(250);
const MONITOR_INTERVAL: Duration = Duration::from_secs(1);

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

pub(super) async fn start_activity<R: Runtime>(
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
        return Err(android_error(
            "The selected Horizon Android version is not available.",
        ));
    }

    releases
        .first()
        .cloned()
        .ok_or_else(|| android_error("No Horizon Android versions are published yet."))
}

pub(super) async fn wait_for_running(
    process_manager: &ProcessManager,
    instance_id: &str,
    reservation_id: u64,
    files: &HorizonAndroidSessionFiles,
    report_progress: &ingot_minecraft::launcher::progress::ProgressCallback,
) -> Result<u32, LaunchError> {
    let started_at = tokio::time::Instant::now();
    loop {
        match files.read_status()? {
            Some(HorizonAndroidLaunchState::Preparing {
                phase,
                current_step,
                total_steps,
                detail,
            }) => report_progress(&phase, current_step, total_steps, &detail),
            Some(HorizonAndroidLaunchState::Running { pid }) if pid > 0 => return Ok(pid),
            Some(HorizonAndroidLaunchState::Running { .. }) => {
                return Err(android_error(
                    "Horizon Android reported an invalid process id.",
                ));
            }
            Some(HorizonAndroidLaunchState::Failed { message }) => {
                return Err(android_error(message));
            }
            Some(HorizonAndroidLaunchState::Exited { exit_code }) => {
                return Err(android_error(format!(
                    "Horizon Android exited before launch completed (code {exit_code})."
                )));
            }
            None => {}
        }

        if started_at.elapsed() >= START_TIMEOUT {
            files.write_stop_request()?;
            return Err(android_error("Timed out while starting Horizon Android."));
        }

        tokio::select! {
            _ = process_manager.wait_for_starting_cancelled(instance_id, reservation_id) => {
                files.write_stop_request()?;
                return Err(LaunchError::ReservationCancelled);
            }
            _ = tokio::time::sleep(START_POLL_INTERVAL) => {}
        }
    }
}

pub(super) fn spawn_monitor<R: Runtime>(
    app: AppHandle<R>,
    process_manager: ProcessManager,
    instance: InstanceConfig,
    files: HorizonAndroidSessionFiles,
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
        let mut log_offset = 0_u64;
        let mut pending = Vec::new();
        let mut log_read_failed = false;

        loop {
            if !log_read_failed {
                if let Err(error) = logs::stream_new_log_lines(
                    &app,
                    &process_manager,
                    &instance.id,
                    files.log_path(),
                    &mut log_offset,
                    &mut pending,
                )
                .await
                {
                    eprintln!("[Horizon Android] Could not read game logs: {error}");
                    log_read_failed = true;
                }
            }

            let alive_entry = entry.clone();
            let alive =
                match tokio::task::spawn_blocking(move || crate::running::is_alive(&alive_entry))
                    .await
                {
                    Ok(alive) => alive,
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

        if !pending.is_empty() {
            logs::flush_log_lines(&app, &process_manager, &instance.id, &mut pending);
        }

        let (clean, exit_code) = match files.read_status() {
            Ok(Some(HorizonAndroidLaunchState::Exited { exit_code })) => {
                (exit_code == 0, Some(exit_code))
            }
            Ok(_) => (false, None),
            Err(error) => {
                eprintln!("[Horizon Android] Could not read exit state: {error}");
                (false, None)
            }
        };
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
