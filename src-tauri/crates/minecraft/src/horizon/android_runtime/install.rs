use super::{
    installed_runtime_matches, installed_runtime_matches_marker, runtime_error, HorizonError,
};
use ingot_core::{is_link_or_reparse_point, safe_enclosed_filename};
use std::fs;
use std::io::{self, Write};
use std::path::{Path, PathBuf};
use tempfile::{NamedTempFile, TempDir};

pub(super) const LIBRARY: &str = "libhorizon_runtime.so";
const MARKER: &str = "libhorizon_runtime.so.sha256";

pub(super) enum Preparation {
    Ready(PathBuf),
    Staged { stage: TempDir, output: fs::File },
}

static INSTALL: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());

pub(super) async fn run_locked<T: Send + 'static>(
    operation: impl FnOnce() -> Result<T, HorizonError> + Send + 'static,
) -> Result<T, HorizonError> {
    let guard = INSTALL.lock().await;
    // A detached blocking task must retain exclusive ownership through rollback.
    tokio::task::spawn_blocking(move || {
        let _guard = guard;
        operation()
    })
    .await
    .map_err(|error| runtime_error(format!("Horizon installation task failed: {error}")))?
}

fn directory(root: &Path, name: &str) -> Result<PathBuf, HorizonError> {
    let path = safe_enclosed_filename(root, name)
        .ok_or_else(|| runtime_error("Unsafe or inaccessible Horizon runtime directory."))?;
    if path.try_exists()? && !path.is_dir() {
        return Err(runtime_error(
            "Horizon installation path is not a directory.",
        ));
    }
    Ok(path)
}

fn previous_directory(root: &Path, tag: &str) -> Result<PathBuf, HorizonError> {
    directory(root, &format!(".previous-{tag}"))
}

pub(super) fn install_directory(root: &Path, tag: &str) -> Result<PathBuf, HorizonError> {
    let active = directory(root, tag)?;
    let previous = previous_directory(root, tag)?;
    // The second rename commits the pair. Before it, the backup is authoritative.
    if previous.try_exists()? && !active.try_exists()? {
        fs::rename(previous, &active)?;
        sync_directory(root)?;
    }
    Ok(active)
}

pub(super) fn prepare(
    root: &Path,
    tag: &str,
    size: u64,
    digest: &str,
) -> Result<Preparation, HorizonError> {
    let active = install_directory(root, tag)?;
    let library = active.join(LIBRARY);
    if installed_runtime_matches(&library, size, digest)? {
        write_record(&active, MARKER, digest)?;
        return Ok(Preparation::Ready(library));
    }
    fs::create_dir_all(root)?;
    let stage = tempfile::Builder::new()
        .prefix(".horizon-")
        .tempdir_in(root)?;
    let output = fs::File::create_new(stage.path().join(LIBRARY))?;
    protect_file(&output)?;
    Ok(Preparation::Staged { stage, output })
}

fn protect_file(file: &fs::File) -> io::Result<()> {
    let mut permissions = file.metadata()?.permissions();
    permissions.set_readonly(true);
    file.set_permissions(permissions)
}

pub(super) fn write_record(directory: &Path, name: &str, value: &str) -> Result<(), HorizonError> {
    let destination = directory.join(name);
    match fs::symlink_metadata(&destination) {
        Ok(metadata) if metadata.is_file() && !is_link_or_reparse_point(&metadata) => {
            if super::is_read_only(&metadata)
                && metadata.len() == value.len() as u64 + 1
                && fs::read(&destination)? == format!("{value}\n").as_bytes()
            {
                return Ok(());
            }
        }
        Ok(_) => return Err(runtime_error("Invalid Horizon runtime record path.")),
        Err(error) if error.kind() == io::ErrorKind::NotFound => {}
        Err(error) => return Err(error.into()),
    }
    let (mut file, temporary) = NamedTempFile::new_in(directory)?.into_parts();
    protect_file(&file)?;
    writeln!(file, "{value}")?;
    file.flush()?;
    file.sync_all()?;
    drop(file);
    fs::rename(&temporary, destination)?;
    sync_directory(directory)?;
    Ok(())
}

pub(super) fn publish(
    root: &Path,
    tag: &str,
    stage: TempDir,
    digest: &str,
) -> Result<PathBuf, HorizonError> {
    let active = install_directory(root, tag)?;
    let previous = previous_directory(root, tag)?;
    let name = stage
        .path()
        .file_name()
        .and_then(|name| name.to_str())
        .ok_or_else(|| runtime_error("Unsafe Horizon staging directory."))?;
    let staged = directory(root, name)?;
    if staged != stage.path() {
        return Err(runtime_error("Unexpected Horizon staging location."));
    }
    write_record(&staged, MARKER, digest)?;
    if !installed_runtime_matches_marker(&staged.join(LIBRARY))? {
        return Err(runtime_error("Staged Horizon runtime failed verification."));
    }
    remove_previous(&previous)?;
    swap_directories(&active, &previous, &staged)?;
    sync_directory(root).map_err(|error| {
        runtime_error(format!(
            "Horizon runtime published, but directory sync failed: {error}"
        ))
    })?;
    if let Err(error) = remove_previous(&previous) {
        eprintln!("[Horizon Android] Installed runtime, but backup cleanup failed: {error}");
    }
    Ok(active.join(LIBRARY))
}

fn swap_directories(active: &Path, previous: &Path, staged: &Path) -> Result<(), HorizonError> {
    let replacing = active.try_exists()?;
    if replacing {
        fs::rename(active, previous)?;
    }
    if let Err(error) = fs::rename(staged, active) {
        if replacing {
            if let Err(rollback) = fs::rename(previous, active) {
                return Err(runtime_error(format!(
                    "Horizon publication failed: {error}; restoring previous installation failed: {rollback}"
                )));
            }
        }
        return Err(error.into());
    }
    Ok(())
}

fn remove_previous(previous: &Path) -> io::Result<()> {
    if !previous.try_exists()? {
        return Ok(());
    }
    // Never recursively delete unexpected contents of an existing tag directory.
    for name in [
        LIBRARY,
        MARKER,
        "libhorizon_runtime.so.partial",
        "libhorizon_runtime.so.sha256.partial",
    ] {
        let path = previous.join(name);
        match fs::remove_file(path) {
            Ok(()) => {}
            Err(error) if error.kind() == io::ErrorKind::NotFound => {}
            Err(error) => return Err(error),
        }
    }
    fs::remove_dir(previous)
}

fn sync_directory(directory: &Path) -> io::Result<()> {
    #[cfg(unix)]
    fs::File::open(directory)?.sync_all()?;
    #[cfg(not(unix))]
    let _ = directory;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn failed_second_rename_rolls_back_the_directory() {
        let root = tempfile::tempdir().unwrap();
        let active = root.path().join("android-test");
        let backup = root.path().join(".previous-android-test");
        fs::create_dir(&active).unwrap();
        fs::write(active.join(LIBRARY), b"previous").unwrap();
        let missing = root.path().join("missing");
        assert!(matches!(
            swap_directories(&active, &backup, &missing),
            Err(HorizonError::Io(_))
        ));
        assert_eq!(fs::read(active.join(LIBRARY)).unwrap(), b"previous");
        assert!(!backup.exists());
    }

    #[tokio::test]
    async fn cancelled_waiter_cannot_release_a_running_transaction() {
        let (started, running) = tokio::sync::oneshot::channel();
        let (finish, release) = tokio::sync::oneshot::channel();
        let (completed, done) = tokio::sync::oneshot::channel();
        let task = tokio::spawn(run_locked(move || {
            started.send(()).unwrap();
            release.blocking_recv().unwrap();
            completed.send(()).unwrap();
            Ok(())
        }));
        running.await.unwrap();
        task.abort();
        assert!(task.await.unwrap_err().is_cancelled());
        assert!(INSTALL.try_lock().is_err());
        finish.send(()).unwrap();
        done.await.unwrap();
    }
}
