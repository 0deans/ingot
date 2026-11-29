//! Version mutations own the target before provider I/O and patch fresh metadata.
use super::{
    models::{Restored, TargetKind, VersionChangeError, VersionPlan},
    targets, transaction,
};
use ingot_core::metadata::{MetadataError, MetadataRepository};
use ingot_minecraft::{
    instance::{InstanceConfig, ModLoaderType},
    launcher::ProcessManager,
};
use ingot_server::{ServerConfig, ServerCoreType, ServerProcessManager};
use std::path::{Path, PathBuf};

#[derive(Debug, thiserror::Error)]
pub enum ChangeServiceError {
    #[error(transparent)]
    Metadata(#[from] MetadataError),
    #[error(transparent)]
    Transaction(#[from] VersionChangeError),
    #[error(transparent)]
    Tracking(#[from] ingot_server::plugins::tracking::TrackingError),
    #[error("Target is running or another operation owns it")]
    Busy,
    #[error("Target not found")]
    NotFound,
    #[error("Target changed since the plan was checked")]
    StalePlan,
}

#[derive(Clone, Copy)]
pub enum Restoration {
    Undo,
    Recover,
}

fn find_instance(
    repository: &MetadataRepository<InstanceConfig>,
    id: &str,
) -> Result<InstanceConfig, ChangeServiceError> {
    repository
        .load()?
        .into_iter()
        .find(|record| record.id == id)
        .ok_or(ChangeServiceError::NotFound)
}

fn find_server(
    repository: &MetadataRepository<ServerConfig>,
    id: &str,
) -> Result<ServerConfig, ChangeServiceError> {
    repository
        .load()?
        .into_iter()
        .find(|record| record.id == id)
        .ok_or(ChangeServiceError::NotFound)
}

fn patch_instance(
    repository: &MetadataRepository<InstanceConfig>,
    id: &str,
    version: &str,
    loader: ModLoaderType,
    loader_version: Option<String>,
) -> Result<InstanceConfig, MetadataError> {
    repository.update(|records| {
        let record = records
            .iter_mut()
            .find(|record| record.id == id)
            .ok_or_else(|| MetadataError::Conflict("Instance not found".into()))?;
        record.game_version = version.to_string();
        record.loader = loader;
        record.loader_version = loader_version;
        Ok(record.clone())
    })
}

fn patch_server(
    repository: &MetadataRepository<ServerConfig>,
    id: &str,
    version: &str,
    core: ServerCoreType,
    build: Option<String>,
) -> Result<ServerConfig, MetadataError> {
    repository.update(|records| {
        let record = records
            .iter_mut()
            .find(|record| record.id == id)
            .ok_or_else(|| MetadataError::Conflict("Server not found".into()))?;
        record.game_version = version.to_string();
        record.core = core;
        record.build_number = build;
        Ok(record.clone())
    })
}

fn resolve_instance_root(
    repository: &MetadataRepository<InstanceConfig>,
    instances_dir: &Path,
    id: &str,
) -> Result<PathBuf, ChangeServiceError> {
    let map_instance_err = |err: ingot_minecraft::instance::InstanceError| match err {
        ingot_minecraft::instance::InstanceError::NotFound(_) => ChangeServiceError::NotFound,
        ingot_minecraft::instance::InstanceError::Metadata(err) => {
            ChangeServiceError::Metadata(err)
        }
        other => {
            ChangeServiceError::Transaction(VersionChangeError::InvalidTarget(other.to_string()))
        }
    };
    let parent = ingot_minecraft::instance::ensure_instances_directory(repository, instances_dir)
        .map_err(map_instance_err)?;
    ingot_minecraft::instance::ensure_instance_directory(repository, &parent, id)
        .map_err(map_instance_err)
}

pub async fn apply_instance(
    repository: &std::sync::Arc<MetadataRepository<InstanceConfig>>,
    processes: &ProcessManager,
    client: &reqwest::Client,
    instances_dir: &Path,
    plan: &VersionPlan,
    backup_worlds: bool,
) -> Result<InstanceConfig, ChangeServiceError> {
    let _ownership = processes
        .reserve_maintenance(&plan.target_id)
        .map_err(|_| ChangeServiceError::Busy)?;
    let repo_init = std::sync::Arc::clone(repository);
    let id_init = plan.target_id.clone();
    let dir_init = instances_dir.to_path_buf();
    let plan_init = plan.clone();
    let (current, root) = tokio::task::spawn_blocking(move || -> Result<_, ChangeServiceError> {
        let current = find_instance(&repo_init, &id_init)?;
        if plan_init.target_kind != TargetKind::Instance
            || plan_init.from_game_version != current.game_version
            || plan_init.from_loader != targets::loader_id(&current.loader)
            || plan_init.from_loader_version != current.loader_version
        {
            return Err(ChangeServiceError::StalePlan);
        }
        let root = resolve_instance_root(&repo_init, &dir_init, &id_init)?;
        Ok((current, root))
    })
    .await
    .map_err(VersionChangeError::from)??;
    let loader = targets::parse_loader(&plan.to_loader)?;
    let target = targets::instance(&root, &targets::loader_id(&current.loader), &plan.to_loader);
    let repo_commit = std::sync::Arc::clone(repository);
    let target_id = plan.target_id.clone();
    let to_game_version = plan.to_game_version.clone();
    let to_loader_version = plan.to_loader_version.clone();
    transaction::apply_typed_with_commit(
        client,
        &target,
        plan,
        backup_worlds,
        |_| {},
        move || {
            patch_instance(
                &repo_commit,
                &target_id,
                &to_game_version,
                loader,
                to_loader_version,
            )
            .map(|_| ())
        },
    )
    .await?;
    let repo_end = std::sync::Arc::clone(repository);
    let id_end = plan.target_id.clone();
    tokio::task::spawn_blocking(move || find_instance(&repo_end, &id_end))
        .await
        .map_err(VersionChangeError::from)?
}

pub fn restore_instance(
    repository: &MetadataRepository<InstanceConfig>,
    processes: &ProcessManager,
    instances_dir: &Path,
    id: &str,
    mode: Restoration,
) -> Result<InstanceConfig, ChangeServiceError> {
    let _ownership = processes
        .reserve_maintenance(id)
        .map_err(|_| ChangeServiceError::Busy)?;
    let current = find_instance(repository, id)?;
    let root = resolve_instance_root(repository, instances_dir, id)?;
    let commit = |restored: &Restored| -> Result<(), ChangeServiceError> {
        let loader = targets::parse_loader(&restored.loader)?;
        patch_instance(
            repository,
            id,
            &restored.game_version,
            loader,
            restored.loader_version.clone(),
        )?;
        Ok(())
    };
    match mode {
        Restoration::Undo => {
            transaction::undo_typed_with_commit(
                &root,
                &current.game_version,
                &targets::loader_id(&current.loader),
                commit,
            )?;
        }
        Restoration::Recover => {
            transaction::recover_interrupted_transaction_with_commit(&root, commit)?;
        }
    }
    find_instance(repository, id)
}

pub async fn apply_server(
    repository: &std::sync::Arc<MetadataRepository<ServerConfig>>,
    processes: &ServerProcessManager,
    client: &reqwest::Client,
    root: &Path,
    plan: &VersionPlan,
    backup_worlds: bool,
) -> Result<ServerConfig, ChangeServiceError> {
    let _ownership = processes
        .reserve_maintenance(&plan.target_id)
        .await
        .map_err(|_| ChangeServiceError::Busy)?;
    let repo_init = std::sync::Arc::clone(repository);
    let id_init = plan.target_id.clone();
    let plan_init = plan.clone();
    let root_init = root.to_path_buf();
    let (core, target) = tokio::task::spawn_blocking(move || -> Result<_, ChangeServiceError> {
        let current = find_server(&repo_init, &id_init)?;
        let core = targets::parse_loader(&plan_init.to_loader)?;
        if plan_init.target_kind != TargetKind::Server
            || plan_init.from_game_version != current.game_version
            || plan_init.from_loader != targets::loader_id(&current.core)
            || plan_init.from_loader_version != current.build_number
            || !targets::can_switch(&current.core, &core)
        {
            return Err(ChangeServiceError::StalePlan);
        }
        let target = targets::server(&root_init, &core)?;
        Ok((core, target))
    })
    .await
    .map_err(VersionChangeError::from)??;
    let repo_commit = std::sync::Arc::clone(repository);
    let root_commit = root.to_path_buf();
    let items_commit = plan.items.clone();
    let target_id = plan.target_id.clone();
    let to_game_version = plan.to_game_version.clone();
    transaction::apply_typed_with_commit(
        client,
        &target,
        plan,
        backup_worlds,
        |_| {},
        move || -> Result<(), ChangeServiceError> {
            ingot_server::plugins::track_version_change(&root_commit, &items_commit)?;
            patch_server(&repo_commit, &target_id, &to_game_version, core, None)?;
            Ok(())
        },
    )
    .await?;
    let repo_end = std::sync::Arc::clone(repository);
    let id_end = plan.target_id.clone();
    tokio::task::spawn_blocking(move || find_server(&repo_end, &id_end))
        .await
        .map_err(VersionChangeError::from)?
}

pub async fn restore_server(
    repository: &std::sync::Arc<MetadataRepository<ServerConfig>>,
    processes: &ServerProcessManager,
    root: &Path,
    id: &str,
    mode: Restoration,
) -> Result<ServerConfig, ChangeServiceError> {
    let _ownership = processes
        .reserve_maintenance(id)
        .await
        .map_err(|_| ChangeServiceError::Busy)?;
    let repo = std::sync::Arc::clone(repository);
    let root = root.to_path_buf();
    let id = id.to_string();
    tokio::task::spawn_blocking(move || -> Result<ServerConfig, ChangeServiceError> {
        let current = find_server(&repo, &id)?;
        let commit = |restored: &Restored| -> Result<(), ChangeServiceError> {
            let core = targets::parse_loader(&restored.loader)?;
            patch_server(
                &repo,
                &id,
                &restored.game_version,
                core,
                restored.loader_version.clone(),
            )?;
            Ok(())
        };
        match mode {
            Restoration::Undo => {
                transaction::undo_typed_with_commit(
                    &root,
                    &current.game_version,
                    &targets::loader_id(&current.core),
                    commit,
                )?;
            }
            Restoration::Recover => {
                transaction::recover_interrupted_transaction_with_commit(&root, commit)?;
            }
        }
        find_server(&repo, &id)
    })
    .await
    .map_err(VersionChangeError::from)?
}
