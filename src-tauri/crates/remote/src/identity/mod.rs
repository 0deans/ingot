//! Platform device identity seed vault adapter and key-derivation boundary.
//!
//! Keeps secret 32-byte Ed25519 seeds in the OS credential vault under dedicated
//! remote service/entry names (`ingot-remote-device-identity-v1` / `device-seed-v1`),
//! separate from trust metadata stored on disk.

pub mod android_keystore;
pub mod error;
pub mod seed;
pub mod vault;

pub use android_keystore::{
    classify_android_keystore_error, AndroidKeystoreExceptionKind, VAULT_ACCESS_DENIED_TOKEN,
    VAULT_CORRUPT_TOKEN, VAULT_LOCKED_TOKEN, VAULT_UNAVAILABLE_TOKEN,
};

pub use error::{
    map_keyring_error, IdentityAdapterError, IdentityKeyError, IdentityVaultError, IoErrorCategory,
    VaultOperation,
};
pub use seed::{DeviceSeed, SeedFormatError, SEED_BYTE_LEN, SEED_HEX_LEN};
pub use vault::{
    is_os_vault_supported, ExpectedTrustIdentity, IdentityLoadOutcome, IdentitySecretStore,
    IdentityVaultAdapter, LocalIdentityStatus, OsIdentitySecretStore, TrustPresence,
    REMOTE_IDENTITY_ENTRY, REMOTE_IDENTITY_SERVICE,
};

use std::fmt::Write as _;

use crate::ids::{PeerId, PeerIdError};

/// Converts an authenticated 32-byte iroh [`iroh::EndpointId`] into a validated [`PeerId`].
pub fn endpoint_id_to_peer_id(id: iroh::EndpointId) -> Result<PeerId, PeerIdError> {
    let bytes = id.as_bytes();
    let mut hex = String::with_capacity(PeerId::HEX_LEN);
    for byte in bytes {
        let _ = write!(&mut hex, "{byte:02x}");
    }
    PeerId::new(hex)
}

/// Cryptographic key-generation and [`PeerId`] derivation boundary.
///
/// Allows B2 trust/identity verification to remain independent of transport crate
/// internals while binding directly to `iroh::SecretKey`.
pub trait IdentityKeyProvider: Send + Sync {
    fn generate_seed(&self) -> Result<DeviceSeed, IdentityKeyError>;
    fn derive_peer_id(&self, seed: &DeviceSeed) -> Result<PeerId, IdentityKeyError>;
}

/// `iroh 1.7.0` key provider using `iroh::SecretKey` for CSPRNG seed generation and
/// Ed25519 public endpoint ID derivation.
#[derive(Debug, Default, Clone, Copy)]
pub struct IrohIdentityKeyProvider;

impl IdentityKeyProvider for IrohIdentityKeyProvider {
    fn generate_seed(&self) -> Result<DeviceSeed, IdentityKeyError> {
        let secret = iroh::SecretKey::generate();
        let mut bytes = secret.to_bytes();
        let seed = DeviceSeed::from_bytes(bytes);
        bytes.fill(0);
        std::hint::black_box(&mut bytes);
        Ok(seed)
    }

    fn derive_peer_id(&self, seed: &DeviceSeed) -> Result<PeerId, IdentityKeyError> {
        let secret = iroh::SecretKey::from_bytes(seed.as_bytes());
        let peer_id = endpoint_id_to_peer_id(secret.public())?;
        Ok(peer_id)
    }
}
