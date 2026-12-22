use ingot_accounts::auth::session_provider::NativeSessionProvider;
use ingot_minecraft::launcher::ProcessManager;
use ingot_server::{ServerProcessManager, ServerSupervisorManager};
use ingot_settings::repository::SettingsRepository;
use ingot_tunnel::PlayitManager;
use tauri::Manager;

use super::{lifecycle::LifecycleState, AppPaths};

pub(crate) struct AppState {
    pub(crate) instances: std::sync::Arc<
        ingot_core::metadata::MetadataRepository<ingot_minecraft::instance::InstanceConfig>,
    >,
    pub(crate) server_configs:
        std::sync::Arc<ingot_core::metadata::MetadataRepository<ingot_server::ServerConfig>>,
    pub(crate) settings: SettingsRepository,
    pub(crate) games: ProcessManager,
    pub(crate) servers: ServerProcessManager,
    pub(crate) supervisor: ServerSupervisorManager,
    pub(crate) server_uploads: ingot_server::transfer::uploads::UploadManager,
    pub(crate) playit: PlayitManager,
    pub(crate) http: reqwest::Client,
    pub(crate) news_cache_dir: std::path::PathBuf,
    pub(crate) lifecycle: LifecycleState,
    pub(crate) account_login: ingot_accounts::account::login::LoginAttempts,
    pub(crate) pending_login: ingot_accounts::account::pending_login::PendingLoginGrants,
    pub(crate) accounts: ingot_accounts::account::repository::AccountRepository,
    pub(crate) account_operations: ingot_accounts::account::operations::AccountOperations,
    pub(crate) account_recovery: ingot_accounts::account::recovery::AccountRecovery,
    pub(crate) credentials: Box<dyn ingot_accounts::account::credentials::CredentialStore>,
    pub(crate) session_provider: Box<dyn ingot_accounts::account::provider::SessionProvider>,
    pub(crate) server_lifecycle:
        std::sync::Arc<crate::app::server_lifecycle::ServerLifecycleService>,
    pub(crate) remote: crate::app::remote::AppRemoteManager,
    /// Coordinates Horizon Android shared-asset cleanup (write) against create/duplicate/launch prep (read).
    /// Lock ordering: process-manager ownership guard -> `horizon_assets_lock` -> instances repository lock.
    #[cfg(target_os = "android")]
    pub(crate) horizon_assets_lock: tokio::sync::RwLock<()>,
}

impl AppState {
    pub(crate) fn new(paths: AppPaths) -> Result<Self, reqwest::Error> {
        let http = reqwest::Client::builder()
            .user_agent(ingot_core::USER_AGENT)
            .connect_timeout(std::time::Duration::from_secs(10))
            .build()?;
        let server_configs = std::sync::Arc::new(
            ingot_core::metadata::MetadataRepository::with_deletion_directory(
                paths.servers_file(),
                paths.servers_dir(),
                |server: &ingot_server::ServerConfig| &server.id,
            ),
        );
        let servers = ServerProcessManager::new();
        let supervisor = ServerSupervisorManager::new();
        let sandbox_setup = ingot_sandbox::SandboxSetup::default();
        let stream_hub = std::sync::Arc::new(ingot_remote::HostStreamHub::new());
        let server_lifecycle =
            std::sync::Arc::new(crate::app::server_lifecycle::ServerLifecycleService::new(
                paths.data_dir().to_path_buf(),
                server_configs.clone(),
                servers.clone(),
                supervisor.clone(),
                http.clone(),
                sandbox_setup.clone(),
                stream_hub.clone(),
            ));
        let settings = SettingsRepository::new(paths.settings_file());
        let remote = crate::app::remote::build_remote_manager(
            &paths,
            &settings,
            server_configs.clone(),
            servers.clone(),
            supervisor.clone(),
            server_lifecycle.clone(),
            stream_hub,
        );
        Ok(Self {
            instances: std::sync::Arc::new(
                ingot_core::metadata::MetadataRepository::with_deletion_directory(
                    paths.instances_file(),
                    paths.instances_dir(),
                    |instance| &instance.id,
                ),
            ),
            server_configs,
            settings,
            games: ProcessManager::new(),
            servers,
            supervisor,
            server_uploads: ingot_server::transfer::uploads::UploadManager::default(),
            playit: PlayitManager::new(),
            session_provider: Box::new(NativeSessionProvider::new(
                http.clone(),
                option_env!("INGOT_MSA_CLIENT_ID").map(str::to_owned),
            )),
            http: http.clone(),
            news_cache_dir: paths.news_cache_dir(),
            lifecycle: LifecycleState::default(),
            account_login: ingot_accounts::account::login::LoginAttempts::default(),
            pending_login: ingot_accounts::account::pending_login::PendingLoginGrants::new(
                &paths.accounts_file(),
            ),
            accounts: ingot_accounts::account::repository::AccountRepository::new(
                paths.accounts_file(),
            ),
            account_operations: ingot_accounts::account::operations::AccountOperations::default(),
            account_recovery: ingot_accounts::account::recovery::AccountRecovery::new(
                paths.accounts_file().with_extension("recovery"),
            ),
            credentials: Box::new(super::accounts::vault::OsCredentialStore),
            server_lifecycle,
            remote,
            #[cfg(target_os = "android")]
            horizon_assets_lock: tokio::sync::RwLock::new(()),
        })
    }
}

/// App setup registers this state before starting tasks or accepting commands.
/// Missing state is an application wiring error, rather than a user-input error.
pub(crate) fn state<R: tauri::Runtime>(app: &tauri::AppHandle<R>) -> &AppState {
    app.state::<AppState>().inner()
}

#[cfg(test)]
mod tests;
