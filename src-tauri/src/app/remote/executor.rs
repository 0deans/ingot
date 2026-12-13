//! Host mutation adapter dispatching remote Start/Stop/Sleep/Restart/Console/PlayerAdmin actions
//! through the shared application lifecycle service and mapping errors to bounded wire-safe outcomes.

use std::io;
use std::sync::Arc;

use ingot_core::metadata::{MetadataError, MetadataRepository};
use ingot_remote::{
    ActionCategory, BoxFuture, EffectExecutionContext, EffectFailureKind, EffectOutcome,
    MutationAction, OperationEffectExecutor, PlayerAdminVerb, ValidatedConsoleCommand,
    ValidatedPlayerTarget,
};
use ingot_server::config::{ConfigError, PortError};
use ingot_server::process::ProcessError;
use ingot_server::{ServerConfig, ServerCoreType};

use super::catalog::{supports_remote_player_admin, supports_remote_sleep};
use crate::app::server_lifecycle::{
    ServerLaunchError, ServerLifecycleService, ServerRestartError, ServerRestartPartialReason,
};

/// Application-owned [`OperationEffectExecutor`] translating authorized remote D2/D3/D4 actions
/// (`Start`, `Stop`, `Sleep`, `Restart`, `ConsoleCommand`, `PlayerAdmin`) onto [`ServerLifecycleService`].
pub(crate) struct AppHostMutationAdapter {
    server_configs: Arc<MetadataRepository<ServerConfig>>,
    server_lifecycle: Arc<ServerLifecycleService>,
}

impl AppHostMutationAdapter {
    pub(crate) fn new(
        server_configs: Arc<MetadataRepository<ServerConfig>>,
        server_lifecycle: Arc<ServerLifecycleService>,
    ) -> Self {
        Self {
            server_configs,
            server_lifecycle,
        }
    }

    async fn load_server_config(&self, server_id: &str) -> Result<ServerConfig, EffectFailureKind> {
        let repo = self.server_configs.clone();
        let target_id = server_id.to_owned();
        let configs = tokio::task::spawn_blocking(move || repo.load())
            .await
            .map_err(|_| EffectFailureKind::ExecutionFailed)?
            .map_err(|_| EffectFailureKind::ExecutionFailed)?;

        configs
            .into_iter()
            .find(|entry| entry.id == target_id)
            .ok_or(EffectFailureKind::Unavailable)
    }

    async fn check_sleep_supported(&self, server_id: &str) -> Result<(), EffectFailureKind> {
        let config = self.load_server_config(server_id).await?;
        if !supports_remote_sleep(&config) {
            return Err(EffectFailureKind::Unsupported);
        }
        Ok(())
    }

    async fn execute_console_command(
        &self,
        server_id: &str,
        command: &ValidatedConsoleCommand,
    ) -> EffectOutcome {
        if let Err(reason) = self.load_server_config(server_id).await {
            return EffectOutcome::Failed { reason };
        }
        let Ok(validated) = ValidatedConsoleCommand::new(command.as_str()) else {
            return EffectOutcome::Failed {
                reason: EffectFailureKind::Rejected,
            };
        };
        match self
            .server_lifecycle
            .send_server_command(server_id, validated.as_str())
            .await
        {
            Ok(()) => EffectOutcome::Succeeded,
            Err(err) => EffectOutcome::Failed {
                reason: map_process_error_to_effect(err),
            },
        }
    }

    async fn execute_player_admin(
        &self,
        server_id: &str,
        verb: PlayerAdminVerb,
        target: &ValidatedPlayerTarget,
    ) -> EffectOutcome {
        let config = match self.load_server_config(server_id).await {
            Ok(config) => config,
            Err(reason) => return EffectOutcome::Failed { reason },
        };
        let command = match build_player_admin_command(&config.core, verb, target) {
            Ok(command) => command,
            Err(reason) => return EffectOutcome::Failed { reason },
        };
        match self
            .server_lifecycle
            .send_server_command(server_id, &command)
            .await
        {
            Ok(()) => EffectOutcome::Succeeded,
            Err(err) => EffectOutcome::Failed {
                reason: map_process_error_to_effect(err),
            },
        }
    }
    async fn execute_restart(&self, ctx: &EffectExecutionContext) -> EffectOutcome {
        let pre_start_check = ctx.pre_start_check.clone();
        let result = self
            .server_lifecycle
            .restart_server(ctx.server_id.as_str(), || async move {
                let Some(check) = pre_start_check else {
                    return Err(ServerRestartPartialReason::InternalCheckFailed);
                };
                match check.verify_pre_start(ActionCategory::Restart).await {
                    Ok(_) => Ok(()),
                    Err(EffectFailureKind::Unavailable) => {
                        Err(ServerRestartPartialReason::TargetUnavailable)
                    }
                    Err(EffectFailureKind::Unsupported) => {
                        Err(ServerRestartPartialReason::Unsupported)
                    }
                    Err(EffectFailureKind::ExecutionFailed) => {
                        Err(ServerRestartPartialReason::InternalCheckFailed)
                    }
                    Err(_) => Err(ServerRestartPartialReason::AuthorizationRejected),
                }
            })
            .await;

        match result {
            Ok(_) => EffectOutcome::Succeeded,
            Err(err) => map_restart_error_to_effect(err),
        }
    }
}

impl OperationEffectExecutor for AppHostMutationAdapter {
    fn execute(&self, ctx: EffectExecutionContext) -> BoxFuture<'_, EffectOutcome> {
        Box::pin(async move {
            match ctx.action {
                MutationAction::Start => {
                    match self
                        .server_lifecycle
                        .start_server(ctx.server_id.as_str())
                        .await
                    {
                        Ok(_) => EffectOutcome::Succeeded,
                        Err(err) => EffectOutcome::Failed {
                            reason: map_launch_error_to_effect(err),
                        },
                    }
                }
                MutationAction::Stop => {
                    match self
                        .server_lifecycle
                        .stop_server(ctx.server_id.as_str())
                        .await
                    {
                        Ok(()) => EffectOutcome::Succeeded,
                        Err(err) => EffectOutcome::Failed {
                            reason: map_process_error_to_effect(err),
                        },
                    }
                }
                MutationAction::Sleep => {
                    if let Err(reason) = self.check_sleep_supported(ctx.server_id.as_str()).await {
                        return EffectOutcome::Failed { reason };
                    }
                    match self
                        .server_lifecycle
                        .put_server_to_sleep(ctx.server_id.as_str())
                        .await
                    {
                        Ok(()) => EffectOutcome::Succeeded,
                        Err(err) => EffectOutcome::Failed {
                            reason: map_process_error_to_effect(err),
                        },
                    }
                }
                MutationAction::Restart => self.execute_restart(&ctx).await,
                MutationAction::ConsoleCommand { command } => {
                    self.execute_console_command(ctx.server_id.as_str(), &command)
                        .await
                }
                MutationAction::PlayerAdmin { verb, target } => {
                    self.execute_player_admin(ctx.server_id.as_str(), verb, &target)
                        .await
                }
            }
        })
    }
}

pub(crate) fn build_player_admin_command(
    core: &ServerCoreType,
    verb: PlayerAdminVerb,
    target: &ValidatedPlayerTarget,
) -> Result<String, EffectFailureKind> {
    if !supports_remote_player_admin(core) {
        return Err(EffectFailureKind::Unsupported);
    }
    let Ok(validated) = ValidatedPlayerTarget::new(target.as_str()) else {
        return Err(EffectFailureKind::Rejected);
    };
    if !validated.is_username() {
        return Err(EffectFailureKind::Rejected);
    }
    let name = validated.as_str();
    let command = match verb {
        PlayerAdminVerb::Kick => format!("kick {name}"),
        PlayerAdminVerb::Ban => format!("ban {name}"),
        PlayerAdminVerb::Pardon => format!("pardon {name}"),
        PlayerAdminVerb::WhitelistAdd => format!("whitelist add {name}"),
        PlayerAdminVerb::WhitelistRemove => format!("whitelist remove {name}"),
        PlayerAdminVerb::Op => format!("op {name}"),
        PlayerAdminVerb::Deop => format!("deop {name}"),
    };
    Ok(command)
}

fn map_restart_error_to_effect(error: ServerRestartError) -> EffectOutcome {
    match error {
        ServerRestartError::NotFound(_) => EffectOutcome::Failed {
            reason: EffectFailureKind::Unavailable,
        },
        ServerRestartError::Config(err) => EffectOutcome::Failed {
            reason: map_config_error_to_effect(err),
        },
        ServerRestartError::Process(err) => EffectOutcome::Failed {
            reason: map_process_error_to_effect(err),
        },
        ServerRestartError::ReplacementOwned { .. } => EffectOutcome::Failed {
            reason: EffectFailureKind::Conflict,
        },
        ServerRestartError::StoppedButNotRestarted(partial) => {
            let reason = match partial {
                ServerRestartPartialReason::AuthorizationRejected => EffectFailureKind::Rejected,
                ServerRestartPartialReason::TargetUnavailable => EffectFailureKind::Unavailable,
                ServerRestartPartialReason::Unsupported => EffectFailureKind::Unsupported,
                ServerRestartPartialReason::InternalCheckFailed => {
                    EffectFailureKind::ExecutionFailed
                }
                ServerRestartPartialReason::Launch(err) => map_launch_error_to_effect(err),
            };
            EffectOutcome::Partial { reason }
        }
    }
}

fn map_launch_error_to_effect(error: ServerLaunchError) -> EffectFailureKind {
    match error {
        ServerLaunchError::NotFound(_) | ServerLaunchError::AppDataDir(_) => {
            EffectFailureKind::Unavailable
        }
        ServerLaunchError::IncompleteTransaction(_)
        | ServerLaunchError::TransactionInspection(_)
        | ServerLaunchError::LeftoverRunning { .. }
        | ServerLaunchError::PortUsedByServer { .. }
        | ServerLaunchError::PortInUse(_) => EffectFailureKind::Conflict,
        ServerLaunchError::Config(err) => map_config_error_to_effect(err),
        ServerLaunchError::Process(err) => map_process_error_to_effect(err),
    }
}

fn map_config_error_to_effect(error: ConfigError) -> EffectFailureKind {
    match error {
        ConfigError::Port(PortError::PortInUse { .. })
        | ConfigError::Metadata(MetadataError::Conflict(_)) => EffectFailureKind::Conflict,
        _ => EffectFailureKind::ExecutionFailed,
    }
}

fn map_process_error_to_effect(error: ProcessError) -> EffectFailureKind {
    match error {
        ProcessError::AlreadyRunning
        | ProcessError::AlreadyStarting
        | ProcessError::StillStarting
        | ProcessError::StartAdmissionPaused => EffectFailureKind::Busy,
        ProcessError::MustBeRunningToSleep
        | ProcessError::MustBeRunningToRestart { .. }
        | ProcessError::ServerStopped
        | ProcessError::PortInUse { .. }
        | ProcessError::LaunchCancelled => EffectFailureKind::Conflict,
        ProcessError::NotRunning(_) | ProcessError::ServerNotFound(_) => {
            EffectFailureKind::Unavailable
        }
        ProcessError::ShutdownTimeout { .. } | ProcessError::NoReply(_) => {
            EffectFailureKind::Timeout
        }
        ProcessError::ShutdownFailed { termination, .. }
            if matches!(termination.as_ref(), ProcessError::ShutdownTimeout { .. }) =>
        {
            EffectFailureKind::Timeout
        }
        ProcessError::ProxyStartup { source, .. } if source.kind() == io::ErrorKind::AddrInUse => {
            EffectFailureKind::Conflict
        }
        ProcessError::Config(err) => map_config_error_to_effect(err),
        ProcessError::Metadata(MetadataError::Conflict(_)) => EffectFailureKind::Conflict,
        _ => EffectFailureKind::ExecutionFailed,
    }
}
