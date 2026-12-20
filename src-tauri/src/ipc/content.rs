use crate::app::content;
use crate::ipc::ApiError;
use ingot_content::content::{ContentSearchResult, UnifiedContentDetails};
use ingot_minecraft::instance::InstanceConfig;
use tauri::Runtime;

#[taurpc::procedures(path = "content")]
#[allow(clippy::too_many_arguments)]
pub trait ContentApi {
    #[allow(clippy::too_many_arguments)]
    async fn search_content(
        app_handle: tauri::AppHandle<impl Runtime>,
        source: String,
        project_type: String,
        query: Option<String>,
        game_version: Option<String>,
        loader: Option<String>,
        sort: Option<String>,
        page: u32,
        page_size: u32,
    ) -> Result<ContentSearchResult, ApiError>;

    async fn get_content_details(
        app_handle: tauri::AppHandle<impl Runtime>,
        source: String,
        project_id: String,
    ) -> Result<UnifiedContentDetails, ApiError>;

    async fn install_content_file(
        app_handle: tauri::AppHandle<impl Runtime>,
        instance_id: String,
        project_type: String,
        download_url: String,
        filename: String,
    ) -> Result<String, ApiError>;

    async fn install_new_content_file(
        app_handle: tauri::AppHandle<impl Runtime>,
        instance_id: String,
        project_type: String,
        download_url: String,
        filename: String,
    ) -> Result<String, ApiError>;

    async fn install_modpack_instance(
        app_handle: tauri::AppHandle<impl Runtime>,
        name: String,
        source: String,
        download_url: String,
        filename: String,
    ) -> Result<InstanceConfig, ApiError>;

    async fn install_local_modpack_instance(
        app_handle: tauri::AppHandle<impl Runtime>,
        name: String,
        archive_path: String,
    ) -> Result<InstanceConfig, ApiError>;
}

#[derive(Clone)]
pub struct ContentApiImpl;

#[taurpc::resolvers]
impl ContentApi for ContentApiImpl {
    async fn search_content(
        self,
        app_handle: tauri::AppHandle<impl Runtime>,
        source: String,
        project_type: String,
        query: Option<String>,
        game_version: Option<String>,
        loader: Option<String>,
        sort: Option<String>,
        page: u32,
        page_size: u32,
    ) -> Result<ContentSearchResult, ApiError> {
        content::service(&app_handle)
            .search_content(ingot_content::content::service::ContentSearchRequest {
                source,
                project_type,
                query,
                game_version,
                loader,
                sort,
                page,
                page_size,
            })
            .await
            .map_err(ApiError::from)
    }

    async fn get_content_details(
        self,
        app_handle: tauri::AppHandle<impl Runtime>,
        source: String,
        project_id: String,
    ) -> Result<UnifiedContentDetails, ApiError> {
        content::service(&app_handle)
            .get_content_details(&source, &project_id)
            .await
            .map_err(ApiError::from)
    }

    async fn install_content_file(
        self,
        app_handle: tauri::AppHandle<impl Runtime>,
        instance_id: String,
        project_type: String,
        download_url: String,
        filename: String,
    ) -> Result<String, ApiError> {
        content::install_content_file(
            &app_handle,
            &instance_id,
            &project_type,
            &download_url,
            &filename,
        )
        .await
        .map_err(ApiError::from)
    }

    async fn install_new_content_file(
        self,
        app_handle: tauri::AppHandle<impl Runtime>,
        instance_id: String,
        project_type: String,
        download_url: String,
        filename: String,
    ) -> Result<String, ApiError> {
        content::install_new_content_file(
            &app_handle,
            &instance_id,
            &project_type,
            &download_url,
            &filename,
        )
        .await
        .map_err(ApiError::from)
    }

    async fn install_modpack_instance(
        self,
        app_handle: tauri::AppHandle<impl Runtime>,
        name: String,
        source: String,
        download_url: String,
        filename: String,
    ) -> Result<InstanceConfig, ApiError> {
        content::install_modpack_instance(&app_handle, &name, &source, &download_url, &filename)
            .await
            .map_err(ApiError::from)
    }

    async fn install_local_modpack_instance(
        self,
        app_handle: tauri::AppHandle<impl Runtime>,
        name: String,
        archive_path: String,
    ) -> Result<InstanceConfig, ApiError> {
        content::install_local_modpack_instance(&app_handle, &name, &archive_path)
            .await
            .map_err(ApiError::from)
    }
}
