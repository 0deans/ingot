//! Instance and server metadata share one synchronous publication protocol.
use serde::{de::DeserializeOwned, Serialize};
use std::{
    fs, io,
    io::Write,
    marker::PhantomData,
    path::{Path, PathBuf},
    sync::{Mutex, RwLock},
    time::SystemTime,
};

mod deletion;
pub use deletion::DeletionFiles;
mod publication;

pub struct Policy<T> {
    pub(crate) directory: PathBuf,
    pub(crate) identify: fn(&T) -> &str,
}

#[derive(Debug, thiserror::Error)]
pub enum MetadataError {
    #[error("Metadata lock poisoned")]
    LockPoisoned,
    #[error("Failed to {operation} metadata {path}: {source}")]
    Io {
        operation: &'static str,
        path: PathBuf,
        #[source]
        source: io::Error,
    },
    #[error("Invalid metadata {path}: {source}")]
    Decode {
        path: PathBuf,
        #[source]
        source: serde_json::Error,
    },
    #[error("Failed to encode metadata: {0}")]
    Encode(#[from] serde_json::Error),
    #[error("{0}")]
    Conflict(String),
    #[error("Metadata validation failed: {0}")]
    Validation(#[source] Box<dyn std::error::Error + Send + Sync>),
    #[error("{primary}; publication cleanup also failed: {cleanup}")]
    Cleanup {
        #[source]
        primary: Box<MetadataError>,
        cleanup: io::Error,
    },
    #[error("{primary}; compensating rollback also failed: {rollback}")]
    Rollback {
        #[source]
        primary: Box<MetadataError>,
        rollback: Box<MetadataError>,
    },
    #[error("Directory deletion recovery is blocked: {0}")]
    RecoveryBlocked(&'static str),
    #[error("Metadata deletion committed; recovery cleanup remains at {path}: {source}")]
    RecoveryCleanup {
        path: PathBuf,
        #[source]
        source: io::Error,
    },
}

type FileStamp = Option<(SystemTime, u64)>;

struct CachedRecords<T> {
    stamp: FileStamp,
    records: Vec<T>,
}

fn read_file_stamp(path: &Path) -> io::Result<FileStamp> {
    match fs::metadata(path) {
        Ok(meta) => Ok(Some((meta.modified()?, meta.len()))),
        Err(error) if error.kind() == io::ErrorKind::NotFound => Ok(None),
        Err(error) => Err(error),
    }
}

pub struct MetadataRepository<T> {
    path: PathBuf,
    lock: Mutex<()>,
    cache: RwLock<Option<CachedRecords<T>>>,
    kind: PhantomData<T>,
    policy: Option<Policy<T>>,
}

impl<T: Clone + Serialize + DeserializeOwned> MetadataRepository<T> {
    pub fn new(path: PathBuf) -> Self {
        Self {
            path,
            lock: Mutex::new(()),
            cache: RwLock::new(None),
            kind: PhantomData,
            policy: None,
        }
    }

    pub fn with_deletion_directory(
        path: PathBuf,
        directory: PathBuf,
        identify: fn(&T) -> &str,
    ) -> Self {
        let mut repository = Self::new(path);
        repository.policy = Some(Policy {
            directory,
            identify,
        });
        repository
    }

    pub(super) fn invalidate_cache(&self) {
        if let Ok(mut guard) = self.cache.write() {
            *guard = None;
        }
    }

    fn has_pending_recovery(&self) -> bool {
        let deletion_pending = !matches!(
            fs::symlink_metadata(self.path.with_extension("deletion.json")),
            Err(error) if error.kind() == io::ErrorKind::NotFound
        );
        let publication_pending = !matches!(
            fs::symlink_metadata(self.path.with_extension("publication.json")),
            Err(error) if error.kind() == io::ErrorKind::NotFound
        );
        deletion_pending || publication_pending
    }

    fn recover(&self, records: &[T]) -> Result<(), MetadataError> {
        self.recover_deletion(records)?;
        self.recover_publication(records)?;
        Ok(())
    }

    fn try_load_cached(&self) -> Option<Vec<T>> {
        if self.has_pending_recovery() {
            return None;
        }
        let stamp = read_file_stamp(&self.path).ok()?;
        let guard = self.cache.read().ok()?;
        let cached = guard.as_ref()?;
        (cached.stamp == stamp).then(|| cached.records.clone())
    }

    pub fn load(&self) -> Result<Vec<T>, MetadataError> {
        if let Some(records) = self.try_load_cached() {
            return Ok(records);
        }
        let _guard = self.lock.lock().map_err(|_| MetadataError::LockPoisoned)?;
        if let Some(records) = self.try_load_cached() {
            return Ok(records);
        }
        let stamp_before = read_file_stamp(&self.path).ok();
        let records = self.read()?;
        self.recover(&records)?;
        if !self.has_pending_recovery() {
            if let (Some(before), Ok(after)) = (stamp_before, read_file_stamp(&self.path)) {
                if before == after {
                    if let Ok(mut guard) = self.cache.write() {
                        *guard = Some(CachedRecords {
                            stamp: after,
                            records: records.clone(),
                        });
                    }
                }
            }
        }
        Ok(records)
    }

    pub fn update<R>(
        &self,
        change: impl FnOnce(&mut Vec<T>) -> Result<R, MetadataError>,
    ) -> Result<R, MetadataError> {
        self.update_with(change, |records| self.write(records))
    }

    pub fn with_serialized<R>(&self, action: impl FnOnce() -> R) -> Result<R, MetadataError> {
        let _guard = self.lock.lock().map_err(|_| MetadataError::LockPoisoned)?;
        self.recover(&self.read()?)?;
        Ok(action())
    }

    pub fn update_compensated<R>(
        &self,
        change: impl FnOnce(&mut Vec<T>) -> Result<R, MetadataError>,
        rollback: impl FnOnce(&R) -> Result<(), MetadataError>,
    ) -> Result<R, MetadataError> {
        let _guard = self.lock.lock().map_err(|_| MetadataError::LockPoisoned)?;
        self.invalidate_cache();
        let mut records = self.read()?;
        self.recover(&records)?;
        let result = change(&mut records)?;
        if let Err(primary) = self.write(&records) {
            if let Err(rollback) = rollback(&result) {
                return Err(MetadataError::Rollback {
                    primary: Box::new(primary),
                    rollback: Box::new(rollback),
                });
            }
            return Err(primary);
        }
        Ok(result)
    }

    fn update_with<R>(
        &self,
        change: impl FnOnce(&mut Vec<T>) -> Result<R, MetadataError>,
        write: impl FnOnce(&[T]) -> Result<(), MetadataError>,
    ) -> Result<R, MetadataError> {
        let _guard = self.lock.lock().map_err(|_| MetadataError::LockPoisoned)?;
        self.invalidate_cache();
        let mut records = self.read()?;
        self.recover(&records)?;
        let result = change(&mut records)?;
        write(&records)?;
        Ok(result)
    }

    pub fn publish(
        &self,
        staging: &Path,
        destination: &Path,
        record: T,
        validate: impl FnOnce(&[T], &T) -> Result<(), MetadataError>,
    ) -> Result<(), MetadataError> {
        self.publish_with(staging, destination, record, validate, |records| {
            self.write(records)
        })
    }

    pub(crate) fn publish_with(
        &self,
        staging: &Path,
        destination: &Path,
        record: T,
        validate: impl FnOnce(&[T], &T) -> Result<(), MetadataError>,
        write: impl FnOnce(&[T]) -> Result<(), MetadataError>,
    ) -> Result<(), MetadataError> {
        self.publish_with_effects(
            staging,
            destination,
            record,
            validate,
            write,
            |source, dest| fs::rename(source, dest),
            |path| fs::remove_dir_all(path),
            |path| fs::remove_file(path),
        )
    }

    fn read(&self) -> Result<Vec<T>, MetadataError> {
        let bytes = match fs::read(&self.path) {
            Ok(bytes) => bytes,
            Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok(Vec::new()),
            Err(source) => return Err(self.io("read", source)),
        };
        serde_json::from_slice(&bytes).map_err(|source| MetadataError::Decode {
            path: self.path.clone(),
            source,
        })
    }

    fn write(&self, records: &[T]) -> Result<(), MetadataError> {
        self.invalidate_cache();
        let bytes = serde_json::to_vec_pretty(records)?;
        let directory = self.path.parent().unwrap_or(Path::new("."));
        fs::create_dir_all(directory).map_err(|source| self.io("create directory", source))?;
        let mut staged = tempfile::NamedTempFile::new_in(directory)
            .map_err(|source| self.io("stage", source))?;
        staged
            .write_all(&bytes)
            .map_err(|source| self.io("write", source))?;
        staged
            .as_file()
            .sync_all()
            .map_err(|source| self.io("flush", source))?;
        staged
            .persist(&self.path)
            .map_err(|error| self.io("replace", error.error))?;
        if !self.has_pending_recovery() {
            if let Ok(stamp) = read_file_stamp(&self.path) {
                if let Ok(mut guard) = self.cache.write() {
                    *guard = Some(CachedRecords {
                        stamp,
                        records: records.to_vec(),
                    });
                }
            }
        }
        Ok(())
    }

    fn io(&self, operation: &'static str, source: io::Error) -> MetadataError {
        MetadataError::Io {
            operation,
            path: self.path.clone(),
            source,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::Arc;
    #[test]
    fn concurrent_updates_preserve_every_record() {
        let root = tempfile::tempdir().unwrap();
        let repository = Arc::new(MetadataRepository::<u32>::new(
            root.path().join("store.json"),
        ));
        let workers: Vec<_> = (0..16)
            .map(|id| {
                let repository = repository.clone();
                std::thread::spawn(move || {
                    repository
                        .update(|records| {
                            records.push(id);
                            Ok(())
                        })
                        .unwrap()
                })
            })
            .collect();
        for worker in workers {
            worker.join().unwrap();
        }
        let mut result = repository.load().unwrap();
        result.sort();
        assert_eq!(result, (0..16).collect::<Vec<_>>());
    }
    #[test]
    fn invalid_and_empty_storage_is_preserved() {
        let root = tempfile::tempdir().unwrap();
        let path = root.path().join("store.json");
        let repository = MetadataRepository::<u32>::new(path.clone());
        assert!(repository.load().unwrap().is_empty());
        for bytes in [b"".as_slice(), b"{invalid".as_slice()] {
            fs::write(&path, bytes).unwrap();
            assert!(matches!(
                repository.update(|records| {
                    records.push(1);
                    Ok(())
                }),
                Err(MetadataError::Decode { .. })
            ));
            assert_eq!(fs::read(&path).unwrap(), bytes);
        }
    }
    #[test]
    fn rejected_change_preserves_stored_bytes() {
        let root = tempfile::tempdir().unwrap();
        let path = root.path().join("store.json");
        fs::write(&path, b"[1]").unwrap();
        let repository = MetadataRepository::<u32>::new(path.clone());
        let result: Result<(), _> = repository.update(|records| {
            records.push(2);
            Err(MetadataError::Conflict("no".into()))
        });
        assert!(result.is_err());
        assert_eq!(fs::read(&path).unwrap(), b"[1]");
    }

    #[test]
    fn failed_metadata_publication_returns_directory_to_staging() {
        let directory = tempfile::tempdir().unwrap();
        let path = directory.path().join("store.json");
        fs::write(&path, b"[1]").unwrap();
        let repository = MetadataRepository::<u32>::with_deletion_directory(
            path.clone(),
            directory.path().to_owned(),
            |record| {
                if *record == 2 {
                    "published"
                } else {
                    "existing"
                }
            },
        );
        let staging = directory.path().join("staging");
        let destination = directory.path().join("published");
        fs::create_dir_all(&staging).unwrap();
        fs::write(staging.join("content"), b"complete").unwrap();
        let result = repository.publish_with(
            &staging,
            &destination,
            2,
            |_, _| Ok(()),
            |_| {
                Err(repository.io(
                    "replace",
                    io::Error::new(io::ErrorKind::PermissionDenied, "injected"),
                ))
            },
        );
        assert!(result.is_err());
        assert!(!destination.exists());
        assert_eq!(fs::read(staging.join("content")).unwrap(), b"complete");
        assert_eq!(fs::read(&path).unwrap(), b"[1]");
    }

    #[test]
    fn failed_metadata_write_preserves_previous_store() {
        let directory = tempfile::tempdir().unwrap();
        let path = directory.path().join("store.json");
        fs::write(&path, b"[1]").unwrap();
        let repository = MetadataRepository::<u32>::new(path.clone());
        let result = repository.update_with(
            |records| {
                records.push(2);
                Ok(())
            },
            |_| {
                Err(repository.io(
                    "replace",
                    io::Error::new(io::ErrorKind::PermissionDenied, "injected"),
                ))
            },
        );
        assert!(result.is_err());
        assert_eq!(fs::read(&path).unwrap(), b"[1]");
    }

    #[test]
    fn publication_preserves_existing_destination_and_staged_data() {
        let directory = tempfile::tempdir().unwrap();
        let repository = MetadataRepository::<u32>::new(directory.path().join("store.json"));
        let staging = directory.path().join("staging");
        let destination = directory.path().join("published");
        fs::create_dir_all(&staging).unwrap();
        fs::create_dir_all(&destination).unwrap();
        fs::write(destination.join("content"), b"old").unwrap();
        fs::write(staging.join("content"), b"new").unwrap();
        assert!(repository
            .publish(&staging, &destination, 1, |_, _| Ok(()))
            .is_err());
        assert_eq!(fs::read(destination.join("content")).unwrap(), b"old");
        assert_eq!(fs::read(staging.join("content")).unwrap(), b"new");
        assert!(repository.load().unwrap().is_empty());
    }

    #[test]
    fn load_caches_records_and_invalidates_on_update_or_external_write() {
        let directory = tempfile::tempdir().unwrap();
        let path = directory.path().join("store.json");
        let repository = MetadataRepository::<u32>::new(path.clone());

        assert!(repository.load().unwrap().is_empty());
        repository
            .update(|records| {
                records.push(10);
                Ok(())
            })
            .unwrap();
        assert_eq!(repository.load().unwrap(), vec![10]);

        fs::write(&path, b"[10,20,30]").unwrap();
        assert_eq!(repository.load().unwrap(), vec![10, 20, 30]);
    }
}
