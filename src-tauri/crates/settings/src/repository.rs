use std::{
    fs,
    io::Write,
    path::PathBuf,
    sync::{Mutex, RwLock},
    time::SystemTime,
};

use tempfile::NamedTempFile;

use super::{LauncherSettings, SettingsError};

type FileStamp = Option<(SystemTime, u64)>;

fn read_stamp(path: &std::path::Path) -> std::io::Result<FileStamp> {
    match fs::metadata(path) {
        Ok(meta) => Ok(Some((meta.modified()?, meta.len()))),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(None),
        Err(error) => Err(error),
    }
}

/// One application-owned store serializes read/modify/write operations.
pub struct SettingsRepository {
    path: PathBuf,
    lock: Mutex<()>,
    cache: RwLock<Option<(FileStamp, LauncherSettings)>>,
}

impl SettingsRepository {
    pub fn new(path: PathBuf) -> Self {
        Self {
            path,
            lock: Mutex::new(()),
            cache: RwLock::new(None),
        }
    }

    fn try_load_cached(&self) -> Option<LauncherSettings> {
        let stamp = read_stamp(&self.path).ok()?;
        let guard = self.cache.read().ok()?;
        let (cached_stamp, cached_settings) = guard.as_ref()?;
        (*cached_stamp == stamp).then(|| cached_settings.clone())
    }

    pub fn load(&self) -> Result<LauncherSettings, SettingsError> {
        if let Some(settings) = self.try_load_cached() {
            return Ok(settings);
        }
        let _guard = self.lock.lock().map_err(|_| SettingsError::LockPoisoned)?;
        if let Some(settings) = self.try_load_cached() {
            return Ok(settings);
        }
        let settings = self.load_unlocked()?;
        if let Ok(stamp) = read_stamp(&self.path) {
            if let Ok(mut guard) = self.cache.write() {
                *guard = Some((stamp, settings.clone()));
            }
        }
        Ok(settings)
    }

    pub fn update<T>(
        &self,
        change: impl FnOnce(&mut LauncherSettings) -> Result<T, SettingsError>,
    ) -> Result<T, SettingsError> {
        self.update_with(change, |file, path| {
            file.persist(path).map(|_| ()).map_err(|error| error.error)
        })
    }

    // The commit boundary permits deterministic failure injection without native
    // permissions or dependence on the user's filesystem configuration.
    fn update_with<T>(
        &self,
        change: impl FnOnce(&mut LauncherSettings) -> Result<T, SettingsError>,
        commit: impl FnOnce(NamedTempFile, &std::path::Path) -> std::io::Result<()>,
    ) -> Result<T, SettingsError> {
        let _guard = self.lock.lock().map_err(|_| SettingsError::LockPoisoned)?;
        let mut settings = self.load_unlocked()?;
        let result = change(&mut settings)?;
        settings.validate()?;
        let bytes = serde_json::to_vec_pretty(&settings)?;

        let parent = self
            .path
            .parent()
            .filter(|path| !path.as_os_str().is_empty())
            .unwrap_or_else(|| std::path::Path::new("."));
        fs::create_dir_all(parent)
            .map_err(|source| self.io_error("create directory for", source))?;
        let mut staged =
            NamedTempFile::new_in(parent).map_err(|source| self.io_error("stage", source))?;
        staged
            .write_all(&bytes)
            .map_err(|source| self.io_error("write", source))?;
        staged
            .as_file()
            .sync_all()
            .map_err(|source| self.io_error("flush", source))?;
        commit(staged, &self.path).map_err(|source| self.io_error("replace", source))?;
        if let Ok(mut guard) = self.cache.write() {
            match read_stamp(&self.path) {
                Ok(stamp) => *guard = Some((stamp, settings)),
                Err(_) => *guard = None,
            }
        }
        Ok(result)
    }

    fn load_unlocked(&self) -> Result<LauncherSettings, SettingsError> {
        let bytes = match fs::read(&self.path) {
            Ok(bytes) => bytes,
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => {
                return Ok(LauncherSettings::default());
            }
            Err(source) => return Err(self.io_error("read", source)),
        };
        let settings: LauncherSettings =
            serde_json::from_slice(&bytes).map_err(|source| SettingsError::Decode {
                path: self.path.clone(),
                source,
            })?;
        settings.validate()?;
        Ok(settings)
    }

    fn io_error(&self, operation: &'static str, source: std::io::Error) -> SettingsError {
        SettingsError::Io {
            operation,
            path: self.path.clone(),
            source,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn failed_commit_preserves_previous_settings_and_cleans_staging() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("settings.json");
        let repository = SettingsRepository::new(path.clone());
        repository.update(|_| Ok(())).unwrap();
        let previous = fs::read(&path).unwrap();

        let error = repository
            .update_with(
                |settings| {
                    settings.window.width = 1280;
                    Ok(())
                },
                |_, _| Err(std::io::Error::from(std::io::ErrorKind::PermissionDenied)),
            )
            .unwrap_err();

        assert!(matches!(
            error,
            SettingsError::Io {
                operation: "replace",
                ..
            }
        ));
        assert_eq!(fs::read(&path).unwrap(), previous);
        assert_eq!(fs::read_dir(dir.path()).unwrap().count(), 1);
        repository
            .update(|settings| {
                settings.window.width = 1280;
                Ok(())
            })
            .unwrap();
        assert_eq!(repository.load().unwrap().window.width, 1280);
    }

    #[test]
    fn load_caches_settings_and_refreshes_on_update_or_external_write() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("settings.json");
        let repository = SettingsRepository::new(path.clone());

        assert_eq!(repository.load().unwrap().window.width, 854);
        repository
            .update(|settings| {
                settings.window.width = 1600;
                Ok(())
            })
            .unwrap();
        assert_eq!(repository.load().unwrap().window.width, 1600);

        let mut external = repository.load().unwrap();
        external.window.width = 1920;
        // Change byte length (480 -> 1080) so coarse filesystem mtime ticks still invalidate FileStamp.
        external.window.height = 1080;
        let bytes = serde_json::to_vec_pretty(&external).unwrap();
        fs::write(&path, bytes).unwrap();

        let reloaded = repository.load().unwrap();
        assert_eq!(reloaded.window.width, 1920);
        assert_eq!(reloaded.window.height, 1080);
    }
}
