use crate::app::accounts as account;
use ingot_minecraft::launcher::{
    models::LaunchError,
    prepare::{PreparationEffects, PreparationFuture, ResolvedAuth},
};
use std::path::PathBuf;
use tauri::{AppHandle, Runtime};

pub(super) struct NativePreparation<'a, R: Runtime> {
    app: &'a AppHandle<R>,
}
impl<'a, R: Runtime> NativePreparation<'a, R> {
    pub(super) fn new(app: &'a AppHandle<R>) -> Self {
        Self { app }
    }
}
impl<R: Runtime> PreparationEffects for NativePreparation<'_, R> {
    fn ensure_java<'a>(
        &'a self,
        client: &'a reqwest::Client,
        major_version: u32,
        custom_path: Option<&'a str>,
        progress: Option<ingot_artifacts::java::JavaProgressFn>,
    ) -> PreparationFuture<'a, PathBuf> {
        Box::pin(async move {
            #[cfg(target_os = "android")]
            {
                let _ = custom_path;
                use tauri::Manager;
                let data_dir = self
                    .app
                    .path()
                    .app_data_dir()
                    .map_err(|source| LaunchError::AppDataDir(std::io::Error::other(source)))?;
                let runtime_root =
                    ingot_minecraft::java_android_runtime::runtime_root_dir(&data_dir);
                ingot_minecraft::java_android_runtime::ensure_runtime_archive(
                    client,
                    &runtime_root,
                    major_version,
                    move |_step, cur, tot, detail| {
                        if let Some(cb) = progress.as_ref() {
                            cb(cur, tot, detail);
                        }
                    },
                )
                .await
                .map_err(|err| LaunchError::ProcessSpawn(std::io::Error::other(err.to_string())))
            }
            #[cfg(not(target_os = "android"))]
            {
                crate::app::java::ensure_java_runtime(
                    self.app,
                    client,
                    major_version,
                    custom_path,
                    progress,
                )
                .await
                .map_err(LaunchError::JavaRuntime)
            }
        })
    }
    fn resolve_auth(&self) -> PreparationFuture<'_, ResolvedAuth> {
        Box::pin(async move { resolve_auth(self.app).await })
    }
}

async fn resolve_auth<R: Runtime>(app: &AppHandle<R>) -> Result<ResolvedAuth, LaunchError> {
    let accounts = account::load_accounts_file(app).map_err(|source| {
        LaunchError::Account(ingot_minecraft::launcher::models::LaunchAccountError::new(
            source,
        ))
    })?;
    let active_account = accounts.into_iter().find(|a| a.is_active);

    let auth = match active_account {
        Some(acc) => {
            let is_ely = acc.account_type == "ely";
            let is_microsoft = acc.account_type == "microsoft";
            let token = if is_microsoft || is_ely {
                account::get_account_token(app, &acc.id)
                    .await
                    .map_err(|source| {
                        LaunchError::Account(
                            ingot_minecraft::launcher::models::LaunchAccountError::new(source),
                        )
                    })?
            } else {
                "0".to_string()
            };
            let user_type = if is_microsoft { "msa" } else { "mojang" };
            let xuid = if is_microsoft {
                ingot_accounts::auth::microsoft::xuid_from_token(&token)
            } else {
                None
            };
            ResolvedAuth {
                player_name: acc.username,
                uuid_str: acc.uuid,
                access_token: token,
                user_type,
                xuid,
                is_ely,
            }
        }
        None => ResolvedAuth {
            player_name: "Player".to_string(),
            uuid_str: uuid::Uuid::new_v4().to_string(),
            access_token: "0".to_string(),
            user_type: "mojang",
            xuid: None,
            is_ely: false,
        },
    };

    Ok(auth)
}
