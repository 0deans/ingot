use crate::ipc::ApiError;
use crate::system::{self, MemorySettings, SyncSettings, SystemMemoryInfo, WindowSettings};
use tauri::Runtime;

#[taurpc::procedures(path = "settings")]
pub trait SettingsApi {
    async fn get_system_memory() -> Result<SystemMemoryInfo, ApiError>;

    async fn get_memory_settings(
        app_handle: tauri::AppHandle<impl Runtime>,
    ) -> Result<MemorySettings, ApiError>;

    async fn set_memory_settings(
        app_handle: tauri::AppHandle<impl Runtime>,
        min_ram_mb: u32,
        max_ram_mb: u32,
    ) -> Result<MemorySettings, ApiError>;

    async fn get_launcher_behavior(
        app_handle: tauri::AppHandle<impl Runtime>,
    ) -> Result<String, ApiError>;

    async fn set_launcher_behavior(
        app_handle: tauri::AppHandle<impl Runtime>,
        behavior: String,
    ) -> Result<String, ApiError>;

    async fn get_window_settings(
        app_handle: tauri::AppHandle<impl Runtime>,
    ) -> Result<WindowSettings, ApiError>;

    async fn set_window_settings(
        app_handle: tauri::AppHandle<impl Runtime>,
        settings: WindowSettings,
    ) -> Result<WindowSettings, ApiError>;

    async fn get_sync_settings(
        app_handle: tauri::AppHandle<impl Runtime>,
    ) -> Result<SyncSettings, ApiError>;

    async fn set_sync_settings(
        app_handle: tauri::AppHandle<impl Runtime>,
        settings: SyncSettings,
    ) -> Result<SyncSettings, ApiError>;
}

#[derive(Clone)]
pub struct SettingsApiImpl;

#[taurpc::resolvers]
impl SettingsApi for SettingsApiImpl {
    async fn get_system_memory(self) -> Result<SystemMemoryInfo, ApiError> {
        tokio::task::spawn_blocking(system::get_memory_info)
            .await
            .map_err(|e| ApiError::internal(format!("Settings worker failed: {e}")))
    }

    async fn get_memory_settings(
        self,
        app_handle: tauri::AppHandle<impl Runtime>,
    ) -> Result<MemorySettings, ApiError> {
        tokio::task::spawn_blocking(move || system::get_memory_settings(&app_handle))
            .await
            .map_err(|e| ApiError::internal(format!("Settings worker failed: {e}")))?
            .map_err(ApiError::from)
    }

    async fn set_memory_settings(
        self,
        app_handle: tauri::AppHandle<impl Runtime>,
        min_ram_mb: u32,
        max_ram_mb: u32,
    ) -> Result<MemorySettings, ApiError> {
        tokio::task::spawn_blocking(move || {
            system::set_memory_settings(&app_handle, min_ram_mb, max_ram_mb)
        })
        .await
        .map_err(|e| ApiError::internal(format!("Settings worker failed: {e}")))?
        .map_err(ApiError::from)
    }

    async fn get_launcher_behavior(
        self,
        app_handle: tauri::AppHandle<impl Runtime>,
    ) -> Result<String, ApiError> {
        tokio::task::spawn_blocking(move || system::get_launcher_behavior(&app_handle))
            .await
            .map_err(|e| ApiError::internal(format!("Settings worker failed: {e}")))?
            .map_err(ApiError::from)
    }

    async fn set_launcher_behavior(
        self,
        app_handle: tauri::AppHandle<impl Runtime>,
        behavior: String,
    ) -> Result<String, ApiError> {
        tokio::task::spawn_blocking(move || system::set_launcher_behavior(&app_handle, behavior))
            .await
            .map_err(|e| ApiError::internal(format!("Settings worker failed: {e}")))?
            .map_err(ApiError::from)
    }

    async fn get_window_settings(
        self,
        app_handle: tauri::AppHandle<impl Runtime>,
    ) -> Result<WindowSettings, ApiError> {
        tokio::task::spawn_blocking(move || system::get_window_settings(&app_handle))
            .await
            .map_err(|e| ApiError::internal(format!("Settings worker failed: {e}")))?
            .map_err(ApiError::from)
    }

    async fn set_window_settings(
        self,
        app_handle: tauri::AppHandle<impl Runtime>,
        settings: WindowSettings,
    ) -> Result<WindowSettings, ApiError> {
        tokio::task::spawn_blocking(move || system::set_window_settings(&app_handle, settings))
            .await
            .map_err(|e| ApiError::internal(format!("Settings worker failed: {e}")))?
            .map_err(ApiError::from)
    }

    async fn get_sync_settings(
        self,
        app_handle: tauri::AppHandle<impl Runtime>,
    ) -> Result<SyncSettings, ApiError> {
        tokio::task::spawn_blocking(move || system::get_sync_settings(&app_handle))
            .await
            .map_err(|e| ApiError::internal(format!("Settings worker failed: {e}")))?
            .map_err(ApiError::from)
    }

    async fn set_sync_settings(
        self,
        app_handle: tauri::AppHandle<impl Runtime>,
        settings: SyncSettings,
    ) -> Result<SyncSettings, ApiError> {
        tokio::task::spawn_blocking(move || system::set_sync_settings(&app_handle, settings))
            .await
            .map_err(|e| ApiError::internal(format!("Settings worker failed: {e}")))?
            .map_err(ApiError::from)
    }
}
