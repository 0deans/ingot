//! Native lifecycle orchestration; transport handlers only delegate here.
use super::{events, state};
use crate::running::{BusyServer, LeftoverServer, QuitRequest};
use ingot_core::process_tree;
use ingot_minecraft::launcher::{self, InstanceStatusEvent};
use std::path::Path;
use std::sync::atomic::{AtomicBool, Ordering};
use tauri::{Manager, Runtime};

#[derive(Default)]
pub(crate) struct LifecycleState {
    quitting: AtomicBool,
    direct_launch_session: AtomicBool,
    games_adopted: tokio::sync::OnceCell<()>,
}

impl LifecycleState {
    async fn adopt_games_once<F, Fut>(&self, adopt: F)
    where
        F: FnOnce() -> Fut,
        Fut: std::future::Future<Output = ()>,
    {
        self.games_adopted.get_or_init(adopt).await;
    }

    #[cfg(any(desktop, test))]
    pub(crate) fn mark_quitting(&self) {
        self.quitting.store(true, Ordering::SeqCst);
    }

    /// Atomically claims the application quit transition; returns `false` if already quitting.
    pub(crate) fn begin_quitting(&self) -> bool {
        !self.quitting.swap(true, Ordering::SeqCst)
    }

    pub(crate) fn is_quitting(&self) -> bool {
        self.quitting.load(Ordering::SeqCst)
    }

    pub(crate) fn set_direct_launch_session(&self, active: bool) {
        self.direct_launch_session.store(active, Ordering::SeqCst);
    }

    pub(crate) fn is_direct_launch_session(&self) -> bool {
        self.direct_launch_session.load(Ordering::SeqCst)
    }
}

fn get_process_manager<R: Runtime>(app: &tauri::AppHandle<R>) -> &launcher::ProcessManager {
    &state(app).games
}

fn get_server_process_manager<R: Runtime>(
    app: &tauri::AppHandle<R>,
) -> &ingot_server::ServerProcessManager {
    &state(app).servers
}

fn get_server_supervisor_manager<R: Runtime>(
    app: &tauri::AppHandle<R>,
) -> &ingot_server::ServerSupervisorManager {
    &state(app).supervisor
}

/// Re-attaches the games that were running when Ingot last closed (once per run)
pub(crate) async fn adopt_running_games<R: Runtime>(app: &tauri::AppHandle<R>) {
    state(app)
        .lifecycle
        .adopt_games_once(|| async {
            let app_stat = app.clone();
            let on_status = std::sync::Arc::new(move |ev: InstanceStatusEvent| {
                events::instance_status(&app_stat, ev);
            });
            crate::app::games::adopt_running(
                app.clone(),
                get_process_manager(app).clone(),
                on_status,
            )
            .await;
        })
        .await;
}

/// Servers that are running, starting or sleeping
pub(crate) async fn busy_servers<R: Runtime>(app: &tauri::AppHandle<R>) -> Vec<BusyServer> {
    let pm = get_server_process_manager(app);
    let configs = crate::app::server_config::load_servers(app).unwrap_or_default();
    let mut busy = Vec::new();
    for config in configs {
        let status = pm.get_server_status(&config.id).await;
        if let Some(server) = quit_blocker(config.id, config.name, status) {
            busy.push(server);
        }
    }
    busy
}

fn quit_blocker(
    server_id: String,
    name: String,
    status: ingot_server::ServerStatus,
) -> Option<BusyServer> {
    if status == ingot_server::ServerStatus::Stopped {
        return None;
    }
    Some(BusyServer {
        server_id,
        name,
        sleeping: status == ingot_server::ServerStatus::Sleeping,
    })
}

pub(crate) async fn quit_request<R: Runtime>(app: &tauri::AppHandle<R>) -> QuitRequest {
    QuitRequest {
        servers: busy_servers(app).await,
        games: get_process_manager(app).get_running_instances().await.len() as u32,
    }
}

/// Stops every server and waits for them: each gets 30 seconds to save its worlds
/// before it's ended
pub(crate) async fn stop_all_servers<R: Runtime>(
    app: &tauri::AppHandle<R>,
) -> Result<(), LifecycleError> {
    let app = app.clone();
    tokio::spawn(async move {
        let pm = get_server_process_manager(&app);
        let _admission = pm.pause_starts();
        let supervisor = get_server_supervisor_manager(&app);
        for id in pm.sleeping_ids().await {
            supervisor.release(&id).await;
            pm.set_server_status(&id, ingot_server::ServerStatus::Stopped)
                .await;
            events::server_status(
                &app,
                ingot_server::ServerStatusEvent {
                    server_id: id,
                    status: ingot_server::ServerStatus::Stopped,
                    pid: None,
                },
            );
        }
        let mut jobs = Vec::new();
        for id in pm.process_ids().await {
            supervisor.release(&id).await;
            let manager = pm.clone();
            let server_id = id.clone();
            let work = tokio::spawn(async move {
                match manager
                    .stop_server_and_wait(&server_id, std::time::Duration::from_secs(30))
                    .await
                {
                    // A process may exit normally before this worker claims its shutdown.
                    Err(ingot_server::process::ProcessError::NotRunning(_)) => Ok(()),
                    result => result,
                }
            });
            jobs.push(ShutdownJob {
                server_id: id,
                work,
            });
        }
        collect_shutdowns(jobs).await?;
        shutdown_remote_bounded(&app).await;
        Ok(())
    })
    .await
    .map_err(LifecycleError::ShutdownWorker)?
}

struct ShutdownJob {
    server_id: String,
    work: tokio::task::JoinHandle<Result<(), ingot_server::process::ProcessError>>,
}

#[derive(Debug, thiserror::Error)]
#[error("Server {server_id} could not be stopped: {source}")]
pub(crate) struct ServerShutdownFailure {
    server_id: String,
    #[source]
    source: ingot_server::process::ProcessError,
}

#[derive(Debug)]
pub(crate) struct ShutdownFailures(Vec<ServerShutdownFailure>);

impl std::fmt::Display for ShutdownFailures {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        for (index, failure) in self.0.iter().enumerate() {
            if index > 0 {
                write!(formatter, "; ")?;
            }
            write!(formatter, "{failure}")?;
        }
        Ok(())
    }
}

impl std::error::Error for ShutdownFailures {
    fn source(&self) -> Option<&(dyn std::error::Error + 'static)> {
        self.0
            .first()
            .map(|failure| failure as &dyn std::error::Error)
    }
}

async fn collect_shutdowns(jobs: Vec<ShutdownJob>) -> Result<(), LifecycleError> {
    let mut failures = Vec::new();
    for job in jobs {
        let result = match job.work.await {
            Ok(result) => result,
            Err(source) => Err(ingot_server::process::ProcessError::ShutdownWorker(source)),
        };
        if let Err(source) = result {
            failures.push(ServerShutdownFailure {
                server_id: job.server_id,
                source,
            });
        }
    }
    if failures.is_empty() {
        return Ok(());
    }
    Err(LifecycleError::Servers(ShutdownFailures(failures)))
}

pub(crate) fn set_direct_launch_session<R: Runtime>(app: &tauri::AppHandle<R>, active: bool) {
    state(app).lifecycle.set_direct_launch_session(active);
}

pub(crate) fn clear_direct_launch_session<R: Runtime>(app: &tauri::AppHandle<R>) {
    state(app).lifecycle.set_direct_launch_session(false);
}

pub(crate) fn is_direct_launch_session<R: Runtime>(app: &tauri::AppHandle<R>) -> bool {
    state(app).lifecycle.is_direct_launch_session()
}

const REMOTE_SHUTDOWN_TIMEOUT_BUFFER: std::time::Duration = std::time::Duration::from_secs(2);

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum CloseOrQuitAction {
    HideToTray,
    PromptQuit,
    QuitNow,
}

pub(crate) fn is_remote_hosting_active(snapshot: &ingot_remote::RemoteRuntimeSnapshot) -> bool {
    matches!(
        snapshot.host_state,
        ingot_remote::HostState::Listening | ingot_remote::HostState::Starting
    )
}

pub(crate) fn decide_window_close_action(
    has_busy_servers: bool,
    remote_snapshot: Option<&ingot_remote::RemoteRuntimeSnapshot>,
    desktop_tray_available: bool,
) -> CloseOrQuitAction {
    if has_busy_servers {
        return CloseOrQuitAction::PromptQuit;
    }
    if desktop_tray_available && remote_snapshot.is_some_and(is_remote_hosting_active) {
        return CloseOrQuitAction::HideToTray;
    }
    CloseOrQuitAction::QuitNow
}

#[cfg(any(desktop, test))]
pub(crate) fn decide_explicit_quit_action(has_busy_servers: bool) -> CloseOrQuitAction {
    if has_busy_servers {
        return CloseOrQuitAction::PromptQuit;
    }
    CloseOrQuitAction::QuitNow
}

pub(crate) fn remote_shutdown_timeout(
    policy: &ingot_remote::ConnectivityPolicy,
) -> std::time::Duration {
    policy
        .shutdown_timeout
        .saturating_add(REMOTE_SHUTDOWN_TIMEOUT_BUFFER)
}

async fn shutdown_remote_with_timeout<F, E>(shutdown: F, timeout: std::time::Duration)
where
    F: std::future::Future<Output = Result<(), E>>,
    E: std::fmt::Display,
{
    match tokio::time::timeout(timeout, shutdown).await {
        Ok(Ok(())) => {}
        Ok(Err(error)) => {
            eprintln!("[Lifecycle] Remote shutdown reported an error: {error}");
        }
        Err(_) => {
            eprintln!(
                "[Lifecycle] Remote shutdown timed out after {}ms; continuing exit",
                timeout.as_millis()
            );
        }
    }
}

pub(crate) async fn shutdown_remote_bounded<R: Runtime>(app: &tauri::AppHandle<R>) {
    let remote = &state(app).remote;
    let timeout = remote_shutdown_timeout(remote.policy());
    shutdown_remote_with_timeout(remote.shutdown(), timeout).await;
}

#[cfg(any(desktop, test))]
pub(crate) fn mark_quitting<R: Runtime>(app: &tauri::AppHandle<R>) {
    state(app).lifecycle.mark_quitting();
}

async fn finish_quit_with_exit<R: Runtime, F>(app: &tauri::AppHandle<R>, on_exit: F)
where
    F: FnOnce(&tauri::AppHandle<R>),
{
    #[cfg(desktop)]
    super::cli_waiter::cleanup_endpoint_file(app);
    shutdown_remote_bounded(app).await;
    on_exit(app);
}

pub(crate) async fn quit_now_with_exit_async<R: Runtime, F>(app: &tauri::AppHandle<R>, on_exit: F)
where
    F: FnOnce(&tauri::AppHandle<R>),
{
    if !state(app).lifecycle.begin_quitting() {
        return;
    }
    finish_quit_with_exit(app, on_exit).await;
}

/// Quits for real, past the checks
pub(crate) fn quit_now<R: Runtime>(app: &tauri::AppHandle<R>) {
    if !state(app).lifecycle.begin_quitting() {
        return;
    }
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        finish_quit_with_exit(&app, |handle| {
            handle.exit(0);
        })
        .await;
    });
}

pub(crate) fn is_quitting<R: Runtime>(app: &tauri::AppHandle<R>) -> bool {
    state(app).lifecycle.is_quitting()
}

async fn handle_quit_prompt<R: Runtime, F>(
    app: &tauri::AppHandle<R>,
    request: QuitRequest,
    on_exit: F,
) where
    F: FnOnce(&tauri::AppHandle<R>),
{
    #[cfg(desktop)]
    crate::tray::restore_main_window(app);
    if let Err(e) = events::quit_requested(app, request) {
        eprintln!("[IPC] Failed to emit on_quit_requested: {e}");
        // Nobody to ask: never leave a server behind without its console
        match stop_all_servers(app).await {
            Ok(()) => quit_now_with_exit_async(app, on_exit).await,
            Err(error) => {
                eprintln!("Application remains open because server shutdown failed: {error}");
                #[cfg(desktop)]
                crate::tray::restore_main_window(app);
            }
        }
    }
}

async fn kill_direct_launch_games<R: Runtime>(app: &tauri::AppHandle<R>) {
    if !is_direct_launch_session(app) {
        return;
    }
    let pm = get_process_manager(app);
    for running in pm.get_running_instances().await {
        #[cfg(target_os = "android")]
        match crate::app::games::request_horizon_android_stop(
            app,
            &running.instance_id,
            Some(running.pid),
        ) {
            Ok(true) => continue,
            Ok(false) => {}
            Err(error) => {
                eprintln!("[Lifecycle] Could not request a graceful Horizon Android stop: {error}");
                continue;
            }
        }
        let _ = pm.kill_instance(&running.instance_id).await;
    }
}

pub(crate) async fn execute_window_close_with_effects_async<R: Runtime, H, E>(
    app: &tauri::AppHandle<R>,
    on_hide: H,
    on_exit: E,
) -> CloseOrQuitAction
where
    H: FnOnce(&tauri::AppHandle<R>),
    E: FnOnce(&tauri::AppHandle<R>),
{
    let request = quit_request(app).await;
    let remote_snapshot = state(app).remote.snapshot().ok();
    let action = decide_window_close_action(
        !request.servers.is_empty(),
        remote_snapshot.as_ref(),
        cfg!(desktop),
    );
    match action {
        CloseOrQuitAction::PromptQuit => {
            handle_quit_prompt(app, request, on_exit).await;
        }
        CloseOrQuitAction::HideToTray => {
            on_hide(app);
        }
        CloseOrQuitAction::QuitNow => {
            kill_direct_launch_games(app).await;
            quit_now_with_exit_async(app, on_exit).await;
        }
    }
    action
}

#[cfg(any(desktop, test))]
pub(crate) async fn execute_quit_request_with_exit_async<R: Runtime, F>(
    app: &tauri::AppHandle<R>,
    on_exit: F,
) -> CloseOrQuitAction
where
    F: FnOnce(&tauri::AppHandle<R>),
{
    let request = quit_request(app).await;
    let action = decide_explicit_quit_action(!request.servers.is_empty());
    match action {
        CloseOrQuitAction::PromptQuit => {
            handle_quit_prompt(app, request, on_exit).await;
        }
        CloseOrQuitAction::QuitNow => {
            kill_direct_launch_games(app).await;
            quit_now_with_exit_async(app, on_exit).await;
        }
        CloseOrQuitAction::HideToTray => {
            unreachable!("explicit quit never hides to tray");
        }
    }
    action
}

/// Closing the main window: hides to tray while remote hosting is active and no local
/// servers block close; otherwise follows the same quit check as `request_quit`.
pub(crate) fn request_window_close<R: Runtime>(app: &tauri::AppHandle<R>) {
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        let _ = execute_window_close_with_effects_async(
            &app,
            |_handle| {
                #[cfg(desktop)]
                crate::tray::hide_main_window(_handle);
            },
            |handle| {
                handle.exit(0);
            },
        )
        .await;
    });
}

/// Quit in the tray or any explicit exit: quits right away unless a server runs, then
/// shows the window and asks what to do
#[cfg(any(desktop, test))]
pub(crate) fn request_quit<R: Runtime>(app: &tauri::AppHandle<R>) {
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        let _ = execute_quit_request_with_exit_async(&app, |handle| {
            handle.exit(0);
        })
        .await;
    });
}

/// Servers from the saved list that are still running but aren't Ingot's children now
pub(crate) async fn leftover_servers<R: Runtime>(app: &tauri::AppHandle<R>) -> Vec<LeftoverServer> {
    let Ok(data_dir) = app.path().app_data_dir() else {
        return Vec::new();
    };
    let app_state = state(app);
    leftover_servers_with_state(&data_dir, &app_state.server_configs, &app_state.servers).await
}

/// Runtime-agnostic leftover-server inspection backed by explicit `data_dir`, repository, and process manager.
pub(crate) async fn leftover_servers_with_state(
    data_dir: &Path,
    server_configs: &ingot_core::metadata::MetadataRepository<ingot_server::ServerConfig>,
    pm: &ingot_server::ServerProcessManager,
) -> Vec<LeftoverServer> {
    let configs = server_configs.load().unwrap_or_default();
    let mut leftovers = Vec::new();
    for entry in crate::running::load_in_data_dir(data_dir, crate::running::Kind::Server) {
        if pm.owns(&entry.id, entry.pid).await {
            continue;
        }
        if !crate::running::is_alive(&entry) {
            crate::running::remove_in_data_dir(
                data_dir,
                crate::running::Kind::Server,
                &entry.id,
                entry.pid,
            );
            continue;
        }
        let name = configs
            .iter()
            .find(|c| c.id == entry.id)
            .map(|c| c.name.clone())
            .unwrap_or_else(|| "A server".to_string());
        leftovers.push(LeftoverServer {
            server_id: entry.id,
            name,
            pid: entry.pid,
            started_at: entry.started_at,
        });
    }
    leftovers
}

#[derive(Debug, thiserror::Error)]
pub(crate) enum LifecycleError {
    #[error("That server isn't running any more")]
    LeftoverServerMissing,
    #[error("Failed to terminate leftover server: {0}")]
    Termination(#[source] process_tree::TerminationError),
    #[error("Leftover server shutdown worker failed: {0}")]
    ShutdownWorker(#[source] tokio::task::JoinError),
    #[error("Some servers remain unconfirmed: {0}")]
    Servers(#[source] ShutdownFailures),
}

pub(crate) async fn stop_leftover_server<R: Runtime>(
    app: &tauri::AppHandle<R>,
    server_id: String,
) -> Result<(), LifecycleError> {
    let entry = crate::running::load(app, crate::running::Kind::Server)
        .into_iter()
        .find(|entry| entry.id == server_id)
        .ok_or(LifecycleError::LeftoverServerMissing)?;
    if get_server_process_manager(app)
        .owns(&entry.id, entry.pid)
        .await
    {
        return Err(LifecycleError::LeftoverServerMissing);
    }
    let app = app.clone();
    stop_leftover_owned(entry, process_tree::terminate, move |original| {
        crate::running::remove_original(&app, crate::running::Kind::Server, &original)
    })
    .await
}

async fn stop_leftover_owned<F, Fut, A>(
    original: crate::running::Entry,
    terminate: F,
    acknowledge: A,
) -> Result<(), LifecycleError>
where
    F: FnOnce(process_tree::ProcessIdentity) -> Fut + Send + 'static,
    Fut: std::future::Future<Output = Result<(), process_tree::TerminationError>> + Send + 'static,
    A: FnOnce(crate::running::Entry) + Send + 'static,
{
    // The worker owns both termination and acknowledgement after a caller disconnects.
    tokio::spawn(async move {
        let identity = process_tree::ProcessIdentity::new(original.pid, original.proc_start);
        if let Err(error) = terminate(identity).await {
            eprintln!(
                "Leftover server {} termination failed: {error}",
                original.id
            );
            return Err(LifecycleError::Termination(error));
        }
        acknowledge(original);
        Ok(())
    })
    .await
    .map_err(LifecycleError::ShutdownWorker)?
}

#[cfg(test)]
mod tests;
