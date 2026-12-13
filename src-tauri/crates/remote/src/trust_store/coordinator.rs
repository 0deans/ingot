use std::sync::Mutex;

use super::error::CoordinatorError;
use super::models::TrustState;
use super::storage::LocalTrustStorage;
use super::{TrustLoadOutcome, TrustStore};
use crate::identity::{
    DeviceSeed, IdentityKeyProvider, IdentitySecretStore, IdentityVaultAdapter, LocalIdentityStatus,
};
use crate::ids::PeerId;

/// Result of inspecting the local identity vault alongside persisted trust metadata.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum IdentityAndTrustStatus {
    /// Clean first use: neither a stored device seed nor prior trust exists.
    FirstUse { trust: TrustState },
    /// Device seed already exists in the vault, while no trust has been persisted yet.
    SeedWithoutTrust {
        seed: DeviceSeed,
        local_peer_id: PeerId,
        trust: TrustState,
    },
    /// Vault seed and persisted `expected_local_peer_id` match and trust is ready.
    Ready {
        seed: DeviceSeed,
        local_peer_id: PeerId,
        trust: TrustState,
    },
    /// Persisted trust exists, but the OS vault has lost the local device seed.
    MissingKeyWithExistingTrust {
        expected_local_peer_id: PeerId,
        trust: TrustState,
    },
    /// Persisted trust expects a different local peer ID than the vault seed derives.
    KeyMismatch {
        expected: PeerId,
        actual: PeerId,
        trust: TrustState,
    },
}

/// Verified local identity and recovered trust state ready for enrollment or hosting.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct VerifiedLocalIdentity {
    pub seed: DeviceSeed,
    pub local_peer_id: PeerId,
    pub trust: TrustState,
}

/// Coordinates [`IdentityVaultAdapter`] and [`TrustStore`] while keeping vault I/O outside
/// [`TrustStore`]'s file lock and never holding a synchronous mutex across `.await`.
pub struct RemoteTrustCoordinator<S, K, B = LocalTrustStorage> {
    vault: IdentityVaultAdapter<S>,
    key_provider: K,
    trust_store: TrustStore<B>,
    op_lock: Mutex<()>,
}

impl<S, K, B> RemoteTrustCoordinator<S, K, B>
where
    S: IdentitySecretStore,
    K: IdentityKeyProvider,
    B: super::storage::TrustStorageBackend,
{
    pub fn new(
        vault: IdentityVaultAdapter<S>,
        key_provider: K,
        trust_store: TrustStore<B>,
    ) -> Self {
        Self {
            vault,
            key_provider,
            trust_store,
            op_lock: Mutex::new(()),
        }
    }

    pub fn trust_store(&self) -> &TrustStore<B> {
        &self.trust_store
    }

    pub fn vault(&self) -> &IdentityVaultAdapter<S> {
        &self.vault
    }

    /// Loads and recovers trust state, then verifies the vault key against `expected_local_peer_id`.
    pub fn load_identity_and_trust(&self) -> Result<IdentityAndTrustStatus, CoordinatorError> {
        let _guard = self
            .op_lock
            .lock()
            .map_err(|_| CoordinatorError::LockPoisoned)?;
        self.load_identity_and_trust_locked()
    }

    /// Ensures a verified local device seed exists (generating one only on first use) and binds
    /// its derived [`PeerId`] into `trust.json`.
    ///
    /// Fails closed on key mismatch or missing key with existing trust; callers must invoke
    /// [`Self::reset_trust_and_identity`] explicitly before re-pairing.
    pub fn ensure_local_identity(&self) -> Result<VerifiedLocalIdentity, CoordinatorError> {
        let _guard = self
            .op_lock
            .lock()
            .map_err(|_| CoordinatorError::LockPoisoned)?;

        match self.load_identity_and_trust_locked()? {
            IdentityAndTrustStatus::FirstUse { .. } => {
                let seed = self.key_provider.generate_seed()?;
                let local_peer_id = self.key_provider.derive_peer_id(&seed)?;
                self.vault.write_seed(&seed)?;
                let trust = self.trust_store.bind_local_peer_id(local_peer_id.clone())?;
                Ok(VerifiedLocalIdentity {
                    seed,
                    local_peer_id,
                    trust,
                })
            }
            IdentityAndTrustStatus::SeedWithoutTrust {
                seed,
                local_peer_id,
                ..
            } => {
                let trust = self.trust_store.bind_local_peer_id(local_peer_id.clone())?;
                Ok(VerifiedLocalIdentity {
                    seed,
                    local_peer_id,
                    trust,
                })
            }
            IdentityAndTrustStatus::Ready {
                seed,
                local_peer_id,
                trust,
            } => Ok(VerifiedLocalIdentity {
                seed,
                local_peer_id,
                trust,
            }),
            IdentityAndTrustStatus::MissingKeyWithExistingTrust {
                expected_local_peer_id,
                ..
            } => Err(CoordinatorError::MissingKeyWithExistingTrust {
                expected_local_peer_id,
            }),
            IdentityAndTrustStatus::KeyMismatch {
                expected, actual, ..
            } => Err(CoordinatorError::KeyMismatch { expected, actual }),
        }
    }

    /// Explicitly resets persisted trust (with write-ahead deny marker) and removes the vault seed.
    ///
    /// Trust is cleared first so an interrupted vault delete cannot leave stale peer grants active.
    pub fn reset_trust_and_identity(&self) -> Result<TrustState, CoordinatorError> {
        let _guard = self
            .op_lock
            .lock()
            .map_err(|_| CoordinatorError::LockPoisoned)?;

        let reset_state = self.trust_store.reset_trust()?;
        self.vault.reset_identity()?;
        Ok(reset_state)
    }

    fn load_identity_and_trust_locked(&self) -> Result<IdentityAndTrustStatus, CoordinatorError> {
        let TrustLoadOutcome {
            is_first_use,
            state: trust,
            ..
        } = self.trust_store.load()?;

        let expected = trust.expected_trust_identity();
        let identity_status = self
            .vault
            .load_verified_identity(&self.key_provider, expected)?;

        match identity_status {
            LocalIdentityStatus::FirstUse => Ok(IdentityAndTrustStatus::FirstUse { trust }),
            LocalIdentityStatus::Ready {
                seed,
                local_peer_id,
            } => {
                if is_first_use || !trust.has_existing_trust() {
                    Ok(IdentityAndTrustStatus::SeedWithoutTrust {
                        seed,
                        local_peer_id,
                        trust,
                    })
                } else {
                    Ok(IdentityAndTrustStatus::Ready {
                        seed,
                        local_peer_id,
                        trust,
                    })
                }
            }
            LocalIdentityStatus::MissingKeyWithExistingTrust {
                expected_local_peer_id,
            } => Ok(IdentityAndTrustStatus::MissingKeyWithExistingTrust {
                expected_local_peer_id,
                trust,
            }),
            LocalIdentityStatus::KeyMismatch { expected, actual } => {
                Ok(IdentityAndTrustStatus::KeyMismatch {
                    expected,
                    actual,
                    trust,
                })
            }
        }
    }
}
