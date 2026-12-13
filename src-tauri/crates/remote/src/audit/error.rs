use std::io;
use std::path::PathBuf;

use thiserror::Error;

/// Validation failures for persisted or queried audit structures.
#[derive(Debug, Clone, PartialEq, Eq, Error)]
pub enum AuditValidationError {
    #[error("audit schema version {0} is invalid")]
    InvalidSchemaVersion(u32),
    #[error("audit schema version {found} is newer than supported version {supported}")]
    UnsupportedSchemaVersion { found: u32, supported: u32 },
    #[error("audit entry ID must be greater than zero")]
    ZeroEntryId,
    #[error("audit entries are not strictly ordered by increasing ID")]
    NonMonotonicEntryIds,
    #[error("audit next_entry_id is behind retained entry IDs")]
    NextEntryIdBehindEntries,
    #[error("audit entry repeat_count must be at least 1")]
    ZeroRepeatCount,
    #[error("audit entry last_seen_unix_ms cannot precede timestamp_unix_ms")]
    InvalidTimestampOrder,
    #[error("audit entries exceed configured retention limit")]
    ExceedsMaxEntries,
}

/// Errors returned by [`super::AuditLog`] persistence and query operations.
#[derive(Debug, Error)]
pub enum AuditError {
    #[error("failed to {operation} remote audit log at {}: {source}", path.display())]
    Io {
        operation: &'static str,
        path: PathBuf,
        #[source]
        source: io::Error,
    },
    #[error("remote audit log at {} is corrupt: {source}", path.display())]
    CorruptAuditFile {
        path: PathBuf,
        #[source]
        source: serde_json::Error,
    },
    #[error(
        "remote audit log at {} uses unsupported schema version {found} (supported: {supported})",
        path.display()
    )]
    UnsupportedSchemaVersion {
        path: PathBuf,
        found: u32,
        supported: u32,
    },
    #[error("remote audit log at {} failed validation: {source}", path.display())]
    InvalidAuditState {
        path: PathBuf,
        #[source]
        source: AuditValidationError,
    },
    #[error("invalid audit cursor")]
    InvalidCursor,
    #[error("invalid audit page limit {limit} (allowed: 1..={max})")]
    InvalidPageLimit { limit: u16, max: u16 },
    #[error("audit configuration is invalid: {0}")]
    InvalidConfig(&'static str),
    #[error("failed to serialize remote audit payload: {0}")]
    Encode(#[from] serde_json::Error),
    #[error(transparent)]
    Validation(#[from] AuditValidationError),
    #[error("remote audit log lock poisoned")]
    LockPoisoned,
}
