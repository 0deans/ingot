//! IPC procedures for Minecraft instance management.
pub(crate) mod content;
pub(crate) mod export;
pub(crate) mod imports;
pub(crate) mod logs;
pub(crate) mod screenshots;
pub(crate) mod sync;
pub(crate) mod version_change;
pub(crate) mod worlds;

use crate::app::lifecycle::adopt_running_games;
use crate::ipc::ApiError;
use ingot_minecraft::instance::{self, InstanceConfig, ModLoaderType};
use ingot_minecraft::launcher::{self, ProcessManager, RunningInstanceSummary};
use tauri::Runtime;

pub(super) fn get_process_manager<R: Runtime>(app: &tauri::AppHandle<R>) -> &ProcessManager {
    &crate::app::state(app).games
}

pub(super) fn get_http_client<R: Runtime>(app: &tauri::AppHandle<R>) -> &reqwest::Client {
    &crate::app::state(app).http
}

pub(super) fn find_instance<R: Runtime>(
    app: &tauri::AppHandle<R>,
    instance_id: &str,
) -> Result<InstanceConfig, ApiError> {
    crate::app::instances::load_instances(app)
        .map_err(ApiError::from)?
        .into_iter()
        .find(|i| i.id == instance_id)
        .ok_or_else(|| ApiError::not_found(format!("Instance not found: {instance_id}")))
}

#[taurpc::procedures(path = "instances")]
pub trait InstancesApi {
    async fn get_instances(
        app_handle: tauri::AppHandle<impl Runtime>,
    ) -> Result<Vec<InstanceConfig>, ApiError>;

    async fn create_instance(
        app_handle: tauri::AppHandle<impl Runtime>,
        name: String,
        game_version: String,
        loader: ModLoaderType,
        loader_version: Option<String>,
    ) -> Result<InstanceConfig, ApiError>;

    async fn delete_instance(
        app_handle: tauri::AppHandle<impl Runtime>,
        instance_id: String,
    ) -> Result<(), ApiError>;

    async fn update_instance(
        app_handle: tauri::AppHandle<impl Runtime>,
        instance: InstanceConfig,
    ) -> Result<(), ApiError>;

    /// Copies an instance into a new, independent one (worlds optional)
    async fn duplicate_instance(
        app_handle: tauri::AppHandle<impl Runtime>,
        instance_id: String,
        name: String,
        include_worlds: bool,
    ) -> Result<InstanceConfig, ApiError>;

    async fn open_instance_folder(
        app_handle: tauri::AppHandle<impl Runtime>,
        instance_id: String,
    ) -> Result<(), ApiError>;

    async fn launch_instance(
        app_handle: tauri::AppHandle<impl Runtime>,
        instance_id: String,
        quick_play: Option<launcher::QuickPlayOptions>,
    ) -> Result<u32, ApiError>;

    async fn cancel_launch(
        app_handle: tauri::AppHandle<impl Runtime>,
        instance_id: String,
    ) -> Result<(), ApiError>;

    async fn get_instance_worlds(
        app_handle: tauri::AppHandle<impl Runtime>,
        instance_id: String,
    ) -> Result<Vec<instance::InstanceWorldSummary>, ApiError>;

    async fn kill_instance(
        app_handle: tauri::AppHandle<impl Runtime>,
        instance_id: String,
    ) -> Result<(), ApiError>;

    async fn kill_instance_process(
        app_handle: tauri::AppHandle<impl Runtime>,
        instance_id: String,
        pid: u32,
    ) -> Result<(), ApiError>;

    async fn get_running_instances(
        app_handle: tauri::AppHandle<impl Runtime>,
    ) -> Result<Vec<RunningInstanceSummary>, ApiError>;

    async fn create_instance_shortcut(
        app_handle: tauri::AppHandle<impl Runtime>,
        instance_id: String,
        location: instance::ShortcutLocation,
    ) -> Result<instance::ShortcutResult, ApiError>;
}

#[derive(Clone)]
pub struct InstancesApiImpl;

#[taurpc::resolvers]
impl InstancesApi for InstancesApiImpl {
    async fn get_instances(
        self,
        app_handle: tauri::AppHandle<impl Runtime>,
    ) -> Result<Vec<InstanceConfig>, ApiError> {
        crate::app::instances::read_instances(&app_handle)
            .await
            .map_err(ApiError::from)
    }

    async fn create_instance(
        self,
        app_handle: tauri::AppHandle<impl Runtime>,
        name: String,
        game_version: String,
        loader: ModLoaderType,
        loader_version: Option<String>,
    ) -> Result<InstanceConfig, ApiError> {
        #[cfg(target_os = "android")]
        if matches!(loader, ModLoaderType::Forge | ModLoaderType::NeoForge) {
            return Err(ApiError::invalid_input(
                "Forge and NeoForge are not supported on Android yet. Use Vanilla, Fabric, Quilt, or Horizon.",
            ));
        }

        crate::app::instances::create_instance(
            &app_handle,
            name,
            game_version,
            loader,
            loader_version,
        )
        .await
        .map_err(ApiError::from)
    }

    async fn delete_instance(
        self,
        app_handle: tauri::AppHandle<impl Runtime>,
        instance_id: String,
    ) -> Result<(), ApiError> {
        adopt_running_games(&app_handle).await;
        let ownership = get_process_manager(&app_handle)
            .reserve_maintenance(&instance_id)
            .map_err(ApiError::from)?;
        crate::app::instances::run_maintenance(ownership, move || {
            crate::app::instances::delete_instance(&app_handle, &instance_id)
        })
        .await
        .map_err(ApiError::from)
    }

    async fn update_instance(
        self,
        app_handle: tauri::AppHandle<impl Runtime>,
        instance: InstanceConfig,
    ) -> Result<(), ApiError> {
        adopt_running_games(&app_handle).await;
        let ownership = get_process_manager(&app_handle)
            .reserve_maintenance(&instance.id)
            .map_err(ApiError::from)?;
        crate::app::instances::run_maintenance(ownership, move || {
            crate::app::instances::update_instance(&app_handle, instance)
        })
        .await
        .map_err(ApiError::from)
    }

    async fn duplicate_instance(
        self,
        app_handle: tauri::AppHandle<impl Runtime>,
        instance_id: String,
        name: String,
        include_worlds: bool,
    ) -> Result<InstanceConfig, ApiError> {
        adopt_running_games(&app_handle).await;
        let ownership = get_process_manager(&app_handle)
            .reserve_maintenance(&instance_id)
            .map_err(ApiError::from)?;
        crate::app::instances::run_maintenance(ownership, move || {
            crate::app::instances::duplicate_instance(
                &app_handle,
                &instance_id,
                name,
                include_worlds,
            )
        })
        .await
        .map_err(ApiError::from)
    }

    async fn open_instance_folder(
        self,
        app_handle: tauri::AppHandle<impl Runtime>,
        instance_id: String,
    ) -> Result<(), ApiError> {
        tokio::task::spawn_blocking(move || -> Result<(), ApiError> {
            let dir = crate::app::instances::resolve_registered_instance(&app_handle, &instance_id)
                .map_err(ApiError::from)?
                .dir;
            crate::app::platform::open_directory(&dir).map_err(ApiError::from)
        })
        .await
        .map_err(|e| ApiError::internal(format!("Open folder worker failed: {e}")))?
    }

    async fn launch_instance(
        self,
        app_handle: tauri::AppHandle<impl Runtime>,
        instance_id: String,
        quick_play: Option<launcher::QuickPlayOptions>,
    ) -> Result<u32, ApiError> {
        crate::app::games::launch_instance_with_events(app_handle, instance_id, quick_play)
            .await
            .map_err(ApiError::from)
    }

    async fn cancel_launch(
        self,
        app_handle: tauri::AppHandle<impl Runtime>,
        instance_id: String,
    ) -> Result<(), ApiError> {
        get_process_manager(&app_handle)
            .cancel_launch(&instance_id)
            .await
            .map(|_| ())
            .map_err(ApiError::from)
    }

    async fn get_instance_worlds(
        self,
        app_handle: tauri::AppHandle<impl Runtime>,
        instance_id: String,
    ) -> Result<Vec<instance::InstanceWorldSummary>, ApiError> {
        crate::app::instances::read_worlds(&app_handle, instance_id)
            .await
            .map_err(ApiError::from)
    }

    async fn kill_instance(
        self,
        app_handle: tauri::AppHandle<impl Runtime>,
        instance_id: String,
    ) -> Result<(), ApiError> {
        #[cfg(target_os = "android")]
        if crate::app::games::request_horizon_android_stop(&app_handle, &instance_id, None)
            .map_err(ApiError::from)?
        {
            return Ok(());
        }

        get_process_manager(&app_handle)
            .kill_instance(&instance_id)
            .await
            .map_err(ApiError::from)
    }

    async fn kill_instance_process(
        self,
        app_handle: tauri::AppHandle<impl Runtime>,
        instance_id: String,
        pid: u32,
    ) -> Result<(), ApiError> {
        #[cfg(target_os = "android")]
        if crate::app::games::request_horizon_android_stop(&app_handle, &instance_id, Some(pid))
            .map_err(ApiError::from)?
        {
            return Ok(());
        }

        get_process_manager(&app_handle)
            .kill_instance_process(&instance_id, pid)
            .await
            .map_err(ApiError::from)
    }

    async fn get_running_instances(
        self,
        app_handle: tauri::AppHandle<impl Runtime>,
    ) -> Result<Vec<RunningInstanceSummary>, ApiError> {
        adopt_running_games(&app_handle).await;
        Ok(get_process_manager(&app_handle)
            .get_running_instances()
            .await)
    }

    async fn create_instance_shortcut(
        self,
        app_handle: tauri::AppHandle<impl Runtime>,
        instance_id: String,
        location: instance::ShortcutLocation,
    ) -> Result<instance::ShortcutResult, ApiError> {
        crate::app::instances::create_instance_shortcut(&app_handle, instance_id, location)
            .await
            .map_err(ApiError::from)
    }
}
