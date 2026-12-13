#[cfg(not(target_os = "android"))]
use std::sync::Mutex;

#[cfg(not(target_os = "android"))]
use super::error::{map_keyring_error, IoErrorCategory, VaultOperation};
use super::error::{IdentityAdapterError, IdentityVaultError};
use super::seed::{DeviceSeed, ZeroizingSecret};
use super::IdentityKeyProvider;
use crate::ids::PeerId;

/// Distinct OS keyring service name for remote device identity seeds.
///
/// Kept separate from account credentials (`ingot-launcher` and
/// `ingot-launcher-secret-chunks-v1`) so remote identity resets and account
/// credential rotations never collide.
pub const REMOTE_IDENTITY_SERVICE: &str = "ingot-remote-device-identity-v1";

/// Default keyring entry name for the local device's 32-byte Ed25519 seed.
pub const REMOTE_IDENTITY_ENTRY: &str = "device-seed-v1";

#[cfg(not(target_os = "android"))]
static OS_VAULT_LOCK: Mutex<()> = Mutex::new(());

/// Returns `true` when the built-in OS vault backend is supported on the current target.
pub const fn is_os_vault_supported() -> bool {
    true
}

/// Whether persisted trust state already expects an established local device identity.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum TrustPresence {
    NoExistingTrust,
    HasExistingTrust,
}

/// Expected identity binding read from persisted trust metadata.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum ExpectedTrustIdentity {
    NoExistingTrust,
    ExistingTrust { expected_local_peer_id: PeerId },
}

/// Outcome of loading the local device identity seed for a given trust state.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum IdentityLoadOutcome {
    /// Vault has no seed and no prior trust exists; caller may generate a key on first use.
    FirstUse,
    /// Valid 32-byte seed loaded from secure storage.
    Ready(DeviceSeed),
    /// Vault entry is missing while existing trust expects a paired identity.
    ///
    /// Remote access must remain disabled until the user explicitly resets trust and re-pairs.
    MissingKeyWithExistingTrust,
}

/// Result of verifying the loaded vault seed against persisted trust's expected local [`PeerId`].
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum LocalIdentityStatus {
    /// Vault has no seed and trust metadata has no existing identity or pairings.
    FirstUse,
    /// Seed loaded and verified against `expected_local_peer_id` (or no trust exists yet).
    Ready {
        seed: DeviceSeed,
        local_peer_id: PeerId,
    },
    /// Trust exists on disk, but the OS vault no longer has the corresponding device seed.
    MissingKeyWithExistingTrust { expected_local_peer_id: PeerId },
    /// Vault seed derives a different [`PeerId`] than persisted trust expects.
    KeyMismatch { expected: PeerId, actual: PeerId },
}

/// Low-level secret storage boundary mirroring `CredentialStore` in `ingot-accounts`.
pub trait IdentitySecretStore: Send + Sync {
    fn read(&self, service: &str, entry: &str) -> Result<Option<String>, IdentityVaultError>;
    fn write(&self, service: &str, entry: &str, secret: &str) -> Result<(), IdentityVaultError>;
    fn delete(&self, service: &str, entry: &str) -> Result<(), IdentityVaultError>;
}

/// Native OS secret store backed by `keyring::Entry` on desktop targets and
/// Android Keystore-wrapped storage (`RemoteIdentityKeystore`) on Android.
#[derive(Debug, Default, Clone, Copy)]
pub struct OsIdentitySecretStore;

#[cfg(not(target_os = "android"))]
impl OsIdentitySecretStore {
    fn entry(
        operation: VaultOperation,
        service: &str,
        entry: &str,
    ) -> Result<keyring::Entry, IdentityVaultError> {
        keyring::Entry::new(service, entry).map_err(|err| map_keyring_error(operation, err))
    }
}

#[cfg(not(target_os = "android"))]
impl IdentitySecretStore for OsIdentitySecretStore {
    fn read(&self, service: &str, entry: &str) -> Result<Option<String>, IdentityVaultError> {
        let _guard = OS_VAULT_LOCK.lock().map_err(|_| IdentityVaultError::Io {
            operation: VaultOperation::Read,
            category: IoErrorCategory::LockPoisoned,
        })?;
        let handle = Self::entry(VaultOperation::Read, service, entry)?;
        match handle.get_password() {
            Ok(secret) => Ok(Some(secret)),
            Err(keyring::Error::NoEntry) => Ok(None),
            Err(err) => Err(map_keyring_error(VaultOperation::Read, err)),
        }
    }

    fn write(&self, service: &str, entry: &str, secret: &str) -> Result<(), IdentityVaultError> {
        let _guard = OS_VAULT_LOCK.lock().map_err(|_| IdentityVaultError::Io {
            operation: VaultOperation::Write,
            category: IoErrorCategory::LockPoisoned,
        })?;
        let handle = Self::entry(VaultOperation::Write, service, entry)?;
        handle
            .set_password(secret)
            .map_err(|err| map_keyring_error(VaultOperation::Write, err))
    }

    fn delete(&self, service: &str, entry: &str) -> Result<(), IdentityVaultError> {
        let _guard = OS_VAULT_LOCK.lock().map_err(|_| IdentityVaultError::Io {
            operation: VaultOperation::Delete,
            category: IoErrorCategory::LockPoisoned,
        })?;
        let handle = Self::entry(VaultOperation::Delete, service, entry)?;
        match handle.delete_credential() {
            Ok(()) | Err(keyring::Error::NoEntry) => Ok(()),
            Err(err) => Err(map_keyring_error(VaultOperation::Delete, err)),
        }
    }
}

#[cfg(target_os = "android")]
impl IdentitySecretStore for OsIdentitySecretStore {
    fn read(&self, service: &str, entry: &str) -> Result<Option<String>, IdentityVaultError> {
        super::android_keystore::read_secret(service, entry)
    }

    fn write(&self, service: &str, entry: &str, secret: &str) -> Result<(), IdentityVaultError> {
        super::android_keystore::write_secret(service, entry, secret)
    }

    fn delete(&self, service: &str, entry: &str) -> Result<(), IdentityVaultError> {
        super::android_keystore::delete_secret(service, entry)
    }
}

/// Scoped vault adapter for reading, writing, and resetting the local device identity seed.
#[derive(Debug, Clone)]
pub struct IdentityVaultAdapter<S> {
    store: S,
    service: String,
    entry: String,
}

impl<S: IdentitySecretStore> IdentityVaultAdapter<S> {
    pub fn new(
        store: S,
        service: impl Into<String>,
        entry: impl Into<String>,
    ) -> Result<Self, IdentityVaultError> {
        let service = service.into();
        let entry = entry.into();
        validate_target_part(&service, true)?;
        validate_target_part(&entry, false)?;
        Ok(Self {
            store,
            service,
            entry,
        })
    }

    pub fn remote_default(store: S) -> Result<Self, IdentityVaultError> {
        Self::new(store, REMOTE_IDENTITY_SERVICE, REMOTE_IDENTITY_ENTRY)
    }

    /// Constructs the default remote identity vault adapter using the compile-time
    /// validated [`REMOTE_IDENTITY_SERVICE`] and [`REMOTE_IDENTITY_ENTRY`] constants.
    pub fn new_remote_default(store: S) -> Self {
        Self {
            store,
            service: REMOTE_IDENTITY_SERVICE.to_owned(),
            entry: REMOTE_IDENTITY_ENTRY.to_owned(),
        }
    }

    pub fn service(&self) -> &str {
        &self.service
    }

    pub fn entry(&self) -> &str {
        &self.entry
    }

    pub fn read_seed(&self) -> Result<Option<DeviceSeed>, IdentityVaultError> {
        let Some(raw) = self.store.read(&self.service, &self.entry)? else {
            return Ok(None);
        };
        let raw_secret = ZeroizingSecret(raw);
        let seed = DeviceSeed::from_hex(raw_secret.as_str())
            .map_err(|source| IdentityVaultError::InvalidSeedFormat { source })?;
        Ok(Some(seed))
    }

    pub fn write_seed(&self, seed: &DeviceSeed) -> Result<(), IdentityVaultError> {
        let hex_secret = seed.to_zeroizing_hex();
        self.store
            .write(&self.service, &self.entry, hex_secret.as_str())
    }

    pub fn delete_seed(&self) -> Result<(), IdentityVaultError> {
        self.store.delete(&self.service, &self.entry)
    }

    pub fn load_identity(
        &self,
        trust: TrustPresence,
    ) -> Result<IdentityLoadOutcome, IdentityVaultError> {
        match self.read_seed()? {
            Some(seed) => Ok(IdentityLoadOutcome::Ready(seed)),
            None => match trust {
                TrustPresence::NoExistingTrust => Ok(IdentityLoadOutcome::FirstUse),
                TrustPresence::HasExistingTrust => {
                    Ok(IdentityLoadOutcome::MissingKeyWithExistingTrust)
                }
            },
        }
    }

    /// Loads the vault seed and verifies its derived [`PeerId`] against persisted trust.
    pub fn load_verified_identity<K: IdentityKeyProvider>(
        &self,
        key_provider: &K,
        expected: ExpectedTrustIdentity,
    ) -> Result<LocalIdentityStatus, IdentityAdapterError> {
        let Some(seed) = self.read_seed()? else {
            return match expected {
                ExpectedTrustIdentity::NoExistingTrust => Ok(LocalIdentityStatus::FirstUse),
                ExpectedTrustIdentity::ExistingTrust {
                    expected_local_peer_id,
                } => Ok(LocalIdentityStatus::MissingKeyWithExistingTrust {
                    expected_local_peer_id,
                }),
            };
        };

        let actual = key_provider.derive_peer_id(&seed)?;
        match expected {
            ExpectedTrustIdentity::NoExistingTrust => Ok(LocalIdentityStatus::Ready {
                seed,
                local_peer_id: actual,
            }),
            ExpectedTrustIdentity::ExistingTrust {
                expected_local_peer_id,
            } => {
                if expected_local_peer_id != actual {
                    return Ok(LocalIdentityStatus::KeyMismatch {
                        expected: expected_local_peer_id,
                        actual,
                    });
                }
                Ok(LocalIdentityStatus::Ready {
                    seed,
                    local_peer_id: actual,
                })
            }
        }
    }

    pub fn reset_identity(&self) -> Result<(), IdentityVaultError> {
        self.delete_seed()
    }
}

fn validate_target_part(value: &str, forbid_dot: bool) -> Result<(), IdentityVaultError> {
    if value.is_empty() {
        return Err(IdentityVaultError::InvalidTarget(
            "service and entry names must not be empty",
        ));
    }
    if value
        .chars()
        .any(|ch| ch.is_control() || ch.is_whitespace() || ch == '\0')
    {
        return Err(IdentityVaultError::InvalidTarget(
            "service and entry names must not contain whitespace or control characters",
        ));
    }
    if forbid_dot && value.contains('.') {
        return Err(IdentityVaultError::InvalidTarget(
            "service name must not contain '.' delimiter",
        ));
    }
    Ok(())
}
