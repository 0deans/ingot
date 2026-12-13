use thiserror::Error;

use crate::connectivity::HostUnavailableReason;
use crate::identity::{IdentityKeyError, IdentityVaultError};
use crate::ids::PeerId;
use crate::protocol::{FrameError, UnsupportedAlpnError};
use crate::relay::CustomRelayError;
use crate::transport::TransportError;
use crate::trust_store::{CoordinatorError, TrustStoreError};

/// Typed errors returned by [`super::RemoteManager`] operations.
#[derive(Debug, Error)]
pub enum RemoteError {
    #[error("remote hosting unavailable: {0}")]
    HostUnavailable(HostUnavailableReason),
    #[error("remote operation cancelled before completion")]
    OperationCancelled,
    #[error(transparent)]
    InvalidCustomRelay(#[from] CustomRelayError),
    #[error("peer identity or trust error: {0}")]
    Coordinator(#[from] CoordinatorError),
    #[error("trust store error: {0}")]
    Trust(#[from] TrustStoreError),
    #[error("transport error: {0}")]
    Transport(#[from] TransportError),
    #[error(transparent)]
    UnsupportedAlpn(#[from] UnsupportedAlpnError),
    #[error(transparent)]
    Framing(#[from] FrameError),
    #[error("peer {0} is not paired in trust store")]
    UnknownPeer(PeerId),
    #[error("outbound session {0} was not found")]
    SessionNotFound(super::SessionId),
    #[error("remote background task failed to join: {0}")]
    TaskJoin(#[from] tokio::task::JoinError),
    #[error("remote manager state lock poisoned")]
    LockPoisoned,
}

impl RemoteError {
    pub(super) fn from_coordinator(err: &CoordinatorError) -> HostUnavailableReason {
        match err {
            CoordinatorError::Vault(IdentityVaultError::Locked { .. }) => {
                HostUnavailableReason::VaultLocked
            }
            CoordinatorError::Vault(IdentityVaultError::UnsupportedPlatform { .. }) => {
                HostUnavailableReason::UnsupportedPlatform
            }
            CoordinatorError::Vault(_) | CoordinatorError::Key(IdentityKeyError::Generation(_)) => {
                HostUnavailableReason::VaultUnavailable
            }
            CoordinatorError::Key(IdentityKeyError::InvalidDerivedPeerId(_)) => {
                HostUnavailableReason::IdentityKeyMismatch
            }
            CoordinatorError::MissingKeyWithExistingTrust { .. } => {
                HostUnavailableReason::MissingIdentityWithExistingTrust
            }
            CoordinatorError::KeyMismatch { .. } => HostUnavailableReason::IdentityKeyMismatch,
            CoordinatorError::Trust(TrustStoreError::InboundAccessHalted) => {
                HostUnavailableReason::InboundAccessHalted
            }
            CoordinatorError::Trust(_) | CoordinatorError::LockPoisoned => {
                HostUnavailableReason::TrustStoreCorruptOrUnavailable
            }
        }
    }
}
