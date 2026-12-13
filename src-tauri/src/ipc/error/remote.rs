use ingot_remote::{
    AuditError, ControlClientError, ControlPolicyError, CoordinatorError, CustomRelayError,
    DenyReason, HostUnavailableReason, IdentityKeyError, IdentityVaultError, InvitationParseError,
    OperationError, PairingError, RemoteError, RemoteWireError, TransportError, TrustStoreError,
    TrustValidationError,
};

use crate::app::remote::RemoteControlError;

use super::ApiError;

impl From<HostUnavailableReason> for ApiError {
    fn from(reason: HostUnavailableReason) -> Self {
        match reason {
            HostUnavailableReason::ConnectivityModeGated { .. }
            | HostUnavailableReason::UnsupportedPlatform => Self::conflict(reason.to_string()),
            HostUnavailableReason::VaultLocked
            | HostUnavailableReason::VaultUnavailable
            | HostUnavailableReason::EndpointBindFailed => {
                Self::provider_unavailable(reason.to_string())
            }
            HostUnavailableReason::MissingIdentityWithExistingTrust
            | HostUnavailableReason::IdentityKeyMismatch
            | HostUnavailableReason::TrustStoreCorruptOrUnavailable
            | HostUnavailableReason::InboundAccessHalted => {
                Self::storage_failure(reason.to_string())
            }
        }
    }
}

impl From<IdentityVaultError> for ApiError {
    fn from(error: IdentityVaultError) -> Self {
        match error {
            IdentityVaultError::Locked { .. }
            | IdentityVaultError::UnsupportedPlatform { .. }
            | IdentityVaultError::Io { .. } => Self::provider_unavailable(error.to_string()),
            IdentityVaultError::CorruptVaultData { .. }
            | IdentityVaultError::InvalidSeedFormat { .. }
            | IdentityVaultError::InvalidTarget(_) => Self::storage_failure(error.to_string()),
        }
    }
}

impl From<TrustStoreError> for ApiError {
    fn from(error: TrustStoreError) -> Self {
        match error {
            TrustStoreError::PeerNotFound(_) => Self::not_found(error.to_string()),
            TrustStoreError::SelfPeerNotAllowed | TrustStoreError::LocalIdentityNotBound => {
                Self::invalid_input(error.to_string())
            }
            TrustStoreError::Validation(
                TrustValidationError::InvalidPeerAddress
                | TrustValidationError::TooManyPeerAddresses { .. }
                | TrustValidationError::InvalidDisplayName
                | TrustValidationError::InvalidPendingAttemptId,
            ) => Self::invalid_input(error.to_string()),
            TrustStoreError::Io { .. }
            | TrustStoreError::CorruptTrustFile { .. }
            | TrustStoreError::CorruptDenyJournal { .. }
            | TrustStoreError::UnsupportedTrustSchemaVersion { .. }
            | TrustStoreError::UnsupportedJournalSchemaVersion { .. }
            | TrustStoreError::InvalidTrustState { .. }
            | TrustStoreError::InvalidDenyJournal { .. }
            | TrustStoreError::MissingTrustWithPendingJournal { .. }
            | TrustStoreError::RevocationUnpersisted { .. }
            | TrustStoreError::InboundAccessHalted
            | TrustStoreError::Encode(_)
            | TrustStoreError::Validation(_)
            | TrustStoreError::LocalPeerIdMismatch { .. } => {
                Self::storage_failure(error.to_string())
            }
            TrustStoreError::LockPoisoned => Self::internal(error.to_string()),
        }
    }
}

impl From<CoordinatorError> for ApiError {
    fn from(error: CoordinatorError) -> Self {
        match error {
            CoordinatorError::Trust(err) => Self::from(err),
            CoordinatorError::Vault(err) => Self::from(err),
            CoordinatorError::Key(IdentityKeyError::Generation(_)) => {
                Self::provider_unavailable(error.to_string())
            }
            CoordinatorError::Key(IdentityKeyError::InvalidDerivedPeerId(_))
            | CoordinatorError::MissingKeyWithExistingTrust { .. }
            | CoordinatorError::KeyMismatch { .. } => Self::storage_failure(error.to_string()),
            CoordinatorError::LockPoisoned => Self::internal(error.to_string()),
        }
    }
}

impl From<TransportError> for ApiError {
    fn from(error: TransportError) -> Self {
        match error {
            TransportError::ModeGated(_)
            | TransportError::UnsupportedPlatform
            | TransportError::DisallowedLanAddress(_) => Self::conflict(error.to_string()),
            TransportError::InvalidBindAddr(_) => Self::invalid_input(error.to_string()),
            TransportError::PeerIdentityMismatch { .. } => Self::unauthorized(error.to_string()),
            TransportError::BindFailed(_)
            | TransportError::OfflineIsolationFailed(_)
            | TransportError::HandshakeFailed(_)
            | TransportError::ConnectFailed(_)
            | TransportError::StreamOpenFailed(_)
            | TransportError::StreamAcceptFailed(_)
            | TransportError::StreamClosed
            | TransportError::KeyingMaterialExportFailed(_)
            | TransportError::Timeout(_) => Self::provider_unavailable(error.to_string()),
        }
    }
}

impl From<RemoteError> for ApiError {
    fn from(error: RemoteError) -> Self {
        match error {
            RemoteError::HostUnavailable(reason) => Self::from(reason),
            RemoteError::OperationCancelled => Self::cancelled(error.to_string()),
            RemoteError::InvalidCustomRelay(err) => Self::from(err),
            RemoteError::Coordinator(err) => Self::from(err),
            RemoteError::Trust(err) => Self::from(err),
            RemoteError::Transport(err) => Self::from(err),
            RemoteError::UnsupportedAlpn(_) | RemoteError::Framing(_) => {
                Self::invalid_input(error.to_string())
            }
            RemoteError::UnknownPeer(_) | RemoteError::SessionNotFound(_) => {
                Self::not_found(error.to_string())
            }
            RemoteError::TaskJoin(_) | RemoteError::LockPoisoned => {
                Self::internal(error.to_string())
            }
        }
    }
}

impl From<CustomRelayError> for ApiError {
    fn from(error: CustomRelayError) -> Self {
        Self::invalid_input(error.to_string())
    }
}

impl From<InvitationParseError> for ApiError {
    fn from(error: InvitationParseError) -> Self {
        Self::invalid_input(error.to_string())
    }
}

impl From<PairingError> for ApiError {
    fn from(error: PairingError) -> Self {
        match error {
            PairingError::InvalidInvitation(err) => Self::from(err),
            PairingError::UnsupportedProtocolVersion(_)
            | PairingError::SasMismatch
            | PairingError::SelfPairingNotAllowed => Self::invalid_input(error.to_string()),
            PairingError::Cancelled => Self::cancelled(error.to_string()),
            PairingError::Expired
            | PairingError::AlreadyReserved
            | PairingError::InvalidState(_) => Self::conflict(error.to_string()),
            PairingError::AuthenticationFailed | PairingError::WrongPeer { .. } => {
                Self::unauthorized(error.to_string())
            }
            PairingError::AttemptNotFound => Self::not_found(error.to_string()),
            PairingError::RateLimited { .. } => Self::provider_unavailable(error.to_string()),
            PairingError::ProtocolViolation(_)
            | PairingError::PeerRejected(_)
            | PairingError::Framing(_) => Self::provider_unavailable(error.to_string()),
            PairingError::Trust(err) => Self::from(err),
            PairingError::Coordinator(err) => Self::from(err),
            PairingError::Transport(err) => Self::from(err),
            PairingError::Crypto(_) | PairingError::LockPoisoned | PairingError::TaskJoin(_) => {
                Self::internal(error.to_string())
            }
        }
    }
}

impl From<RemoteWireError> for ApiError {
    fn from(error: RemoteWireError) -> Self {
        match error {
            RemoteWireError::InvalidInput => Self::invalid_input(error.to_string()),
            RemoteWireError::Unavailable => Self::not_found(error.to_string()),
            RemoteWireError::Denied => Self::unauthorized(error.to_string()),
            RemoteWireError::IncompatibleVersion
            | RemoteWireError::Unsupported
            | RemoteWireError::Busy => Self::conflict(error.to_string()),
            RemoteWireError::RateLimited { .. }
            | RemoteWireError::Disconnected
            | RemoteWireError::Timeout => Self::provider_unavailable(error.to_string()),
            RemoteWireError::StorageFailure => Self::storage_failure(error.to_string()),
            RemoteWireError::UncertainOutcome => Self::incomplete_recovery(error.to_string()),
        }
    }
}

impl From<ControlClientError> for ApiError {
    fn from(error: ControlClientError) -> Self {
        match error {
            ControlClientError::Transport(err) => Self::from(err),
            ControlClientError::Remote(wire) => Self::from(wire),
            ControlClientError::Framing(_)
            | ControlClientError::ProtocolViolation(_)
            | ControlClientError::Timeout => Self::provider_unavailable(error.to_string()),
        }
    }
}

impl From<RemoteControlError> for ApiError {
    fn from(error: RemoteControlError) -> Self {
        match error {
            RemoteControlError::Remote(err) => Self::from(err),
            RemoteControlError::Control(err) => Self::from(err),
            RemoteControlError::SessionNotFound(_) => Self::not_found(error.to_string()),
            RemoteControlError::SessionDisconnected(_) => {
                Self::provider_unavailable(error.to_string())
            }
            RemoteControlError::OperationIdentityExpired => Self::conflict(error.to_string()),
            RemoteControlError::OperationIndexFull
            | RemoteControlError::OperationIndexUnavailable(_) => Self::internal(error.to_string()),
            RemoteControlError::LockPoisoned => Self::internal(error.to_string()),
        }
    }
}

impl From<AuditError> for ApiError {
    fn from(error: AuditError) -> Self {
        match error {
            AuditError::InvalidCursor
            | AuditError::InvalidPageLimit { .. }
            | AuditError::InvalidConfig(_) => Self::invalid_input(error.to_string()),
            AuditError::Io { .. }
            | AuditError::CorruptAuditFile { .. }
            | AuditError::UnsupportedSchemaVersion { .. }
            | AuditError::InvalidAuditState { .. }
            | AuditError::Encode(_)
            | AuditError::Validation(_) => Self::storage_failure(error.to_string()),
            AuditError::LockPoisoned => Self::internal(error.to_string()),
        }
    }
}

impl From<OperationError> for ApiError {
    fn from(error: OperationError) -> Self {
        match error {
            OperationError::InvalidOperationId(_)
            | OperationError::InvalidMutation(_)
            | OperationError::InvalidInput(_)
            | OperationError::PayloadMismatch
            | OperationError::Expired => Self::invalid_input(error.to_string()),
            OperationError::Unavailable | OperationError::OperationNotFound => {
                Self::not_found(error.to_string())
            }
            OperationError::OperationNotUncertain => Self::conflict(error.to_string()),
            OperationError::Cancelled => Self::cancelled(error.to_string()),
            OperationError::Denied(reason) => match reason {
                DenyReason::HostDisabled | DenyReason::UnknownPeer | DenyReason::Unavailable => {
                    Self::not_found(error.to_string())
                }
                DenyReason::Unsupported => Self::conflict(error.to_string()),
                DenyReason::InsufficientGrant => Self::unauthorized(error.to_string()),
            },
            OperationError::RateLimited { .. } => Self::provider_unavailable(error.to_string()),
            OperationError::UncertainOutcome
            | OperationError::MutationsBlockedUncertainOutcome { .. } => {
                Self::incomplete_recovery(error.to_string())
            }
            OperationError::Audit(err) => Self::from(err),
            OperationError::PolicyFailure(ControlPolicyError::InboundHalted) => {
                Self::not_found(error.to_string())
            }
            OperationError::PolicyFailure(ControlPolicyError::StorageFailure)
            | OperationError::Store(_) => Self::storage_failure(error.to_string()),
            OperationError::LockPoisoned => Self::internal(error.to_string()),
        }
    }
}
