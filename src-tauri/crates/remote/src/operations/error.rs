use std::io;
use std::path::PathBuf;

use thiserror::Error;

use crate::audit::AuditError;
use crate::control::{ControlPolicyError, RemoteWireError};
use crate::policy::DenyReason;

/// Errors returned when constructing an [`super::OperationId`] from unvalidated input.
#[derive(Debug, Clone, PartialEq, Eq, Error)]
pub enum OperationIdError {
    #[error("operation ID cannot be empty")]
    Empty,
    #[error("operation ID cannot exceed {max} bytes, got {actual}")]
    TooLong { max: usize, actual: usize },
    #[error("operation ID contains disallowed characters")]
    InvalidCharacter,
}

/// Errors returned when validating mutation action payloads and targets.
#[derive(Debug, Clone, PartialEq, Eq, Error)]
pub enum MutationValidationError {
    #[error("console command cannot be empty or whitespace-only")]
    EmptyCommand,
    #[error("console command cannot exceed {max} bytes, got {actual}")]
    CommandTooLong { max: usize, actual: usize },
    #[error("console command contains disallowed line breaks or control characters")]
    InvalidCommandCharacters,
    #[error("console command must not start with '/'")]
    LeadingSlashNotAllowed,
    #[error("player target cannot be empty")]
    EmptyPlayerTarget,
    #[error("player target cannot exceed {max} bytes, got {actual}")]
    PlayerTargetTooLong { max: usize, actual: usize },
    #[error("player target contains disallowed whitespace, control, or separator characters")]
    InvalidPlayerTargetCharacters,
    #[error("player target must be a valid username or UUID")]
    InvalidPlayerTargetFormat,
}

/// Validation failures for persisted [`super::OperationStoreState`].
#[derive(Debug, Clone, PartialEq, Eq, Error)]
pub enum OperationValidationError {
    #[error("operations schema version {0} is invalid")]
    InvalidSchemaVersion(u32),
    #[error("operations schema version {found} is newer than supported version {supported}")]
    UnsupportedSchemaVersion { found: u32, supported: u32 },
    #[error("operations HMAC key hex is invalid")]
    InvalidHmacKey,
    #[error("operation record key mismatch")]
    KeyMismatch,
    #[error("operation record expires_at_unix_ms precedes created_at_unix_ms")]
    InvalidExpiryOrder,
    #[error("operation record updated_at_unix_ms precedes created_at_unix_ms")]
    InvalidUpdatedOrder,
    #[error("operation configuration is invalid: {0}")]
    InvalidConfig(&'static str),
}

/// Errors returned by [`super::OperationStore`] persistence and recovery operations.
#[derive(Debug, Error)]
pub enum OperationStoreError {
    #[error("failed to {operation} remote operations file at {}: {source}", path.display())]
    Io {
        operation: &'static str,
        path: PathBuf,
        #[source]
        source: io::Error,
    },
    #[error("remote operations file at {} is corrupt: {source}", path.display())]
    CorruptOperationsFile {
        path: PathBuf,
        #[source]
        source: serde_json::Error,
    },
    #[error(
        "remote operations file at {} uses unsupported schema version {found} (supported: {supported})",
        path.display()
    )]
    UnsupportedSchemaVersion {
        path: PathBuf,
        found: u32,
        supported: u32,
    },
    #[error("remote operations file at {} failed validation: {source}", path.display())]
    InvalidOperationsState {
        path: PathBuf,
        #[source]
        source: OperationValidationError,
    },
    #[error("failed to serialize remote operations payload: {0}")]
    Encode(#[from] serde_json::Error),
    #[error(transparent)]
    Validation(#[from] OperationValidationError),
    #[error("CSPRNG failure while initializing operation fingerprint key")]
    RngFailed,
    #[error("remote operations store lock poisoned")]
    LockPoisoned,
}

/// Typed errors returned by [`super::OperationCoordinator`] and operation lookups.
#[derive(Debug, Error)]
pub enum OperationError {
    #[error(transparent)]
    InvalidOperationId(#[from] OperationIdError),
    #[error(transparent)]
    InvalidMutation(#[from] MutationValidationError),
    #[error("invalid operation request: {0}")]
    InvalidInput(&'static str),
    #[error("operation ID reused with different target, action, or arguments")]
    PayloadMismatch,
    #[error("operation ID or ticket has expired or been evicted")]
    Expired,
    #[error("requested operation or target is unavailable")]
    Unavailable,
    #[error("operation denied: {0:?}")]
    Denied(DenyReason),
    #[error("operation cancelled before dispatch")]
    Cancelled,
    #[error("operation capacity reached; retry later")]
    RateLimited { retry_after_ms: Option<u64> },
    #[error("operation completion could not be durably confirmed")]
    UncertainOutcome,
    #[error(
        "mutations are blocked until {unresolved_count} unresolved operation(s) are reconciled"
    )]
    MutationsBlockedUncertainOutcome { unresolved_count: usize },
    #[error("operation store failure: {0}")]
    Store(#[from] OperationStoreError),
    #[error("audit log failure: {0}")]
    Audit(#[from] AuditError),
    #[error("authorization policy load failed: {0:?}")]
    PolicyFailure(ControlPolicyError),
    #[error("unresolved operation not found")]
    OperationNotFound,
    #[error("operation is not in an unresolved or uncertain state")]
    OperationNotUncertain,
    #[error("operation coordinator lock poisoned")]
    LockPoisoned,
}

impl OperationError {
    /// Maps an internal [`OperationError`] to a safe wire error without leaking internals.
    pub fn to_wire_error(&self) -> RemoteWireError {
        match self {
            Self::InvalidOperationId(_)
            | Self::InvalidMutation(_)
            | Self::InvalidInput(_)
            | Self::PayloadMismatch
            | Self::Expired => RemoteWireError::InvalidInput,
            Self::Unavailable
            | Self::Cancelled
            | Self::OperationNotFound
            | Self::OperationNotUncertain => RemoteWireError::Unavailable,
            Self::Denied(reason) => match reason {
                DenyReason::HostDisabled | DenyReason::UnknownPeer | DenyReason::Unavailable => {
                    RemoteWireError::Unavailable
                }
                DenyReason::Unsupported => RemoteWireError::Unsupported,
                DenyReason::InsufficientGrant => RemoteWireError::Denied,
            },
            Self::RateLimited { retry_after_ms } => RemoteWireError::RateLimited {
                retry_after_ms: *retry_after_ms,
            },
            Self::UncertainOutcome | Self::MutationsBlockedUncertainOutcome { .. } => {
                RemoteWireError::UncertainOutcome
            }
            Self::PolicyFailure(ControlPolicyError::InboundHalted) => RemoteWireError::Unavailable,
            Self::PolicyFailure(ControlPolicyError::StorageFailure)
            | Self::Store(_)
            | Self::Audit(_)
            | Self::LockPoisoned => RemoteWireError::StorageFailure,
        }
    }
}
