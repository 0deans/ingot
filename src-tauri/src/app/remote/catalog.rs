//! Application host catalog adapter projecting allowlisted server summaries and live metrics.

use std::sync::Arc;

use ingot_core::metadata::MetadataRepository;
use ingot_remote::{
    sanitize_server_display_name, ActionCategory, BoxFuture, HostCatalogSource, HostReadError,
    HostServerRecord, RemoteServerStatus, ServerId, ServerMetrics, SupportedActions,
};
use ingot_server::stats::{core_supports_tps, sample_remote_metrics};
use ingot_server::{
    ServerConfig, ServerCoreType, ServerProcessManager, ServerStatus, ServerSupervisorManager,
};

/// Host-side [`HostCatalogSource`] reading local server repository, process manager,
/// supervisor, and metrics helpers without touching local IPC or duplicating lifecycle logic.
#[derive(Clone)]
pub(crate) struct AppHostCatalogAdapter {
    server_configs: Arc<MetadataRepository<ServerConfig>>,
    servers: ServerProcessManager,
    supervisor: ServerSupervisorManager,
}

impl AppHostCatalogAdapter {
    pub(crate) fn new(
        server_configs: Arc<MetadataRepository<ServerConfig>>,
        servers: ServerProcessManager,
        supervisor: ServerSupervisorManager,
    ) -> Self {
        Self {
            server_configs,
            servers,
            supervisor,
        }
    }

    async fn load_configs(&self) -> Result<Vec<ServerConfig>, HostReadError> {
        let repo = self.server_configs.clone();
        let loaded = tokio::task::spawn_blocking(move || repo.load())
            .await
            .map_err(|_| HostReadError::StorageFailure)?;
        loaded.map_err(|_| HostReadError::StorageFailure)
    }

    async fn observe_status(&self, server_id: &str) -> RemoteServerStatus {
        match self
            .supervisor
            .observed_server_status(&self.servers, server_id)
            .await
        {
            Ok(status) => map_server_status(status),
            Err(_) => RemoteServerStatus::Unavailable,
        }
    }
}

impl HostCatalogSource for AppHostCatalogAdapter {
    fn list_servers(&self) -> BoxFuture<'_, Result<Vec<HostServerRecord>, HostReadError>> {
        Box::pin(async move {
            let configs = self.load_configs().await?;
            let mut records = Vec::with_capacity(configs.len());
            for config in configs {
                let Ok(server_id) = ServerId::new(&config.id) else {
                    continue;
                };
                let lifecycle_state = self.observe_status(&config.id).await;
                records.push(project_server_record(server_id, &config, lifecycle_state));
            }
            Ok(records)
        })
    }

    fn get_server_summary(
        &self,
        server_id: &ServerId,
    ) -> BoxFuture<'_, Result<HostServerRecord, HostReadError>> {
        let server_id = server_id.clone();
        Box::pin(async move {
            let configs = self.load_configs().await?;
            let config = configs
                .into_iter()
                .find(|entry| entry.id == server_id.as_str())
                .ok_or(HostReadError::NotFound)?;
            let lifecycle_state = self.observe_status(&config.id).await;
            Ok(project_server_record(server_id, &config, lifecycle_state))
        })
    }

    fn get_server_metrics(
        &self,
        server_id: &ServerId,
    ) -> BoxFuture<'_, Result<ServerMetrics, HostReadError>> {
        let server_id = server_id.clone();
        Box::pin(async move {
            let configs = self.load_configs().await?;
            let config = configs
                .into_iter()
                .find(|entry| entry.id == server_id.as_str())
                .ok_or(HostReadError::NotFound)?;

            let status = self
                .supervisor
                .observed_server_status(&self.servers, &config.id)
                .await
                .map_err(|_| HostReadError::Unavailable)?;
            if status != ServerStatus::Running {
                return Err(HostReadError::Unavailable);
            }

            let observation = self
                .servers
                .running_process_observation(&config.id)
                .await
                .map_err(|_| HostReadError::Unavailable)?
                .ok_or(HostReadError::Unavailable)?;
            if observation.status != ServerStatus::Running || observation.pid == 0 {
                return Err(HostReadError::Unavailable);
            }

            let has_tps = core_supports_tps(&config.core);
            let sample = sample_remote_metrics(&self.servers, &config.id, observation.pid, has_tps)
                .await
                .map_err(|_| HostReadError::Unavailable)?;

            Ok(ServerMetrics {
                sample_time_unix_ms: sample.sample_time_unix_ms,
                cpu_percent: sample.cpu_percent,
                memory_mb: sample.memory_mb,
                tps: sample.tps,
                online_players: observation.online_player_count,
            })
        })
    }
}

pub(crate) fn supports_remote_sleep(config: &ServerConfig) -> bool {
    !matches!(config.core, ServerCoreType::Bedrock) && config.sleep_enabled.unwrap_or(true)
}

pub(crate) fn supports_remote_player_admin(core: &ServerCoreType) -> bool {
    matches!(
        core,
        ServerCoreType::Paper
            | ServerCoreType::Purpur
            | ServerCoreType::Fabric
            | ServerCoreType::Vanilla
            | ServerCoreType::Folia
            | ServerCoreType::NeoForge
            | ServerCoreType::Forge
            | ServerCoreType::Quilt
    )
}

pub(crate) fn supported_actions_for_config(config: &ServerConfig) -> SupportedActions {
    let mut actions = SupportedActions::from_actions([
        ActionCategory::List,
        ActionCategory::ViewStatus,
        ActionCategory::SubscribeMetrics,
        ActionCategory::SubscribeLogs,
        ActionCategory::Start,
        ActionCategory::Stop,
        ActionCategory::Restart,
        ActionCategory::ConsoleCommand,
    ]);
    if supports_remote_sleep(config) {
        actions.insert(ActionCategory::Sleep);
    }
    if supports_remote_player_admin(&config.core) {
        actions.insert(ActionCategory::PlayerAdmin);
    }
    actions
}

fn project_server_record(
    server_id: ServerId,
    config: &ServerConfig,
    lifecycle_state: RemoteServerStatus,
) -> HostServerRecord {
    HostServerRecord {
        server_id,
        display_name: sanitize_server_display_name(&config.name),
        lifecycle_state,
        supported_actions: supported_actions_for_config(config),
    }
}

pub(crate) fn map_server_status(status: ServerStatus) -> RemoteServerStatus {
    match status {
        ServerStatus::Stopped => RemoteServerStatus::Stopped,
        ServerStatus::Starting => RemoteServerStatus::Starting,
        ServerStatus::Running => RemoteServerStatus::Running,
        ServerStatus::Stopping => RemoteServerStatus::Stopping,
        ServerStatus::Sleeping => RemoteServerStatus::Sleeping,
    }
}
