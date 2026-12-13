use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::time::{SystemTime, UNIX_EPOCH};

use super::error::{AuditError, AuditValidationError};
use super::models::{
    AuditConfig, AuditCursor, AuditEntry, AuditPage, AuditRecordInput, AuditState,
    DEFAULT_AUDIT_PAGE_LIMIT,
};
use crate::trust_store::{LocalTrustStorage, TrustStorageBackend};

/// Default filename for the bounded local audit log under `remote/`.
pub const AUDIT_FILE_NAME: &str = "audit.json";

/// Clock abstraction providing UTC timestamps in milliseconds for audit entries.
pub trait AuditClock: Send + Sync {
    fn now_unix_ms(&self) -> u64;
}

/// Default production UTC clock backed by `std::time::SystemTime`.
#[derive(Debug, Default, Clone, Copy)]
pub struct SystemAuditClock;

impl AuditClock for SystemAuditClock {
    fn now_unix_ms(&self) -> u64 {
        SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map_or(0, |duration| {
                u64::try_from(duration.as_millis()).unwrap_or(u64::MAX)
            })
    }
}

/// Synchronized, bounded local audit log persisted atomically through [`TrustStorageBackend`].
///
/// All read-modify-write operations run synchronously under `lock` with no `.await`
/// held across the mutex guard.
pub struct AuditLog<B = LocalTrustStorage, C = SystemAuditClock> {
    path: PathBuf,
    backend: B,
    clock: C,
    config: AuditConfig,
    lock: Mutex<()>,
}

impl AuditLog<LocalTrustStorage, SystemAuditClock> {
    pub fn new(path: PathBuf) -> Result<Self, AuditError> {
        Self::with_backend_and_clock(
            path,
            LocalTrustStorage,
            SystemAuditClock,
            AuditConfig::default(),
        )
    }

    pub fn new_default(path: PathBuf) -> Self {
        Self {
            path,
            backend: LocalTrustStorage,
            clock: SystemAuditClock,
            config: AuditConfig::default(),
            lock: Mutex::new(()),
        }
    }
}

impl<B: TrustStorageBackend, C: AuditClock> AuditLog<B, C> {
    pub fn with_backend_and_clock(
        path: PathBuf,
        backend: B,
        clock: C,
        config: AuditConfig,
    ) -> Result<Self, AuditError> {
        config.validate()?;
        Ok(Self {
            path,
            backend,
            clock,
            config,
            lock: Mutex::new(()),
        })
    }

    pub fn path(&self) -> &Path {
        &self.path
    }

    pub fn config(&self) -> AuditConfig {
        self.config
    }

    /// Loads and validates persisted audit state (returning empty state on first use).
    pub fn load(&self) -> Result<AuditState, AuditError> {
        let _guard = self.lock_store()?;
        self.load_unlocked()
    }

    /// Durably appends or aggregates an audit record, failing closed on storage errors.
    pub fn record(&self, input: AuditRecordInput) -> Result<AuditEntry, AuditError> {
        let _guard = self.lock_store()?;
        let mut state = self.load_unlocked()?;
        let now_unix_ms = self.clock.now_unix_ms();
        let entry = state.record_entry(input, now_unix_ms, self.config)?;
        state.validate()?;
        self.write_unlocked(&state)?;
        Ok(entry)
    }

    /// Queries retained audit entries newest-first with optional cursor and page limit.
    pub fn list_entries(
        &self,
        cursor: Option<AuditCursor>,
        limit: Option<u16>,
    ) -> Result<AuditPage, AuditError> {
        let _guard = self.lock_store()?;
        let state = self.load_unlocked()?;
        state.list_page(cursor, limit.unwrap_or(DEFAULT_AUDIT_PAGE_LIMIT))
    }

    fn lock_store(&self) -> Result<std::sync::MutexGuard<'_, ()>, AuditError> {
        self.lock.lock().map_err(|_| AuditError::LockPoisoned)
    }

    fn load_unlocked(&self) -> Result<AuditState, AuditError> {
        let Some(bytes) = self
            .backend
            .read_file(&self.path)
            .map_err(|source| AuditError::Io {
                operation: "read",
                path: self.path.clone(),
                source,
            })?
        else {
            return Ok(AuditState::empty());
        };

        let state: AuditState =
            serde_json::from_slice(&bytes).map_err(|source| AuditError::CorruptAuditFile {
                path: self.path.clone(),
                source,
            })?;

        if let Err(err) = state.validate() {
            return Err(match err {
                AuditValidationError::UnsupportedSchemaVersion { found, supported } => {
                    AuditError::UnsupportedSchemaVersion {
                        path: self.path.clone(),
                        found,
                        supported,
                    }
                }
                other => AuditError::InvalidAuditState {
                    path: self.path.clone(),
                    source: other,
                },
            });
        }

        Ok(state)
    }

    fn write_unlocked(&self, state: &AuditState) -> Result<(), AuditError> {
        let bytes = serde_json::to_vec_pretty(state)?;
        write_atomic_bytes(&self.backend, &self.path, &bytes).map_err(|(operation, source)| {
            AuditError::Io {
                operation,
                path: self.path.clone(),
                source,
            }
        })
    }
}

pub(crate) fn write_atomic_bytes<B: TrustStorageBackend>(
    backend: &B,
    destination: &Path,
    bytes: &[u8],
) -> Result<(), (&'static str, std::io::Error)> {
    let parent = destination
        .parent()
        .filter(|path| !path.as_os_str().is_empty())
        .unwrap_or_else(|| Path::new("."));
    let file_name = destination
        .file_name()
        .and_then(|name| name.to_str())
        .unwrap_or("remote-state");

    backend
        .ensure_dir(parent)
        .map_err(|source| ("create directory for", source))?;
    let mut staged = backend
        .stage_temp(parent, file_name)
        .map_err(|source| ("stage", source))?;
    backend
        .write_staged(&mut staged, bytes)
        .map_err(|source| ("write", source))?;
    backend
        .flush_staged(&mut staged)
        .map_err(|source| ("flush", source))?;
    backend
        .replace_staged(staged, destination)
        .map_err(|source| ("replace", source))?;
    Ok(())
}
