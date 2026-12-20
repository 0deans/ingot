#[cfg(not(target_os = "android"))]
use super::{find_instance, get_http_client};
#[cfg(not(target_os = "android"))]
use crate::ipc::versions::is_downgrade;
use crate::ipc::ApiError;
use ingot_minecraft::instance::{InstanceConfig, ModLoaderType};
#[cfg(not(target_os = "android"))]
use ingot_version_change::targets::{self as change_targets, loader_id};
#[cfg(not(target_os = "android"))]
use ingot_version_change::{PlanRequest, TargetKind};
use ingot_version_change::{VersionBackup, VersionPlan};
#[cfg(not(target_os = "android"))]
use tauri::Manager;
use tauri::Runtime;

#[taurpc::procedures(path = "instances.version_change")]
pub trait InstanceVersionChangeApi {
    /// Works out what moving an instance to another Minecraft version means.
    async fn check_instance_version_change(
        app_handle: tauri::AppHandle<impl Runtime>,
        instance_id: String,
        game_version: String,
        loader: ModLoaderType,
        loader_version: Option<String>,
    ) -> Result<VersionPlan, ApiError>;

    /// Carries out a reviewed plan, all or nothing, keeping a backup for undo.
    async fn apply_instance_version_change(
        app_handle: tauri::AppHandle<impl Runtime>,
        plan: VersionPlan,
        backup_worlds: bool,
    ) -> Result<InstanceConfig, ApiError>;

    /// The last version change of an instance, if it can be undone.
    async fn get_instance_version_backup(
        app_handle: tauri::AppHandle<impl Runtime>,
        instance_id: String,
    ) -> Result<Option<VersionBackup>, ApiError>;

    /// Restores the instance exactly as it was before its last version change.
    async fn undo_instance_version_change(
        app_handle: tauri::AppHandle<impl Runtime>,
        instance_id: String,
    ) -> Result<InstanceConfig, ApiError>;

    /// Deletes the backup of the last version change.
    async fn discard_instance_version_backup(
        app_handle: tauri::AppHandle<impl Runtime>,
        instance_id: String,
    ) -> Result<(), ApiError>;

    /// Recovers the instance from an interrupted or rollback-failed version change transaction.
    async fn recover_instance_version_change(
        app_handle: tauri::AppHandle<impl Runtime>,
        instance_id: String,
    ) -> Result<InstanceConfig, ApiError>;

    /// Gets the current version change transaction status, exposing incomplete and rollback-failed states.
    async fn get_instance_version_transaction_status(
        app_handle: tauri::AppHandle<impl Runtime>,
        instance_id: String,
    ) -> Result<ingot_version_change::VersionTransactionStatus, ApiError>;
}

#[cfg(not(target_os = "android"))]
fn resolve_instances_dir<R: Runtime>(
    app_handle: &tauri::AppHandle<R>,
) -> Result<std::path::PathBuf, ApiError> {
    let data = app_handle
        .path()
        .app_data_dir()
        .map_err(|e| ApiError::internal(format!("Failed to resolve app data directory: {e}")))?;
    Ok(data.join("instances"))
}

#[derive(Clone)]
pub struct InstanceVersionChangeApiImpl;

#[taurpc::resolvers]
impl InstanceVersionChangeApi for InstanceVersionChangeApiImpl {
    async fn check_instance_version_change(
        self,
        app_handle: tauri::AppHandle<impl Runtime>,
        instance_id: String,
        game_version: String,
        loader: ModLoaderType,
        loader_version: Option<String>,
    ) -> Result<VersionPlan, ApiError> {
        #[cfg(target_os = "android")]
        {
            let _ = (
                &app_handle,
                &instance_id,
                &game_version,
                &loader,
                &loader_version,
            );
            Err(ApiError::invalid_input(
                "Changing instance versions is not supported on Android yet.",
            ))
        }

        #[cfg(not(target_os = "android"))]
        {
            let app_for_lookup = app_handle.clone();
            let instance_id_for_lookup = instance_id.clone();
            let (instance, instance_dir) = tokio::task::spawn_blocking(move || {
                let instance = find_instance(&app_for_lookup, &instance_id_for_lookup)?;
                let dir = crate::app::instances::resolve_registered_instance_readonly(
                    &app_for_lookup,
                    &instance_id_for_lookup,
                )
                .map_err(ApiError::from)?
                .dir;
                Ok::<_, ApiError>((instance, dir))
            })
            .await
            .map_err(|e| ApiError::internal(format!("Instance lookup worker failed: {e}")))??;
            if loader != ModLoaderType::Vanilla && loader_version.is_none() {
                let name = ingot_version_change::loader_label(&loader_id(&loader));
                return Err(ApiError::invalid_input(format!(
                    "Pick a {name} version for Minecraft {game_version}"
                )));
            }
            let downgrade =
                is_downgrade(&app_handle, &instance.game_version, &game_version).await?;
            let (from, to) = (loader_id(&instance.loader), loader_id(&loader));
            let target = change_targets::instance(&instance_dir, &from, &to);
            let request = PlanRequest {
                target_kind: TargetKind::Instance,
                target_id: instance_id,
                from_game_version: instance.game_version.clone(),
                from_loader: from,
                from_loader_version: instance.loader_version.clone(),
                to_game_version: game_version,
                to_loader: to,
                to_loader_version: loader_version.filter(|_| loader != ModLoaderType::Vanilla),
                downgrade,
            };
            ingot_version_change::check_typed(get_http_client(&app_handle), &target, request)
                .await
                .map_err(ApiError::from)
        }
    }

    async fn apply_instance_version_change(
        self,
        app_handle: tauri::AppHandle<impl Runtime>,
        plan: VersionPlan,
        backup_worlds: bool,
    ) -> Result<InstanceConfig, ApiError> {
        #[cfg(target_os = "android")]
        {
            let _ = (&app_handle, &plan, backup_worlds);
            Err(ApiError::invalid_input(
                "Changing instance versions is not supported on Android yet.",
            ))
        }
        #[cfg(not(target_os = "android"))]
        {
            let instances_dir = resolve_instances_dir(&app_handle)?;
            let state = crate::app::state(&app_handle);
            ingot_version_change::service::apply_instance(
                &state.instances,
                &state.games,
                &state.http,
                &instances_dir,
                &plan,
                backup_worlds,
            )
            .await
            .map_err(ApiError::from)
        }
    }

    async fn get_instance_version_backup(
        self,
        app_handle: tauri::AppHandle<impl Runtime>,
        instance_id: String,
    ) -> Result<Option<VersionBackup>, ApiError> {
        tokio::task::spawn_blocking(move || {
            let instance_dir = crate::app::instances::resolve_registered_instance_readonly(
                &app_handle,
                &instance_id,
            )
            .map_err(ApiError::from)?
            .dir;
            ingot_version_change::last_backup(&instance_dir).map_err(ApiError::from)
        })
        .await
        .map_err(|e| ApiError::internal(format!("Version backup worker failed: {e}")))?
    }

    async fn undo_instance_version_change(
        self,
        app_handle: tauri::AppHandle<impl Runtime>,
        instance_id: String,
    ) -> Result<InstanceConfig, ApiError> {
        #[cfg(target_os = "android")]
        {
            let _ = (&app_handle, &instance_id);
            Err(ApiError::invalid_input(
                "Changing instance versions is not supported on Android yet.",
            ))
        }
        #[cfg(not(target_os = "android"))]
        {
            let instances_dir = resolve_instances_dir(&app_handle)?;
            tokio::task::spawn_blocking(move || {
                let state = crate::app::state(&app_handle);
                ingot_version_change::service::restore_instance(
                    &state.instances,
                    &state.games,
                    &instances_dir,
                    &instance_id,
                    ingot_version_change::service::Restoration::Undo,
                )
                .map_err(ApiError::from)
            })
            .await
            .map_err(|e| ApiError::internal(format!("Version restore worker failed: {e}")))?
        }
    }

    async fn discard_instance_version_backup(
        self,
        app_handle: tauri::AppHandle<impl Runtime>,
        instance_id: String,
    ) -> Result<(), ApiError> {
        #[cfg(target_os = "android")]
        {
            let _ = (&app_handle, &instance_id);
            Err(ApiError::invalid_input(
                "Changing instance versions is not supported on Android yet.",
            ))
        }
        #[cfg(not(target_os = "android"))]
        {
            let ownership = crate::app::state(&app_handle)
                .games
                .reserve_maintenance(&instance_id)
                .map_err(|_| ApiError::conflict("Instance is busy"))?;
            tokio::task::spawn_blocking(move || {
                let _ownership = ownership;
                let directory =
                    crate::app::instances::resolve_registered_instance(&app_handle, &instance_id)
                        .map_err(ApiError::from)?
                        .dir;
                ingot_version_change::discard_backup_typed(&directory).map_err(ApiError::from)
            })
            .await
            .map_err(|e| ApiError::internal(format!("Discard backup worker failed: {e}")))?
        }
    }

    async fn recover_instance_version_change(
        self,
        app_handle: tauri::AppHandle<impl Runtime>,
        instance_id: String,
    ) -> Result<InstanceConfig, ApiError> {
        #[cfg(target_os = "android")]
        {
            let _ = (&app_handle, &instance_id);
            Err(ApiError::invalid_input(
                "Changing instance versions is not supported on Android yet.",
            ))
        }
        #[cfg(not(target_os = "android"))]
        {
            let instances_dir = resolve_instances_dir(&app_handle)?;
            tokio::task::spawn_blocking(move || {
                let state = crate::app::state(&app_handle);
                ingot_version_change::service::restore_instance(
                    &state.instances,
                    &state.games,
                    &instances_dir,
                    &instance_id,
                    ingot_version_change::service::Restoration::Recover,
                )
                .map_err(ApiError::from)
            })
            .await
            .map_err(|e| ApiError::internal(format!("Version recovery worker failed: {e}")))?
        }
    }

    async fn get_instance_version_transaction_status(
        self,
        app_handle: tauri::AppHandle<impl Runtime>,
        instance_id: String,
    ) -> Result<ingot_version_change::VersionTransactionStatus, ApiError> {
        tokio::task::spawn_blocking(move || {
            let instance_dir = crate::app::instances::resolve_registered_instance_readonly(
                &app_handle,
                &instance_id,
            )
            .map_err(ApiError::from)?
            .dir;
            Ok(ingot_version_change::transaction_status(&instance_dir))
        })
        .await
        .map_err(|e| ApiError::internal(format!("Transaction status worker failed: {e}")))?
    }
}
