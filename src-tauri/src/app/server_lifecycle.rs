use crate::app::events;
use crate::app::remote::map_server_status;
use crate::app::server_config::{
    delete_server, get_server_dir, get_server_dir_in_data_dir, update_server,
};
use ingot_artifacts::java::{ensure_java_runtime_in_dir, get_required_java_version};
use ingot_core::metadata::MetadataRepository;
use ingot_remote::{HostStreamHub, ServerId};
use ingot_server::config::{ports_of, ConfigError, ServerConfig, ServerCoreType};
use ingot_server::downloader::ensure_server_jar;
use ingot_server::process::command::{build_aikar_gc_flags, build_java_version_flags};
use ingot_server::process::console::{find_java_console_bin, sandbox_progress};
use ingot_server::process::{
    claim_server_launch, ProcessError, ServerCommandBuilder, ServerLaunchContext,
    ServerLifecycleHooks,
};
use ingot_server::{
    ServerCrashEvent, ServerLogEvent, ServerProcessManager, ServerStatus, ServerStatusEvent,
    ServerSupervisorManager,
};
use ingot_version_change::{detect_incomplete_transaction, TransactionPhase, VersionChangeError};
use std::path::{Path, PathBuf};
use std::sync::{Arc, RwLock};
use tauri::{AppHandle, Manager, Runtime};
use thiserror::Error;

/// Tauri-independent event sink used by [`ServerLifecycleService`] to forward
/// server lifecycle notifications to the desktop/mobile frontend when available.
pub(crate) trait ServerLifecycleEventSink: Send + Sync {
    fn on_server_log(&self, event: ServerLogEvent);
    fn on_server_status(&self, event: ServerStatusEvent);
    fn on_leftover_servers(&self, servers: Vec<crate::running::LeftoverServer>);
    fn on_version_change_crash(&self, crash: ingot_artifacts::crash::CrashReport);
    fn on_server_crash(&self, crash: ServerCrashEvent);
}

struct TauriServerLifecycleEventSink<R: Runtime> {
    app: AppHandle<R>,
}

impl<R: Runtime> ServerLifecycleEventSink for TauriServerLifecycleEventSink<R> {
    fn on_server_log(&self, event: ServerLogEvent) {
        events::emit_server_log_only(&self.app, event);
    }

    fn on_server_status(&self, event: ServerStatusEvent) {
        events::emit_server_status_only(&self.app, event);
    }

    fn on_leftover_servers(&self, servers: Vec<crate::running::LeftoverServer>) {
        events::leftover_servers(&self.app, servers);
    }

    fn on_version_change_crash(&self, crash: ingot_artifacts::crash::CrashReport) {
        events::version_change_crash(&self.app, crash);
    }

    fn on_server_crash(&self, crash: ServerCrashEvent) {
        events::server_crash(&self.app, crash);
    }
}

#[derive(Clone)]
struct ServerLifecycleBus {
    stream_hub: Arc<RwLock<Arc<HostStreamHub>>>,
    event_sink: Arc<RwLock<Option<Arc<dyn ServerLifecycleEventSink>>>>,
}

impl ServerLifecycleBus {
    fn new(stream_hub: Arc<HostStreamHub>) -> Self {
        Self {
            stream_hub: Arc::new(RwLock::new(stream_hub)),
            event_sink: Arc::new(RwLock::new(None)),
        }
    }

    fn attach_tauri_sink<R: Runtime>(&self, app: &AppHandle<R>) {
        let Ok(mut guard) = self.event_sink.write() else {
            return;
        };
        if guard.is_none() {
            *guard = Some(Arc::new(TauriServerLifecycleEventSink { app: app.clone() }));
        }
    }

    #[cfg(test)]
    fn set_stream_hub(&self, hub: Arc<HostStreamHub>) {
        if let Ok(mut guard) = self.stream_hub.write() {
            *guard = hub;
        }
    }

    fn current_sink(&self) -> Option<Arc<dyn ServerLifecycleEventSink>> {
        self.event_sink.read().ok().and_then(|guard| guard.clone())
    }

    fn emit_server_log(&self, event: ServerLogEvent) {
        if let Ok(server_id) = ServerId::new(&event.server_id) {
            if let Ok(hub) = self.stream_hub.read() {
                hub.publish_server_log(&server_id, &event.level, &event.line);
            }
        }
        if let Some(sink) = self.current_sink() {
            sink.on_server_log(event);
        }
    }

    fn emit_server_status(&self, event: ServerStatusEvent) {
        if let Ok(server_id) = ServerId::new(&event.server_id) {
            if let Ok(hub) = self.stream_hub.read() {
                hub.publish_server_status(&server_id, map_server_status(event.status.clone()));
            }
        }
        if let Some(sink) = self.current_sink() {
            sink.on_server_status(event);
        }
    }

    fn emit_leftover_servers(&self, servers: Vec<crate::running::LeftoverServer>) {
        if let Some(sink) = self.current_sink() {
            sink.on_leftover_servers(servers);
        }
    }

    fn emit_version_change_crash(&self, crash: ingot_artifacts::crash::CrashReport) {
        if let Some(sink) = self.current_sink() {
            sink.on_version_change_crash(crash);
        }
    }

    fn emit_server_crash(&self, crash: ServerCrashEvent) {
        if let Some(sink) = self.current_sink() {
            sink.on_server_crash(crash);
        }
    }
}

struct AppServerLifecycleHooks {
    data_dir: PathBuf,
    bus: ServerLifecycleBus,
}

impl ServerLifecycleHooks for AppServerLifecycleHooks {
    fn on_process_started(&self, server_id: &str, pid: u32, started_at: u64) {
        crate::running::add_in_data_dir(
            &self.data_dir,
            crate::running::Kind::Server,
            server_id,
            pid,
            started_at,
        );
    }

    fn on_process_exited(&self, server_id: &str, pid: u32) {
        crate::running::remove_in_data_dir(
            &self.data_dir,
            crate::running::Kind::Server,
            server_id,
            pid,
        );
    }

    fn on_crash(&self, crash: ingot_artifacts::crash::CrashReport) {
        self.bus.emit_version_change_crash(crash);
    }

    fn on_server_crash(&self, crash: ServerCrashEvent) {
        self.bus.emit_server_crash(crash);
    }
}

const RESTART_STOP_GRACE: std::time::Duration = std::time::Duration::from_secs(10);

#[cfg(test)]
pub(crate) type TestRestartGapFn = Arc<
    dyn Fn(&str) -> std::pin::Pin<Box<dyn std::future::Future<Output = ()> + Send>> + Send + Sync,
>;

#[cfg(test)]
pub(crate) type TestRestartStopFn = Arc<
    dyn Fn(
            &ServerProcessManager,
            &ServerSupervisorManager,
            &str,
        )
            -> std::pin::Pin<Box<dyn std::future::Future<Output = Result<u32, ProcessError>> + Send>>
        + Send
        + Sync,
>;

/// Shared application-level owner for starting, stopping, and sleeping managed servers.
///
/// Both local IPC (`ipc::servers`) and remote host mutations (`AppHostMutationAdapter`)
/// call this owner so maintenance, version-change journal, leftover, port-conflict, and
/// launch-claim invariants are enforced uniformly.
pub(crate) struct ServerLifecycleService {
    data_dir: PathBuf,
    server_configs: Arc<MetadataRepository<ServerConfig>>,
    servers: ServerProcessManager,
    supervisor: ServerSupervisorManager,
    http: reqwest::Client,
    command_builder: RwLock<Arc<dyn ServerCommandBuilder>>,
    bus: ServerLifecycleBus,
    #[cfg(test)]
    restart_gap_hook: RwLock<Option<TestRestartGapFn>>,
    #[cfg(test)]
    restart_stopper: RwLock<Option<TestRestartStopFn>>,
}

impl ServerLifecycleService {
    pub(crate) fn new(
        data_dir: PathBuf,
        server_configs: Arc<MetadataRepository<ServerConfig>>,
        servers: ServerProcessManager,
        supervisor: ServerSupervisorManager,
        http: reqwest::Client,
        sandbox_setup: ingot_sandbox::SandboxSetup,
        stream_hub: Arc<HostStreamHub>,
    ) -> Self {
        Self {
            data_dir,
            server_configs,
            servers,
            supervisor,
            http,
            command_builder: RwLock::new(Arc::new(DefaultServerCommandBuilder::new(sandbox_setup))),
            bus: ServerLifecycleBus::new(stream_hub),
            #[cfg(test)]
            restart_gap_hook: RwLock::new(None),
            #[cfg(test)]
            restart_stopper: RwLock::new(None),
        }
    }

    pub(crate) fn attach_tauri_event_sink<R: Runtime>(&self, app: &AppHandle<R>) {
        self.bus.attach_tauri_sink(app);
    }

    #[cfg(test)]
    pub(crate) fn set_stream_hub_for_test(&self, hub: Arc<HostStreamHub>) {
        self.bus.set_stream_hub(hub);
    }

    #[cfg(test)]
    pub(crate) fn set_command_builder_for_test(&self, builder: Arc<dyn ServerCommandBuilder>) {
        if let Ok(mut guard) = self.command_builder.write() {
            *guard = builder;
        }
    }

    #[cfg(test)]
    pub(crate) fn set_restart_gap_hook_for_test(&self, hook: Option<TestRestartGapFn>) {
        if let Ok(mut guard) = self.restart_gap_hook.write() {
            *guard = hook;
        }
    }

    #[cfg(test)]
    pub(crate) fn set_restart_stopper_for_test(&self, stopper: Option<TestRestartStopFn>) {
        if let Ok(mut guard) = self.restart_stopper.write() {
            *guard = stopper;
        }
    }

    fn current_command_builder(&self) -> Arc<dyn ServerCommandBuilder> {
        self.command_builder
            .read()
            .map(|guard| Arc::clone(&*guard))
            .unwrap_or_else(|poisoned| Arc::clone(&*poisoned.into_inner()))
    }

    async fn validate_pre_launch(
        &self,
        servers: &[ServerConfig],
        config: &ServerConfig,
        dir: &Path,
    ) -> Result<(), ServerLaunchError> {
        check_version_change_clear(dir)?;

        let leftovers = crate::app::lifecycle::leftover_servers_with_state(
            &self.data_dir,
            &self.server_configs,
            &self.servers,
        )
        .await;
        if leftovers
            .iter()
            .any(|leftover| leftover.server_id == config.id)
        {
            self.bus.emit_leftover_servers(leftovers);
            return Err(ServerLaunchError::LeftoverRunning {
                server_name: config.name.clone(),
            });
        }

        ensure_no_port_conflict(&self.servers, servers, config).await?;

        if matches!(
            self.servers.get_server_status(&config.id).await,
            ServerStatus::Stopped | ServerStatus::Sleeping
        ) {
            self.supervisor.release(&config.id).await;
        }

        wait_for_port_free(config.port).await
    }

    /// Validates pre-launch state, claims ownership, starts supervision, and ensures TPS sampling.
    pub(crate) async fn start_server(&self, server_id: &str) -> Result<u32, ServerLaunchError> {
        let servers = self.server_configs.load().map_err(ConfigError::from)?;
        let config = servers
            .iter()
            .find(|server| server.id == server_id)
            .cloned()
            .ok_or_else(|| ServerLaunchError::NotFound(server_id.to_string()))?;

        let server_dir =
            get_server_dir_in_data_dir(&self.data_dir, &self.server_configs, server_id)?;
        self.validate_pre_launch(&servers, &config, &server_dir)
            .await?;

        let pm = self.servers.clone();
        let claimed = claim_server_launch(&self.server_configs, &pm, server_id).await?;

        let bus_log = self.bus.clone();
        let on_log = move |event: ServerLogEvent| {
            bus_log.emit_server_log(event);
        };

        let bus_status = self.bus.clone();
        let on_status = move |event: ServerStatusEvent| {
            bus_status.emit_server_status(event);
        };

        let has_tps = core_has_tps(&config);
        let pid = self
            .supervisor
            .supervise_and_start(
                ServerLaunchContext {
                    repository: self.server_configs.clone(),
                    server_dir,
                    data_dir: self.data_dir.clone(),
                    processes: pm.clone(),
                    client: self.http.clone(),
                    hooks: Arc::new(AppServerLifecycleHooks {
                        data_dir: self.data_dir.clone(),
                        bus: self.bus.clone(),
                    }),
                    command_builder: self.current_command_builder(),
                    on_log: Arc::new(on_log),
                    on_status: Arc::new(on_status),
                    publication: Default::default(),
                },
                claimed,
            )
            .await?;

        ingot_server::stats::ensure_sampler(pm, server_id, has_tps);
        Ok(pid)
    }

    /// Transitions a running supervised server into sleep mode and emits status updates.
    pub(crate) async fn put_server_to_sleep(&self, server_id: &str) -> Result<(), ProcessError> {
        let bus_status = self.bus.clone();
        let on_status = move |event: ServerStatusEvent| {
            bus_status.emit_server_status(event);
        };
        self.supervisor
            .put_to_sleep(&self.servers, server_id, on_status)
            .await
    }

    /// Stops a supervised server and publishes immediate stopping/stopped status transitions.
    pub(crate) async fn stop_server(&self, server_id: &str) -> Result<(), ProcessError> {
        self.supervisor
            .stop_supervised(&self.servers, server_id)
            .await?;
        let observed = self
            .supervisor
            .observed_server_status(&self.servers, server_id)
            .await
            .unwrap_or(ServerStatus::Stopped);
        if matches!(observed, ServerStatus::Stopping | ServerStatus::Stopped) {
            self.bus.emit_server_status(ServerStatusEvent {
                server_id: server_id.to_owned(),
                status: observed,
                pid: None,
            });
        }
        Ok(())
    }

    /// Delivers a validated single-line command to a currently running server's stdin.
    pub(crate) async fn send_server_command(
        &self,
        server_id: &str,
        command: &str,
    ) -> Result<(), ProcessError> {
        let status = self
            .supervisor
            .observed_server_status(&self.servers, server_id)
            .await?;
        match status {
            ServerStatus::Running => self.servers.send_command_typed(server_id, command).await,
            ServerStatus::Starting => Err(ProcessError::StillStarting),
            ServerStatus::Stopped | ServerStatus::Stopping | ServerStatus::Sleeping => {
                Err(ProcessError::ServerStopped)
            }
        }
    }

    /// Executes a guarded restart for a currently `Running` server:
    /// 1. Require `Running` and capture/stop that exact process within a bounded timeout.
    /// 2. Verify no replacement process or launch took ownership during stop/exit.
    /// 3. Run `pre_start_check` (fresh authorization and operation identity) before launch.
    /// 4. Start under `start_server`, mapping post-stop failures to `StoppedButNotRestarted`.
    pub(crate) async fn restart_server<FCheck, Fut>(
        &self,
        server_id: &str,
        pre_start_check: FCheck,
    ) -> Result<u32, ServerRestartError>
    where
        FCheck: FnOnce() -> Fut,
        Fut: std::future::Future<Output = Result<(), ServerRestartPartialReason>>,
    {
        let servers = self.server_configs.load().map_err(ConfigError::from)?;
        if !servers.iter().any(|server| server.id == server_id) {
            return Err(ServerRestartError::NotFound(server_id.to_owned()));
        }

        self.stop_running_for_restart(server_id).await?;

        #[cfg(test)]
        {
            let hook = self
                .restart_gap_hook
                .read()
                .ok()
                .and_then(|guard| guard.clone());
            if let Some(hook) = hook {
                hook(server_id).await;
            }
        }

        self.verify_no_replacement_owner(server_id).await?;

        if let Err(reason) = pre_start_check().await {
            return Err(ServerRestartError::StoppedButNotRestarted(reason));
        }

        match self.start_server(server_id).await {
            Ok(pid) => Ok(pid),
            Err(err) => {
                if matches!(
                    err,
                    ServerLaunchError::Process(
                        ProcessError::AlreadyRunning | ProcessError::AlreadyStarting
                    )
                ) && self.has_active_replacement_owner(server_id).await
                {
                    let status = self
                        .supervisor
                        .observed_server_status(&self.servers, server_id)
                        .await
                        .unwrap_or(ServerStatus::Starting);
                    return Err(ServerRestartError::ReplacementOwned { status });
                }
                Err(ServerRestartError::StoppedButNotRestarted(
                    ServerRestartPartialReason::Launch(err),
                ))
            }
        }
    }

    async fn stop_running_for_restart(&self, server_id: &str) -> Result<u32, ServerRestartError> {
        #[cfg(test)]
        {
            let stopper = self
                .restart_stopper
                .read()
                .ok()
                .and_then(|guard| guard.clone());
            if let Some(stopper) = stopper {
                let pid = stopper(&self.servers, &self.supervisor, server_id).await?;
                return Ok(pid);
            }
        }
        let bus_status = self.bus.clone();
        let on_status = move |event: ServerStatusEvent| {
            bus_status.emit_server_status(event);
        };
        let pid = self
            .supervisor
            .stop_running_and_wait(&self.servers, server_id, RESTART_STOP_GRACE, on_status)
            .await?;
        Ok(pid)
    }

    async fn verify_no_replacement_owner(&self, server_id: &str) -> Result<(), ServerRestartError> {
        if self.servers.is_starting(server_id) {
            return Err(ServerRestartError::ReplacementOwned {
                status: ServerStatus::Starting,
            });
        }
        let status = self
            .supervisor
            .observed_server_status(&self.servers, server_id)
            .await?;
        if status != ServerStatus::Stopped {
            return Err(ServerRestartError::ReplacementOwned { status });
        }
        Ok(())
    }

    async fn has_active_replacement_owner(&self, server_id: &str) -> bool {
        self.servers
            .running_process_observation(server_id)
            .await
            .ok()
            .flatten()
            .is_some()
    }
}

/// Default implementation building the native command (Pumpkin, Bedrock, or Java).
pub struct DefaultServerCommandBuilder {
    sandbox: ingot_sandbox::SandboxSetup,
}

impl DefaultServerCommandBuilder {
    pub fn new(sandbox: ingot_sandbox::SandboxSetup) -> Self {
        Self { sandbox }
    }
}

impl ServerCommandBuilder for DefaultServerCommandBuilder {
    fn build_command(
        &self,
        data_dir: &Path,
        client: &reqwest::Client,
        config: &ServerConfig,
        server_dir: &Path,
        step: Arc<dyn Fn(&str) + Send + Sync>,
    ) -> std::pin::Pin<
        Box<dyn std::future::Future<Output = Result<tokio::process::Command, ProcessError>> + Send>,
    > {
        let sandbox = self.sandbox.clone();
        let data_dir = data_dir.to_path_buf();
        let client = client.clone();
        let config = config.clone();
        let server_dir = server_dir.to_path_buf();
        Box::pin(async move {
            step("Checking server files...");
            ensure_server_jar(
                &client,
                &server_dir,
                &config.core,
                &config.game_version,
                config.build_number.as_deref(),
            )
            .await?;
            build_server_command(
                &sandbox,
                &data_dir,
                &client,
                &config,
                &server_dir,
                move |msg| step(msg),
            )
            .await
        })
    }
}

/// Builds execution command for the server process (Pumpkin, Bedrock, or Java)
async fn build_server_command<FStep>(
    sandbox_setup: &ingot_sandbox::SandboxSetup,
    data_dir: &Path,
    client: &reqwest::Client,
    config: &ServerConfig,
    server_dir: &Path,
    step: FStep,
) -> Result<tokio::process::Command, ProcessError>
where
    FStep: Fn(&str) + Clone + Send + Sync + 'static,
{
    let game_ver = &config.game_version;

    if config.core == ServerCoreType::Pumpkin {
        step("Preparing Pumpkin server...");
        step("Downloading Pumpkin (first start only)...");
        let bin = ingot_server::pumpkin::ensure_pumpkin_binary(client, server_dir).await?;
        let sandbox = if ingot_sandbox::is_android_sandbox() {
            step("Preparing Linux sandbox...");
            Some(
                sandbox_setup
                    .ensure_base_rootfs(data_dir, client, sandbox_progress(&step))
                    .await?,
            )
        } else {
            None
        };
        let public_port = if config.sleep_enabled.unwrap_or(true) {
            if config.port >= 11024 {
                config.port - 10000
            } else {
                config.port + 10000
            }
        } else {
            config.port
        };
        ingot_server::pumpkin::build_pumpkin_command(
            &bin,
            server_dir,
            config.port,
            public_port,
            sandbox
                .as_ref()
                .map(|(dir, rootfs)| (dir.as_path(), rootfs.as_path())),
        )
        .map_err(ProcessError::Pumpkin)
    } else if config.core == ServerCoreType::Bedrock {
        step("Preparing Bedrock Dedicated Server...");
        step("Downloading Bedrock files (first start only)...");
        let bin = ingot_server::bedrock::ensure_bedrock_server_binary(client, server_dir, game_ver)
            .await?;
        ingot_server::bedrock::configure_bedrock_properties(server_dir, config)?;
        let mut b_cmd = tokio::process::Command::new(bin);
        b_cmd.current_dir(server_dir);
        Ok(b_cmd)
    } else {
        let mut args: Vec<String> =
            build_aikar_gc_flags(config.memory_min_mb, config.memory_max_mb);

        let required_java = get_required_java_version(game_ver, None);
        args.extend(build_java_version_flags(required_java));

        if let Some(ref custom_args) = config.jvm_args {
            args.extend(custom_args.clone());
        }

        // Paper/Spigot: plain console without JLine prompts or ANSI colors
        args.push("-Dterminal.jline=false".into());
        args.push("-Dterminal.ansi=false".into());

        let (sandbox, java_bin) = if ingot_sandbox::is_android_sandbox() {
            step("Preparing Linux sandbox...");
            let (sandbox_dir, rootfs, guest_java) = sandbox_setup
                .ensure_java(data_dir, client, required_java, sandbox_progress(&step))
                .await?;
            (Some((sandbox_dir, rootfs)), PathBuf::from(guest_java))
        } else if let Some(ref path) = config.java_path {
            let p = PathBuf::from(path);
            (None, find_java_console_bin(&p).unwrap_or(p))
        } else {
            let resolved = ensure_java_runtime_in_dir(
                data_dir.to_path_buf(),
                client,
                required_java,
                None,
                None,
            )
            .await
            .map_err(ProcessError::Java)?;
            let bin = find_java_console_bin(&resolved).ok_or_else(|| {
                ProcessError::MissingJavaConsoleBinary {
                    runtime_dir: resolved.clone(),
                }
            })?;
            (None, bin)
        };

        let java = |java_args: &[String]| {
            ingot_sandbox::build_server_command(
                sandbox
                    .as_ref()
                    .map(|(dir, rootfs)| (dir.as_path(), rootfs.as_path())),
                server_dir,
                &java_bin,
                java_args,
            )
        };

        if ingot_server::installer::uses_installer(&config.core) {
            if ingot_server::installer::launch_args(server_dir, &config.core)?.is_none() {
                step(&format!(
                    "Installing {} (first start only, this can take a few minutes)...",
                    config.core
                ));
            }
            let launch = ingot_server::installer::ensure_installed(
                client,
                server_dir,
                &config.core,
                game_ver,
                config.build_number.as_deref(),
                &java,
            )
            .await?;
            args.extend(launch);
        } else {
            args.push("-jar".into());
            args.push("server.jar".into());
        }
        args.push("nogui".into());
        java(&args).map_err(ProcessError::from)
    }
}

/// Errors returned while validating prerequisites, claiming ownership, or launching a server.
#[derive(Debug, Error)]
pub(crate) enum ServerLaunchError {
    #[error("Server not found: {0}")]
    NotFound(String),

    #[error(transparent)]
    Config(#[from] ConfigError),

    #[error(transparent)]
    Process(#[from] ProcessError),

    #[error("Cannot start server: version change transaction is in incomplete state ({0:?}). Please recover or revert it first.")]
    IncompleteTransaction(TransactionPhase),

    #[error("Cannot start server: {0}. Please recover or inspect the server backup first.")]
    TransactionInspection(#[source] Box<VersionChangeError>),

    #[error("\"{server_name}\" is still running from before Ingot closed. Stop it first, then start it again.")]
    LeftoverRunning { server_name: String },

    #[error("Port {port} is used by \"{server_name}\", which is running. Stop it, or give this server another port in Settings.")]
    PortUsedByServer { port: u16, server_name: String },

    #[error("Port {0} is already in use by another app. Close it, or give this server another port in Settings.")]
    PortInUse(u16),

    #[error("{0}")]
    #[allow(dead_code)]
    AppDataDir(String),
}

/// Reason a guarded restart left the server stopped without starting a replacement process.
#[derive(Debug, Error)]
pub(crate) enum ServerRestartPartialReason {
    #[error("Remote authorization was revoked or downgraded before restart")]
    AuthorizationRejected,

    #[error("Target server is no longer available")]
    TargetUnavailable,

    #[error("Restart action is no longer supported for this server")]
    Unsupported,

    #[error("Failed to verify operation state before restart")]
    InternalCheckFailed,

    #[error(transparent)]
    Launch(#[from] ServerLaunchError),
}

/// Errors returned while orchestrating a guarded server restart.
#[derive(Debug, Error)]
pub(crate) enum ServerRestartError {
    #[error("Server not found: {0}")]
    NotFound(String),

    #[error(transparent)]
    Config(#[from] ConfigError),

    #[error(transparent)]
    Process(#[from] ProcessError),

    #[error(
        "Server restart aborted because a replacement process or launch took ownership ({status:?})"
    )]
    ReplacementOwned { status: ServerStatus },

    #[error("Server stopped, but could not be restarted: {0}")]
    StoppedButNotRestarted(#[from] ServerRestartPartialReason),
}

/// Errors returned while executing a maintenance-guarded server configuration mutation.
#[derive(Debug, Error)]
pub(crate) enum ServerMaintenanceError {
    #[error(transparent)]
    Process(#[from] ProcessError),

    #[error(transparent)]
    Config(#[from] ConfigError),

    #[error(transparent)]
    TaskJoin(#[from] tokio::task::JoinError),
}

/// Returns whether TPS metrics sampling applies to the configured server core.
pub(crate) fn core_has_tps(config: &ServerConfig) -> bool {
    ingot_server::stats::core_supports_tps(&config.core)
}

/// Best-effort installation of the Ingot companion plugin for newly created servers.
pub(crate) async fn install_companion_if_supported<R: Runtime>(
    app: &AppHandle<R>,
    server: &ServerConfig,
) {
    if !ingot_server::companion::supported(&server.core, &server.game_version) {
        return;
    }
    let dir = match get_server_dir(app, &server.id) {
        Ok(dir) => dir,
        Err(error) => {
            eprintln!("[Server] Couldn't resolve server directory for Ingot plugin: {error}");
            return;
        }
    };
    let cache_dir = match app.path().app_data_dir() {
        Ok(data_dir) => data_dir.join("cache"),
        Err(error) => {
            eprintln!("[Server] Couldn't resolve cache directory for Ingot plugin: {error}");
            return;
        }
    };
    let client = crate::app::state(app).http.clone();
    if let Err(error) = ingot_server::companion::install(
        &client,
        &cache_dir,
        &dir,
        &server.core,
        &server.game_version,
    )
    .await
    {
        eprintln!("[Server] Couldn't install the Ingot plugin: {error}");
    }
}

/// Reserves exclusive maintenance ownership before deleting a server off the async runtime.
pub(crate) async fn delete_server_guarded<R: Runtime>(
    app: &AppHandle<R>,
    server_id: String,
    delete_files: bool,
) -> Result<(), ServerMaintenanceError> {
    let app_handle = app.clone();
    let target_id = server_id.clone();
    run_with_maintenance(app, &target_id, move || {
        delete_server(&app_handle, &server_id, delete_files)
    })
    .await?;
    crate::app::state(app)
        .servers
        .forget_console_history(&target_id)
        .await;
    ingot_server::stats::forget_history(&target_id);
    Ok(())
}

/// Reserves exclusive maintenance ownership before updating server configuration off the async runtime.
pub(crate) async fn update_server_guarded<R: Runtime>(
    app: &AppHandle<R>,
    server: ServerConfig,
) -> Result<(), ServerMaintenanceError> {
    let app_handle = app.clone();
    let target_id = server.id.clone();
    run_with_maintenance(app, &target_id, move || update_server(&app_handle, server)).await
}

async fn run_with_maintenance<R, F>(
    app: &AppHandle<R>,
    server_id: &str,
    work: F,
) -> Result<(), ServerMaintenanceError>
where
    R: Runtime,
    F: FnOnce() -> Result<(), ConfigError> + Send + 'static,
{
    let ownership = crate::app::state(app)
        .servers
        .reserve_maintenance(server_id)
        .await?;
    tokio::task::spawn_blocking(move || {
        let _ownership = ownership;
        work()
    })
    .await??;
    Ok(())
}

fn check_version_change_clear(dir: &Path) -> Result<(), ServerLaunchError> {
    match detect_incomplete_transaction(dir) {
        Ok(None) => Ok(()),
        Ok(Some(incomplete)) => Err(ServerLaunchError::IncompleteTransaction(incomplete.phase)),
        Err(error) => Err(ServerLaunchError::TransactionInspection(Box::new(error))),
    }
}

async fn ensure_no_port_conflict(
    pm: &ServerProcessManager,
    servers: &[ServerConfig],
    config: &ServerConfig,
) -> Result<(), ServerLaunchError> {
    let target_ports = ports_of(config);
    for other in servers.iter().filter(|server| server.id != config.id) {
        let other_ports = ports_of(other);
        let Some(port) = target_ports
            .iter()
            .copied()
            .find(|port| other_ports.contains(port))
        else {
            continue;
        };
        if pm.get_server_status(&other.id).await != ServerStatus::Stopped {
            return Err(ServerLaunchError::PortUsedByServer {
                port,
                server_name: other.name.clone(),
            });
        }
    }
    Ok(())
}

async fn wait_for_port_free(port: u16) -> Result<(), ServerLaunchError> {
    let port_free = || std::net::TcpListener::bind(("0.0.0.0", port)).is_ok();
    let mut free = port_free();
    for _ in 0..10 {
        if free {
            break;
        }
        tokio::time::sleep(std::time::Duration::from_millis(100)).await;
        free = port_free();
    }
    if !free {
        return Err(ServerLaunchError::PortInUse(port));
    }
    Ok(())
}

/// Validates pre-launch state, claims ownership, starts supervision, and ensures TPS sampling.
pub(crate) async fn start_server<R: Runtime>(
    app: &AppHandle<R>,
    server_id: &str,
) -> Result<u32, ServerLaunchError> {
    let app_state = crate::app::state(app);
    app_state.server_lifecycle.attach_tauri_event_sink(app);
    app_state.server_lifecycle.start_server(server_id).await
}

/// Transitions a running supervised server into sleep mode and emits status updates.
pub(crate) async fn put_server_to_sleep<R: Runtime>(
    app: &AppHandle<R>,
    server_id: &str,
) -> Result<(), ProcessError> {
    let app_state = crate::app::state(app);
    app_state.server_lifecycle.attach_tauri_event_sink(app);
    app_state
        .server_lifecycle
        .put_server_to_sleep(server_id)
        .await
}

/// Stops a supervised server and publishes immediate stopping/stopped status transitions.
pub(crate) async fn stop_server<R: Runtime>(
    app: &AppHandle<R>,
    server_id: &str,
) -> Result<(), ProcessError> {
    let app_state = crate::app::state(app);
    app_state.server_lifecycle.attach_tauri_event_sink(app);
    app_state.server_lifecycle.stop_server(server_id).await
}

#[cfg(test)]
mod tests {
    use super::*;
    use ingot_version_change::models::{backup_dir, Journal, JOURNAL};
    use ingot_version_change::write_journal_typed;

    fn sample_server(core: ServerCoreType) -> ServerConfig {
        ServerConfig {
            id: "srv-1".to_string(),
            name: "Test Server".to_string(),
            core,
            game_version: "1.21.4".to_string(),
            build_number: None,
            port: 25565,
            memory_min_mb: 1024,
            memory_max_mb: 2048,
            icon: None,
            java_path: None,
            jvm_args: None,
            auto_start: None,
            sleep_enabled: None,
            idle_timeout_seconds: None,
            internal_port: None,
            playit_enabled: None,
            playit_secret_key: None,
            created_at: 0,
            last_run_at: None,
        }
    }

    fn sample_journal(phase: TransactionPhase) -> Journal {
        Journal {
            created_at: 0,
            from_game_version: "1.21.3".to_string(),
            from_loader: "paper".to_string(),
            from_loader_version: None,
            to_game_version: "1.21.4".to_string(),
            to_loader: "paper".to_string(),
            phase,
            moved: Vec::new(),
            disabled: Vec::new(),
            added: Vec::new(),
            configs: Vec::new(),
            absent_configs: Vec::new(),
            worlds: Vec::new(),
            backup_bytes: None,
            first_start_checked: false,
        }
    }

    #[test]
    fn core_has_tps_matches_supported_cores() {
        assert!(core_has_tps(&sample_server(ServerCoreType::Paper)));
        assert!(core_has_tps(&sample_server(ServerCoreType::Purpur)));
        assert!(core_has_tps(&sample_server(ServerCoreType::Folia)));
        assert!(!core_has_tps(&sample_server(ServerCoreType::Vanilla)));
        assert!(!core_has_tps(&sample_server(ServerCoreType::Fabric)));
        assert!(!core_has_tps(&sample_server(ServerCoreType::Bedrock)));
    }

    #[test]
    fn check_version_change_clear_blocks_incomplete_and_corrupt_journals() {
        let dir = tempfile::tempdir().unwrap();
        assert!(check_version_change_clear(dir.path()).is_ok());

        std::fs::create_dir_all(backup_dir(dir.path())).unwrap();
        write_journal_typed(dir.path(), &sample_journal(TransactionPhase::Committed)).unwrap();
        assert!(check_version_change_clear(dir.path()).is_ok());

        write_journal_typed(dir.path(), &sample_journal(TransactionPhase::Swapping)).unwrap();
        assert!(matches!(
            check_version_change_clear(dir.path()),
            Err(ServerLaunchError::IncompleteTransaction(
                TransactionPhase::Swapping
            ))
        ));

        std::fs::write(backup_dir(dir.path()).join(JOURNAL), "{invalid json").unwrap();
        assert!(matches!(
            check_version_change_clear(dir.path()),
            Err(ServerLaunchError::TransactionInspection(_))
        ));
    }

    #[test]
    fn launch_error_messages_match_user_facing_text() {
        assert_eq!(
            ServerLaunchError::NotFound("srv-1".into()).to_string(),
            "Server not found: srv-1"
        );
        assert_eq!(
            ServerLaunchError::LeftoverRunning {
                server_name: "Survival".into()
            }
            .to_string(),
            "\"Survival\" is still running from before Ingot closed. Stop it first, then start it again."
        );
        assert_eq!(
            ServerLaunchError::PortUsedByServer {
                port: 25565,
                server_name: "Lobby".into()
            }
            .to_string(),
            "Port 25565 is used by \"Lobby\", which is running. Stop it, or give this server another port in Settings."
        );
        assert_eq!(
            ServerLaunchError::PortInUse(25565).to_string(),
            "Port 25565 is already in use by another app. Close it, or give this server another port in Settings."
        );
    }
}
