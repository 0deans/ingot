use std::fmt;

use thiserror::Error;

use super::seed::SeedFormatError;
use crate::ids::PeerIdError;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum VaultOperation {
    Read,
    Write,
    Delete,
}

impl fmt::Display for VaultOperation {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        let label = match self {
            Self::Read => "read",
            Self::Write => "write",
            Self::Delete => "delete",
        };
        formatter.write_str(label)
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum IoErrorCategory {
    PlatformFailure,
    TooLong,
    InvalidParameter,
    AmbiguousEntry,
    UnsupportedOperation,
    LockPoisoned,
    Other,
}

impl fmt::Display for IoErrorCategory {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        let label = match self {
            Self::PlatformFailure => "platform failure",
            Self::TooLong => "entry exceeds platform length limit",
            Self::InvalidParameter => "invalid vault parameter",
            Self::AmbiguousEntry => "ambiguous vault entry",
            Self::UnsupportedOperation => "unsupported vault operation",
            Self::LockPoisoned => "vault mutex poisoned",
            Self::Other => "unexpected vault error",
        };
        formatter.write_str(label)
    }
}

/// Typed errors returned by the remote device identity vault adapter.
///
/// Outer `Display` and `Debug` representations never embed secret bytes or raw
/// backend strings that could carry secret values.
#[derive(Clone, PartialEq, Eq, Error)]
pub enum IdentityVaultError {
    #[error("secure identity vault is locked or inaccessible during {operation}")]
    Locked { operation: VaultOperation },
    #[error("secure identity vault is unsupported on this platform during {operation}")]
    UnsupportedPlatform { operation: VaultOperation },
    #[error("stored identity entry in secure vault is corrupt during {operation}")]
    CorruptVaultData { operation: VaultOperation },
    #[error("stored identity seed format is invalid")]
    InvalidSeedFormat {
        #[source]
        source: SeedFormatError,
    },
    #[error("secure identity vault I/O failed during {operation}: {category}")]
    Io {
        operation: VaultOperation,
        category: IoErrorCategory,
    },
    #[error("invalid vault target: {0}")]
    InvalidTarget(&'static str),
}

impl fmt::Debug for IdentityVaultError {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::Locked { operation } => formatter
                .debug_struct("Locked")
                .field("operation", operation)
                .finish(),
            Self::UnsupportedPlatform { operation } => formatter
                .debug_struct("UnsupportedPlatform")
                .field("operation", operation)
                .finish(),
            Self::CorruptVaultData { operation } => formatter
                .debug_struct("CorruptVaultData")
                .field("operation", operation)
                .finish(),
            Self::InvalidSeedFormat { source } => formatter
                .debug_struct("InvalidSeedFormat")
                .field("source", source)
                .finish(),
            Self::Io {
                operation,
                category,
            } => formatter
                .debug_struct("Io")
                .field("operation", operation)
                .field("category", category)
                .finish(),
            Self::InvalidTarget(reason) => formatter
                .debug_tuple("InvalidTarget")
                .field(reason)
                .finish(),
        }
    }
}

/// Errors returned when generating device key material or deriving a [`crate::PeerId`].
#[derive(Debug, Clone, PartialEq, Eq, Error)]
pub enum IdentityKeyError {
    #[error("failed to generate device identity seed: {0}")]
    Generation(&'static str),
    #[error("failed to derive local peer ID from device identity seed")]
    InvalidDerivedPeerId(#[from] PeerIdError),
}

/// Errors returned when loading and verifying local identity against persisted trust.
#[derive(Debug, Clone, PartialEq, Eq, Error)]
pub enum IdentityAdapterError {
    #[error(transparent)]
    Vault(#[from] IdentityVaultError),
    #[error(transparent)]
    Key(#[from] IdentityKeyError),
}

/// Maps `keyring::Error` into typed, secret-redacted [`IdentityVaultError`] categories.
pub fn map_keyring_error(operation: VaultOperation, err: keyring::Error) -> IdentityVaultError {
    match err {
        keyring::Error::NoStorageAccess(_) | keyring::Error::NoDefaultStore => {
            IdentityVaultError::Locked { operation }
        }
        keyring::Error::Invalid(ref attr, _) if attr == "platform" => {
            IdentityVaultError::UnsupportedPlatform { operation }
        }
        keyring::Error::BadEncoding(_)
        | keyring::Error::BadDataFormat(_, _)
        | keyring::Error::BadStoreFormat(_) => IdentityVaultError::CorruptVaultData { operation },
        keyring::Error::PlatformFailure(_) => IdentityVaultError::Io {
            operation,
            category: IoErrorCategory::PlatformFailure,
        },
        keyring::Error::TooLong(_, _) => IdentityVaultError::Io {
            operation,
            category: IoErrorCategory::TooLong,
        },
        keyring::Error::Invalid(_, _) => IdentityVaultError::Io {
            operation,
            category: IoErrorCategory::InvalidParameter,
        },
        keyring::Error::Ambiguous(_) => IdentityVaultError::Io {
            operation,
            category: IoErrorCategory::AmbiguousEntry,
        },
        keyring::Error::NotSupportedByStore(_) => IdentityVaultError::Io {
            operation,
            category: IoErrorCategory::UnsupportedOperation,
        },
        _ => IdentityVaultError::Io {
            operation,
            category: IoErrorCategory::Other,
        },
    }
}
