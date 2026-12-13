pub mod crypto;
pub mod handler;
pub mod invitation;
pub mod session;
pub mod wire;

pub use crypto::{
    compute_hello_transcript, compute_joiner_hello_mac, compute_session_transcript,
    decode_peer_id_bytes, derive_session_keys, hkdf_sha256, hkdf_sha256_expand,
    hkdf_sha256_extract, hmac_sha256, hmac_sha256_verify, sha256, verify_joiner_hello_mac,
    DerivedPairingKeys, HelloTranscriptInputs, PairingCryptoError, PairingRole,
};
pub use invitation::{
    InvitationParseError, InvitationSecret, PairingInvitation, INVITATION_ID_BYTES,
    INVITATION_SCHEME, INVITATION_SECRET_GENERATED_BYTES, INVITATION_SECRET_MAX_BYTES,
    INVITATION_SECRET_MIN_BYTES, INVITATION_VERSION_V1, MAX_INVITATION_ADDRS,
    MAX_INVITATION_STRING_LEN,
};
pub use session::{
    PairingAttemptSnapshot, PairingAttemptState, PairingConfig, PairingCoordinator,
    PairingRateLimitConfig, PairingStartResult,
};
pub use wire::{HexBytes16, HexBytes32, PairingWireMessage, WirePairingErrorCode};

use std::sync::OnceLock;
use std::time::{Instant, SystemTime, UNIX_EPOCH};

use ring::rand::{SecureRandom, SystemRandom};
use thiserror::Error;

use crate::ids::PeerId;
use crate::protocol::FrameError;
use crate::transport::{RemoteConnection, TransportError};
use crate::trust_store::{CoordinatorError, TrustStoreError};

/// Wire and transcript protocol version for `ingot/pair/1`.
pub const PAIRING_PROTOCOL_VERSION: u8 = 1;

/// Time-to-live for an open pairing invitation (2 minutes = 120,000 ms).
pub const PAIRING_TTL_MS: u64 = 120_000;

/// RFC 5705 / TLS 1.3 exporter label binding the pairing transcript to the live mTLS session.
pub const PAIRING_EXPORTER_LABEL: &[u8] = b"EXPORTER-ingot/pair/1";

/// Context passed to TLS `export_keying_material` for `ingot/pair/1`.
pub const PAIRING_EXPORTER_CONTEXT: &[u8] = b"";

/// Clock abstraction providing monotonic active deadlines and Unix timestamps for persistence.
pub trait PairingClock: Send + Sync {
    fn now_monotonic_ms(&self) -> u64;
    fn now_unix_ms(&self) -> u64;
}

/// Default production clock backed by `std::time::Instant` and `std::time::SystemTime`.
#[derive(Debug, Default, Clone, Copy)]
pub struct SystemPairingClock;

static MONOTONIC_ANCHOR: OnceLock<Instant> = OnceLock::new();

impl PairingClock for SystemPairingClock {
    fn now_monotonic_ms(&self) -> u64 {
        let anchor = MONOTONIC_ANCHOR.get_or_init(Instant::now);
        u64::try_from(anchor.elapsed().as_millis()).unwrap_or(u64::MAX)
    }

    fn now_unix_ms(&self) -> u64 {
        SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map_or(0, |duration| {
                u64::try_from(duration.as_millis()).unwrap_or(u64::MAX)
            })
    }
}

/// CSPRNG abstraction for pairing IDs, secrets, and nonces.
pub trait PairingRng: Send + Sync {
    fn fill_bytes(&self, dest: &mut [u8]) -> Result<(), PairingError>;
}

/// Default production CSPRNG backed by `ring::rand::SystemRandom`.
#[derive(Debug, Clone)]
pub struct SystemRandomRng(SystemRandom);

impl Default for SystemRandomRng {
    fn default() -> Self {
        Self::new()
    }
}

impl SystemRandomRng {
    pub fn new() -> Self {
        Self(SystemRandom::new())
    }
}

impl PairingRng for SystemRandomRng {
    fn fill_bytes(&self, dest: &mut [u8]) -> Result<(), PairingError> {
        self.0
            .fill(dest)
            .map_err(|_| PairingError::Crypto(PairingCryptoError::RngFailed))
    }
}

/// Exports the 32-byte TLS 1.3 channel binding for an authenticated pairing connection.
pub fn export_pairing_channel_binding(
    connection: &dyn RemoteConnection,
) -> Result<[u8; 32], TransportError> {
    let mut binding = [0u8; 32];
    connection.export_keying_material(
        PAIRING_EXPORTER_LABEL,
        PAIRING_EXPORTER_CONTEXT,
        &mut binding,
    )?;
    Ok(binding)
}

/// Typed errors returned by the B4 pairing protocol and state machine.
#[derive(Debug, Error)]
pub enum PairingError {
    #[error(transparent)]
    InvalidInvitation(#[from] InvitationParseError),
    #[error("unsupported pairing protocol version {0}")]
    UnsupportedProtocolVersion(u8),
    #[error("pairing attempt expired")]
    Expired,
    #[error("pairing attempt cancelled")]
    Cancelled,
    #[error("SAS verification code mismatch")]
    SasMismatch,
    #[error("pairing authentication check failed")]
    AuthenticationFailed,
    #[error("pairing invitation is already reserved by another device")]
    AlreadyReserved,
    #[error("pairing attempts rate-limited; retry after {retry_after_ms} ms")]
    RateLimited { retry_after_ms: u64 },
    #[error("authenticated remote peer mismatch (expected {expected}, got {actual})")]
    WrongPeer { expected: PeerId, actual: PeerId },
    #[error("device cannot pair with its own peer ID")]
    SelfPairingNotAllowed,
    #[error("pairing attempt was not found")]
    AttemptNotFound,
    #[error("invalid pairing state: {0}")]
    InvalidState(&'static str),
    #[error("pairing protocol violation: {0}")]
    ProtocolViolation(&'static str),
    #[error("remote peer rejected pairing: {0}")]
    PeerRejected(WirePairingErrorCode),
    #[error("pairing cryptography error: {0}")]
    Crypto(#[from] PairingCryptoError),
    #[error("trust store error during pairing: {0}")]
    Trust(#[from] TrustStoreError),
    #[error("identity coordinator error during pairing: {0}")]
    Coordinator(#[from] CoordinatorError),
    #[error("transport error during pairing: {0}")]
    Transport(#[from] TransportError),
    #[error("wire frame error during pairing: {0}")]
    Framing(#[from] FrameError),
    #[error("pairing state lock poisoned")]
    LockPoisoned,
    #[error("pairing background task failed: {0}")]
    TaskJoin(#[from] tokio::task::JoinError),
}
