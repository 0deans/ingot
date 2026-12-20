use super::exit::{finish_game, handle_launcher_behavior_on_launch};
#[cfg(not(target_os = "android"))]
use super::preparation::NativePreparation;
use crate::app::instances::ensure_instance_dir;
use crate::system::{self, LauncherSettings};
use ingot_minecraft::horizon::HorizonSessionGuard;
use ingot_minecraft::instance::InstanceConfig;
use ingot_minecraft::launcher::models::{
    InstanceStatusEvent, LaunchError, LaunchProgressEvent, QuickPlayOptions, StatusFn,
};
#[cfg(not(target_os = "android"))]
use ingot_minecraft::launcher::prepare::{prepare_launch_environment, LaunchDirectories};
use ingot_minecraft::launcher::process::ProcessManager;
use ingot_minecraft::launcher::progress::{make_progress_reporter, ProgressCallback};
use ingot_minecraft::launcher::service::spawn_and_commit_process;
#[cfg(not(target_os = "android"))]
use ingot_minecraft::launcher::service::{prepare_game_command, CommandContext};
use ingot_minecraft::logs::{InstanceLogBatchEvent, InstanceLogEvent, LogLevel};
use std::path::Path;
use std::sync::Arc;
use std::time::{Duration, SystemTime, UNIX_EPOCH};
use tauri::{AppHandle, Manager, Runtime};
use tokio::io::{AsyncBufReadExt, AsyncRead, BufReader};

#[derive(Default)]
pub(crate) struct LaunchSessionOptions {
    pub(crate) quick_play: Option<QuickPlayOptions>,
    pub(crate) launched_from_cli: bool,
    pub(crate) extra_env: Vec<(String, String)>,
    pub(crate) on_reserved: Option<tokio::sync::oneshot::Sender<u64>>,
}

#[derive(Debug, thiserror::Error)]
pub(crate) enum GameLaunchError {
    #[error(transparent)]
    Launcher(#[from] LaunchError),

    #[error(
        "Version change transaction is in incomplete state: {0:?}. Please recover or revert it first."
    )]
    IncompleteTransaction(ingot_version_change::TransactionPhase),

    #[error("Cannot inspect version change recovery state: {0}")]
    TransactionInspection(#[source] Box<ingot_version_change::VersionChangeError>),
}

enum PreparedGameLaunch {
    #[cfg_attr(target_os = "android", allow(dead_code))]
    Native(tokio::process::Command, Option<HorizonSessionGuard>),
    #[cfg(target_os = "android")]
    HorizonAndroid(super::android::PreparedHorizonAndroidLaunch),
    #[cfg(target_os = "android")]
    JavaAndroid(super::java_android::PreparedJavaAndroidLaunch),
}

impl GameLaunchError {
    pub(crate) fn is_reservation_cancelled(&self) -> bool {
        matches!(self, Self::Launcher(LaunchError::ReservationCancelled))
    }
}

pub(crate) async fn launch_minecraft_with_options<R: Runtime, FProg, FStatus>(
    app: AppHandle<R>,
    process_manager: ProcessManager,
    client: reqwest::Client,
    instance_id: String,
    options: LaunchSessionOptions,
    on_progress: FProg,
    on_status: FStatus,
) -> Result<u32, GameLaunchError>
where
    FProg: Fn(LaunchProgressEvent) + Send + Sync + 'static,
    FStatus: Fn(InstanceStatusEvent) + Send + Sync + 'static,
{
    let LaunchSessionOptions {
        quick_play,
        launched_from_cli,
        extra_env,
        on_reserved,
    } = options;
    let reservation = reserve_instance_launch(
        &crate::app::state(&app).instances,
        &process_manager,
        &instance_id,
    )
    .await?;
    let instance = reservation.instance;

    #[cfg(target_os = "android")]
    if matches!(
        instance.loader,
        ingot_minecraft::instance::ModLoaderType::Forge
            | ingot_minecraft::instance::ModLoaderType::NeoForge
    ) {
        return Err(LaunchError::ProcessSpawn(std::io::Error::other(
            "Forge and NeoForge are not supported on Android yet. Use Vanilla, Fabric, Quilt, or Horizon.",
        ))
        .into());
    }

    let starting_guard = reservation.ownership;
    let reservation_id = starting_guard.reservation_id();
    if let Some(tx) = on_reserved {
        let _ = tx.send(reservation_id);
    }

    let report_prog = make_progress_reporter(instance_id.clone(), on_progress);

    let data_dir = app
        .path()
        .app_data_dir()
        .map_err(|source| LaunchError::AppDataDir(std::io::Error::other(source)))?;

    let instance_dir = ensure_instance_dir(&app, &instance_id).map_err(LaunchError::InstanceDir)?;
    ensure_transaction_ready(&instance_dir)?;

    let global_settings = system::load_settings(&app).map_err(LaunchError::Settings)?;

    let prepared = tokio::select! {
        biased;
        _ = process_manager.wait_for_starting_cancelled(&instance_id, reservation_id) => {
            return Err(LaunchError::ReservationCancelled.into());
        }
        prepared = prepare_launch_command(LaunchCommandInput {
            app: &app,
            client: &client,
            instance: &instance,
            instance_dir: &instance_dir,
            data_dir: &data_dir,
            global_settings: &global_settings,
            quick_play: quick_play.as_ref(),
            extra_env: &extra_env,
            report_prog: &report_prog,
        }) => {
            prepared?
        }
    };

    starting_guard.check_active()?;

    // Run pre-launch synchronization without blocking the async executor
    let app_sync = app.clone();
    let instance_sync = instance.clone();
    let instance_dir_sync = instance_dir.clone();
    match tokio::task::spawn_blocking(move || {
        crate::app::sync::sync_before_launch(&app_sync, &instance_sync, &instance_dir_sync)
    })
    .await
    {
        Ok(Ok(())) => {}
        Ok(Err(e)) => {
            eprintln!("[Launcher] Warning: Pre-launch sync failed: {e}");
        }
        Err(e) => {
            eprintln!("[Launcher] Warning: Pre-launch sync task failed: {e}");
        }
    }

    starting_guard.check_active()?;

    report_prog("Starting Game", 10, 10, "Launching Minecraft process...");

    let now = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0);

    if !process_manager.has_running_processes(&instance_id) {
        process_manager.clear_instance_logs(&instance_id);
    }
    let launch_banner = format!(
        "[Ingot] Launching {} ({} {:?})...",
        instance.name, instance.game_version, instance.loader
    );
    emit_instance_log(
        &app,
        &process_manager,
        &instance_id,
        &launch_banner,
        LogLevel::Launcher,
    );

    match prepared {
        PreparedGameLaunch::Native(command, session_guard) => {
            let (mut child, pid) = spawn_and_commit_process(command, starting_guard, now).await?;
            crate::running::add(&app, crate::running::Kind::Game, &instance_id, pid, now);

            let (log_tx, log_rx) = tokio::sync::mpsc::channel::<(String, LogLevel)>(1024);
            let mut reader_handles = Vec::new();
            if let Some(handle) = spawn_log_reader(child.stdout.take(), log_tx.clone()) {
                reader_handles.push(handle);
            }
            if let Some(handle) = spawn_log_reader(child.stderr.take(), log_tx.clone()) {
                reader_handles.push(handle);
            }
            drop(log_tx);
            reader_handles.push(spawn_log_batcher(
                log_rx,
                &app,
                &process_manager,
                &instance_id,
            ));

            on_status(InstanceStatusEvent {
                instance_id: instance_id.clone(),
                is_running: true,
                pid,
                started_at: now,
            });

            handle_launcher_behavior_on_launch(
                &app,
                global_settings.launcher_behavior.as_str(),
                &instance_id,
                launched_from_cli,
            );

            spawn_exit_monitor(ExitMonitorContext {
                app,
                process_manager,
                instance,
                child,
                pid,
                started_at: now,
                launched_from_cli,
                reader_handles,
                session_guard,
                on_status: Arc::new(on_status),
            });

            Ok(pid)
        }
        #[cfg(target_os = "android")]
        PreparedGameLaunch::HorizonAndroid(prepared) => {
            let (files, mut running) = super::android::start_and_wait(
                &app,
                &process_manager,
                &instance_id,
                &starting_guard,
                &data_dir,
                &prepared,
                &report_prog,
            )
            .await?;
            let pid = running.pid;
            let proc_start_result =
                tokio::task::spawn_blocking(move || crate::running::process_start(pid)).await;
            let proc_start = match proc_start_result {
                Ok(Some(proc_start)) => proc_start,
                Ok(None) => {
                    let _ = files.write_stop_request();
                    return Err(super::android::fail_after_dead_running_process(
                        &app,
                        &process_manager,
                        &instance_id,
                        &files,
                        &mut running.log_stream,
                    )
                    .await
                    .into());
                }
                Err(error) => {
                    let _ = files.write_stop_request();
                    running
                        .log_stream
                        .finish(&app, &process_manager, &instance_id, files.log_path())
                        .await;
                    return Err(LaunchError::Horizon(
                        ingot_minecraft::horizon::HorizonError::Preparation(format!(
                            "Horizon Android process inspection failed: {error}"
                        )),
                    )
                    .into());
                }
            };
            if let Err(error) = files.record_active_session(&instance_id, pid) {
                let _ = files.write_stop_request();
                running
                    .log_stream
                    .finish(&app, &process_manager, &instance_id, files.log_path())
                    .await;
                return Err(error.into());
            }
            if let Err(error) = starting_guard.commit(pid, now) {
                // Leave .stop and .active.json intact so `:horizon` observes the stop request
                // and startup recovery can clean up after the process exits.
                let _ = files.write_stop_request();
                running
                    .log_stream
                    .finish(&app, &process_manager, &instance_id, files.log_path())
                    .await;
                return Err(error.into());
            }

            let app_running = app.clone();
            let id_running = instance_id.clone();
            if let Err(error) = tokio::task::spawn_blocking(move || {
                crate::running::add(
                    &app_running,
                    crate::running::Kind::Game,
                    &id_running,
                    pid,
                    now,
                );
            })
            .await
            {
                eprintln!("[Horizon Android] Could not persist running process record: {error}");
            }
            on_status(InstanceStatusEvent {
                instance_id: instance_id.clone(),
                is_running: true,
                pid,
                started_at: now,
            });
            handle_launcher_behavior_on_launch(
                &app,
                global_settings.launcher_behavior.as_str(),
                &instance_id,
                launched_from_cli,
            );
            super::android::spawn_monitor(
                app,
                process_manager,
                instance,
                files,
                running.log_stream,
                pid,
                proc_start,
                now,
                launched_from_cli,
                prepared.session_guard,
                Arc::new(on_status),
            );
            Ok(pid)
        }
        #[cfg(target_os = "android")]
        PreparedGameLaunch::JavaAndroid(prepared) => {
            let (files, mut running) = super::java_android::start_and_wait(
                &app,
                &process_manager,
                &instance_id,
                &starting_guard,
                &data_dir,
                &prepared,
                &report_prog,
            )
            .await?;
            let pid = running.pid;
            let proc_start_result =
                tokio::task::spawn_blocking(move || crate::running::process_start(pid)).await;
            let proc_start = match proc_start_result {
                Ok(Some(proc_start)) => proc_start,
                Ok(None) => {
                    let _ = files.write_stop_request();
                    running
                        .log_stream
                        .finish(&app, &process_manager, &instance_id, files.log_path())
                        .await;
                    files.cleanup_terminal();
                    return Err(LaunchError::ProcessSpawn(std::io::Error::other(
                        "Java Android did not report a live process.",
                    ))
                    .into());
                }
                Err(error) => {
                    let _ = files.write_stop_request();
                    running
                        .log_stream
                        .finish(&app, &process_manager, &instance_id, files.log_path())
                        .await;
                    return Err(LaunchError::ProcessSpawn(std::io::Error::other(format!(
                        "Java Android process inspection failed: {error}"
                    )))
                    .into());
                }
            };
            if let Err(error) = files.record_active_session(&instance_id, pid) {
                let _ = files.write_stop_request();
                running
                    .log_stream
                    .finish(&app, &process_manager, &instance_id, files.log_path())
                    .await;
                return Err(error.into());
            }
            if let Err(error) = starting_guard.commit(pid, now) {
                let _ = files.write_stop_request();
                running
                    .log_stream
                    .finish(&app, &process_manager, &instance_id, files.log_path())
                    .await;
                return Err(error.into());
            }

            let app_running = app.clone();
            let id_running = instance_id.clone();
            if let Err(error) = tokio::task::spawn_blocking(move || {
                crate::running::add(
                    &app_running,
                    crate::running::Kind::Game,
                    &id_running,
                    pid,
                    now,
                );
            })
            .await
            {
                eprintln!("[Java Android] Could not persist running process record: {error}");
            }
            on_status(InstanceStatusEvent {
                instance_id: instance_id.clone(),
                is_running: true,
                pid,
                started_at: now,
            });
            handle_launcher_behavior_on_launch(
                &app,
                global_settings.launcher_behavior.as_str(),
                &instance_id,
                launched_from_cli,
            );
            super::java_android::spawn_monitor(
                app,
                process_manager,
                instance,
                files,
                running.log_stream,
                pid,
                proc_start,
                now,
                launched_from_cli,
                Arc::new(on_status),
            );
            Ok(pid)
        }
    }
}

struct LaunchCommandInput<'a, R: Runtime> {
    app: &'a AppHandle<R>,
    client: &'a reqwest::Client,
    instance: &'a InstanceConfig,
    instance_dir: &'a Path,
    data_dir: &'a Path,
    global_settings: &'a LauncherSettings,
    quick_play: Option<&'a QuickPlayOptions>,
    extra_env: &'a [(String, String)],
    report_prog: &'a ProgressCallback,
}

async fn prepare_launch_command<R: Runtime>(
    input: LaunchCommandInput<'_, R>,
) -> Result<PreparedGameLaunch, LaunchError> {
    let LaunchCommandInput {
        app,
        client,
        instance,
        instance_dir,
        data_dir,
        global_settings,
        quick_play,
        extra_env,
        report_prog,
    } = input;
    #[cfg(not(target_os = "android"))]
    let (cache_dir, assets_dir, libraries_dir) = (
        data_dir.join("cache"),
        data_dir.join("assets"),
        data_dir.join("libraries"),
    );

    if instance.loader == ingot_minecraft::instance::ModLoaderType::Horizon {
        #[cfg(target_os = "android")]
        {
            let prepared = super::android::prepare_launch(
                app,
                client,
                instance,
                instance_dir,
                data_dir,
                quick_play,
                report_prog,
            )
            .await?;
            return Ok(PreparedGameLaunch::HorizonAndroid(prepared));
        }

        #[cfg(not(target_os = "android"))]
        {
            let (command, session_guard) = super::horizon::prepare_horizon_game_command(
                app,
                client,
                instance,
                instance_dir,
                data_dir,
                global_settings.integrations.asset_workers,
                report_prog,
            )
            .await?;
            return Ok(PreparedGameLaunch::Native(command, session_guard));
        }
    }

    #[cfg(target_os = "android")]
    {
        let prepared = super::java_android::prepare_launch(
            app,
            client,
            instance,
            instance_dir,
            data_dir,
            global_settings,
            quick_play,
            report_prog,
        )
        .await?;
        let _ = extra_env;
        return Ok(PreparedGameLaunch::JavaAndroid(prepared));
    }

    #[cfg(not(target_os = "android"))]
    {
        let prep = prepare_launch_environment(
            &NativePreparation::new(app),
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
        let mut command = prepare_game_command(client, &prep, context, report_prog).await?;
        for (key, value) in extra_env {
            command.env(key, value);
        }

        Ok(PreparedGameLaunch::Native(command, None))
    }
}

fn emit_instance_log<R: Runtime>(
    app: &AppHandle<R>,
    process_manager: &ProcessManager,
    instance_id: &str,
    message: &str,
    level: LogLevel,
) {
    let line = process_manager.append_instance_log(instance_id, message, level);
    crate::app::events::instance_log(
        app,
        InstanceLogEvent {
            instance_id: instance_id.to_owned(),
            line,
        },
    );
}

const LOG_BATCH_INTERVAL: Duration = Duration::from_millis(50);
const LOG_BATCH_MAX_LINES: usize = 100;

fn spawn_log_reader<S>(
    stream: Option<S>,
    tx: tokio::sync::mpsc::Sender<(String, LogLevel)>,
) -> Option<tokio::task::JoinHandle<()>>
where
    S: AsyncRead + Unpin + Send + 'static,
{
    let stream = stream?;
    Some(tokio::spawn(async move {
        let mut lines = BufReader::new(stream).lines();
        while let Ok(Some(raw)) = lines.next_line().await {
            if tx.send((raw, LogLevel::Info)).await.is_err() {
                break;
            }
        }
    }))
}

fn flush_log_batch<R: Runtime>(
    app: &AppHandle<R>,
    process_manager: &ProcessManager,
    instance_id: &str,
    pending: &mut Vec<(String, LogLevel)>,
) {
    if pending.is_empty() {
        return;
    }
    let lines = process_manager.append_instance_logs_batch(instance_id, pending);
    pending.clear();
    if !lines.is_empty() {
        crate::app::events::instance_log_batch(
            app,
            InstanceLogBatchEvent {
                instance_id: instance_id.to_owned(),
                lines,
            },
        );
    }
}

fn spawn_log_batcher<R: Runtime>(
    mut rx: tokio::sync::mpsc::Receiver<(String, LogLevel)>,
    app: &AppHandle<R>,
    process_manager: &ProcessManager,
    instance_id: &str,
) -> tokio::task::JoinHandle<()> {
    let pm = process_manager.clone();
    let app = app.clone();
    let instance_id = instance_id.to_owned();
    tokio::spawn(async move {
        let mut interval = tokio::time::interval(LOG_BATCH_INTERVAL);
        interval.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Skip);
        let mut pending = Vec::with_capacity(LOG_BATCH_MAX_LINES);
        loop {
            tokio::select! {
                maybe_entry = rx.recv() => {
                    match maybe_entry {
                        Some(entry) => {
                            pending.push(entry);
                            if pending.len() >= LOG_BATCH_MAX_LINES {
                                flush_log_batch(&app, &pm, &instance_id, &mut pending);
                            }
                        }
                        None => {
                            flush_log_batch(&app, &pm, &instance_id, &mut pending);
                            break;
                        }
                    }
                }
                _ = interval.tick() => {
                    flush_log_batch(&app, &pm, &instance_id, &mut pending);
                }
            }
        }
    })
}

fn format_exit_log_message(exit_code: Option<i32>) -> String {
    match exit_code {
        Some(0) => "[Ingot] Process exited normally (code 0).".to_string(),
        Some(code) => format!("[Ingot] Failed: Process exited with code {code}."),
        None => "[Ingot] Process terminated.".to_string(),
    }
}

struct ExitMonitorContext<R: Runtime> {
    app: AppHandle<R>,
    process_manager: ProcessManager,
    instance: InstanceConfig,
    child: tokio::process::Child,
    pid: u32,
    started_at: u64,
    launched_from_cli: bool,
    reader_handles: Vec<tokio::task::JoinHandle<()>>,
    session_guard: Option<HorizonSessionGuard>,
    on_status: StatusFn,
}

fn spawn_exit_monitor<R: Runtime>(ctx: ExitMonitorContext<R>) {
    tokio::spawn(async move {
        let ExitMonitorContext {
            app,
            process_manager,
            instance,
            mut child,
            pid,
            started_at,
            launched_from_cli,
            reader_handles,
            session_guard,
            on_status,
        } = ctx;
        let _guard = session_guard;
        let (clean, exit_code) = match child.wait().await {
            Ok(status) => {
                println!(
                    "[Launcher] Minecraft process exited with status: {}",
                    status
                );
                (status.success(), status.code())
            }
            Err(e) => {
                eprintln!("[Launcher] Error waiting for Minecraft process: {e}");
                (false, None)
            }
        };
        for mut handle in reader_handles {
            if tokio::time::timeout(Duration::from_secs(1), &mut handle)
                .await
                .is_err()
            {
                handle.abort();
            }
        }
        let exit_msg = format_exit_log_message(exit_code);
        emit_instance_log(
            &app,
            &process_manager,
            &instance.id,
            &exit_msg,
            LogLevel::Launcher,
        );
        let ended = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map(|d| d.as_secs())
            .unwrap_or(started_at);
        finish_game(
            &app,
            &process_manager,
            &instance,
            pid,
            started_at,
            ended,
            clean,
            exit_code,
            launched_from_cli,
            &on_status,
        )
        .await;
    });
}

fn ensure_transaction_ready(instance_dir: &std::path::Path) -> Result<(), GameLaunchError> {
    let incomplete = ingot_version_change::detect_incomplete_transaction(instance_dir)
        .map_err(|source| GameLaunchError::TransactionInspection(Box::new(source)))?;
    if let Some(transaction) = incomplete {
        return Err(GameLaunchError::IncompleteTransaction(transaction.phase));
    }
    Ok(())
}

struct InstanceLaunchReservation {
    ownership: ingot_minecraft::launcher::process::StartingGuard,
    instance: InstanceConfig,
}

async fn reserve_instance_launch(
    repository: &std::sync::Arc<ingot_core::metadata::MetadataRepository<InstanceConfig>>,
    processes: &ProcessManager,
    id: &str,
) -> Result<InstanceLaunchReservation, LaunchError> {
    #[cfg(target_os = "android")]
    let ownership = processes.reserve_exclusive_starting(id).await?;
    #[cfg(not(target_os = "android"))]
    let ownership = processes.reserve_starting(id).await?;
    let repo = std::sync::Arc::clone(repository);
    let id_owned = id.to_owned();
    let instance = tokio::task::spawn_blocking(move || {
        repo.load()?
            .into_iter()
            .find(|instance| instance.id == id_owned)
            .ok_or_else(|| LaunchError::InstanceNotFound(id_owned.clone()))
    })
    .await
    .map_err(|e| LaunchError::Io(std::io::Error::other(e)))??;
    Ok(InstanceLaunchReservation {
        ownership,
        instance,
    })
}

pub(crate) async fn launch_instance_with_events<R: Runtime>(
    app: AppHandle<R>,
    instance_id: String,
    quick_play: Option<QuickPlayOptions>,
) -> Result<u32, GameLaunchError> {
    launch_instance_with_options(
        app,
        instance_id,
        LaunchSessionOptions {
            quick_play,
            ..Default::default()
        },
    )
    .await
}

pub(crate) async fn launch_instance_with_options<R: Runtime>(
    app: AppHandle<R>,
    instance_id: String,
    options: LaunchSessionOptions,
) -> Result<u32, GameLaunchError> {
    crate::app::lifecycle::adopt_running_games(&app).await;
    let pm = crate::app::state(&app).games.clone();
    let client = crate::app::state(&app).http.clone();

    let app_prog = app.clone();
    let on_prog = move |ev: LaunchProgressEvent| {
        crate::app::events::launch_progress(&app_prog, ev);
    };

    let app_stat = app.clone();
    let on_status = move |ev: InstanceStatusEvent| {
        crate::app::events::instance_status(&app_stat, ev);
    };

    launch_minecraft_with_options(app, pm, client, instance_id, options, on_prog, on_status).await
}

#[cfg(test)]
mod tests {
    use super::*;
    use ingot_core::metadata::MetadataRepository;
    use ingot_minecraft::instance::{prepare_instance, ModLoaderType};

    #[test]
    fn transaction_inspection_preserves_decode_cause_and_blocks_launch() {
        use std::error::Error;
        let directory = tempfile::tempdir().unwrap();
        let backup = ingot_version_change::models::backup_dir(directory.path());
        std::fs::create_dir_all(&backup).unwrap();
        std::fs::write(backup.join("journal.json"), b"malformed").unwrap();
        let error = ensure_transaction_ready(directory.path()).unwrap_err();
        assert!(matches!(error, GameLaunchError::TransactionInspection(_)));
        let source = error.source().unwrap();
        assert!(source.is::<Box<ingot_version_change::VersionChangeError>>());
        assert!(source.source().unwrap().is::<serde_json::Error>());
    }

    #[test]
    fn incomplete_transaction_retains_its_phase() {
        let directory = tempfile::tempdir().unwrap();
        let backup = ingot_version_change::models::backup_dir(directory.path());
        std::fs::create_dir_all(&backup).unwrap();
        let journal = ingot_version_change::journal::Journal {
            phase: ingot_version_change::TransactionPhase::Swapping,
            ..Default::default()
        };
        std::fs::write(
            backup.join("journal.json"),
            serde_json::to_vec(&journal).unwrap(),
        )
        .unwrap();
        assert!(matches!(
            ensure_transaction_ready(directory.path()),
            Err(GameLaunchError::IncompleteTransaction(
                ingot_version_change::TransactionPhase::Swapping
            ))
        ));
    }

    #[test]
    fn incomplete_transaction_maps_to_incomplete_recovery_api_error() {
        let directory = tempfile::tempdir().unwrap();
        let backup = ingot_version_change::models::backup_dir(directory.path());
        std::fs::create_dir_all(&backup).unwrap();
        let journal = ingot_version_change::journal::Journal {
            phase: ingot_version_change::TransactionPhase::Swapping,
            ..Default::default()
        };
        std::fs::write(
            backup.join("journal.json"),
            serde_json::to_vec(&journal).unwrap(),
        )
        .unwrap();
        let error = ensure_transaction_ready(directory.path()).unwrap_err();
        let api_error = crate::ipc::ApiError::from(error);
        assert_eq!(
            api_error,
            crate::ipc::ApiError::IncompleteRecovery {
                message: "Cannot launch instance: version change transaction is in incomplete state (Swapping). Please recover or revert it first.".to_string(),
            }
        );
    }

    #[test]
    fn transaction_inspection_maps_to_incomplete_recovery_api_error() {
        let directory = tempfile::tempdir().unwrap();
        let backup = ingot_version_change::models::backup_dir(directory.path());
        std::fs::create_dir_all(&backup).unwrap();
        std::fs::write(backup.join("journal.json"), b"malformed").unwrap();
        let error = ensure_transaction_ready(directory.path()).unwrap_err();
        let api_error = crate::ipc::ApiError::from(error);
        assert!(matches!(
            api_error,
            crate::ipc::ApiError::IncompleteRecovery { .. }
        ));
        assert!(api_error
            .to_string()
            .contains("Cannot inspect version change recovery state"));
    }

    #[tokio::test]
    async fn launch_reservation_reads_latest_metadata_and_releases_missing_targets() {
        let directory = tempfile::tempdir().unwrap();
        let repository = std::sync::Arc::new(MetadataRepository::new(
            directory.path().join("instances.json"),
        ));
        let original = prepare_instance(
            "Fixture".into(),
            "1.20".into(),
            ModLoaderType::Vanilla,
            None,
        )
        .unwrap();
        let id = original.id.clone();
        repository
            .update(|records| {
                records.push(original);
                Ok(())
            })
            .unwrap();
        let processes = ProcessManager::new();
        let maintenance = processes.reserve_maintenance(&id).unwrap();
        assert!(matches!(
            reserve_instance_launch(&repository, &processes, &id).await,
            Err(LaunchError::AlreadyRunning)
        ));
        repository
            .update(|records| {
                records[0].game_version = "1.21".into();
                Ok(())
            })
            .unwrap();
        drop(maintenance);
        let launch = reserve_instance_launch(&repository, &processes, &id)
            .await
            .unwrap();
        assert_eq!(launch.instance.game_version, "1.21");
        drop(launch);
        repository
            .update(|records| {
                records.clear();
                Ok(())
            })
            .unwrap();
        assert!(matches!(
            reserve_instance_launch(&repository, &processes, &id).await,
            Err(LaunchError::InstanceNotFound(_))
        ));
        assert!(!processes.is_running(&id).await);
    }
}
