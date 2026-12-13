use std::io;
use std::path::PathBuf;

use thiserror::Error;

use super::journal::JournalValidationError;
use super::models::TrustValidationError;
use crate::identity::{IdentityAdapterError, IdentityKeyError, IdentityVaultError};
use crate::ids::PeerId;

/// Errors returned by [`super::TrustStore`] load, recovery, and mutation operations.
#[derive(Debug, Error)]
pub enum TrustStoreError {
    #[error("failed to {operation} remote trust file at {}: {source}", path.display())]
    Io {
        operation: &'static str,
        path: PathBuf,
        #[source]
        source: io::Error,
    },
    #[error("remote trust file at {} is corrupt: {source}", path.display())]
    CorruptTrustFile {
        path: PathBuf,
        #[source]
        source: serde_json::Error,
    },
    #[error("remote deny journal at {} is corrupt: {source}", path.display())]
    CorruptDenyJournal {
        path: PathBuf,
        #[source]
        source: serde_json::Error,
    },
    #[error(
        "remote trust file at {} uses unsupported schema version {found} (supported: {supported})",
        path.display()
    )]
    UnsupportedTrustSchemaVersion {
        path: PathBuf,
        found: u32,
        supported: u32,
    },
    #[error(
        "remote deny journal at {} uses unsupported schema version {found} (supported: {supported})",
        path.display()
    )]
    UnsupportedJournalSchemaVersion {
        path: PathBuf,
        found: u32,
        supported: u32,
    },
    #[error("remote trust file at {} failed validation: {source}", path.display())]
    InvalidTrustState {
        path: PathBuf,
        #[source]
        source: TrustValidationError,
    },
    #[error("remote deny journal at {} failed validation: {source}", path.display())]
    InvalidDenyJournal {
        path: PathBuf,
        #[source]
        source: JournalValidationError,
    },
    #[error(
        "remote trust file at {} is missing while pending deny journal {} exists",
        trust_path.display(),
        journal_path.display()
    )]
    MissingTrustWithPendingJournal {
        trust_path: PathBuf,
        journal_path: PathBuf,
    },
    #[error(
        "failed to persist revocation marker ({operation}) at {}; inbound remote access must stop immediately and requires explicit local re-enablement after restart: {source}",
        path.display()
    )]
    RevocationUnpersisted {
        operation: &'static str,
        path: PathBuf,
        #[source]
        source: io::Error,
    },
    #[error(
        "inbound remote access is halted because a previous revocation could not be durably persisted; restart and explicitly re-enable after resolving storage"
    )]
    InboundAccessHalted,
    #[error("failed to serialize remote trust persistence payload: {0}")]
    Encode(#[from] serde_json::Error),
    #[error(transparent)]
    Validation(#[from] TrustValidationError),
    #[error("paired peer {0} was not found in remote trust store")]
    PeerNotFound(PeerId),
    #[error("local device identity must be bound before registering or modifying peers")]
    LocalIdentityNotBound,
    #[error("bound local peer ID mismatch (expected {expected}, got {actual})")]
    LocalPeerIdMismatch { expected: PeerId, actual: PeerId },
    #[error("local device peer ID cannot be paired with itself")]
    SelfPeerNotAllowed,
    #[error("remote trust store lock poisoned")]
    LockPoisoned,
}

/// Errors returned by [`super::RemoteTrustCoordinator`] when combining identity vault and trust store.
#[derive(Debug, Error)]
pub enum CoordinatorError {
    #[error(transparent)]
    Trust(#[from] TrustStoreError),
    #[error(transparent)]
    Vault(#[from] IdentityVaultError),
    #[error(transparent)]
    Key(#[from] IdentityKeyError),
    #[error(
        "existing remote trust expects local peer ID {expected_local_peer_id}, but the identity key is missing from the secure vault; reset trust and re-pair"
    )]
    MissingKeyWithExistingTrust { expected_local_peer_id: PeerId },
    #[error(
        "local identity key mismatch (trust expects {expected}, vault derived {actual}); remote access is disabled until explicit reset and re-pairing"
    )]
    KeyMismatch { expected: PeerId, actual: PeerId },
    #[error("remote identity coordinator lock poisoned")]
    LockPoisoned,
}

impl From<IdentityAdapterError> for CoordinatorError {
    fn from(err: IdentityAdapterError) -> Self {
        match err {
            IdentityAdapterError::Vault(vault) => Self::Vault(vault),
            IdentityAdapterError::Key(key) => Self::Key(key),
        }
    }
}
