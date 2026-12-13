use std::fmt;
use std::str::FromStr;
use std::time::{SystemTime, UNIX_EPOCH};

use ring::hmac;
use ring::rand::{SecureRandom, SystemRandom};
use serde::{Deserialize, Serialize};
use zeroize::Zeroizing;

use super::action::MutationAction;
use super::error::{
    OperationError, OperationIdError, OperationStoreError, OperationValidationError,
};
use crate::ids::{PeerId, ServerId};

const FINGERPRINT_DOMAIN: &[u8] = b"ingot/remote/op-fingerprint/v1";
const TICKET_DOMAIN: &[u8] = b"ingot/remote/op-ticket/v1";

/// Validated client-assigned identifier representing one intended mutation across retries.
///
/// Must be non-empty, at most [`OperationId::MAX_LEN`] ASCII bytes, and contain
/// only ASCII alphanumeric characters, `-`, or `_`.
#[derive(Debug, Clone, PartialEq, Eq, PartialOrd, Ord, Hash, Serialize, Deserialize)]
#[serde(try_from = "String", into = "String")]
pub struct OperationId(String);

impl OperationId {
    pub const MAX_LEN: usize = 128;

    pub fn new(value: impl Into<String>) -> Result<Self, OperationIdError> {
        let value = value.into();
        if value.is_empty() {
            return Err(OperationIdError::Empty);
        }
        if value.len() > Self::MAX_LEN {
            return Err(OperationIdError::TooLong {
                max: Self::MAX_LEN,
                actual: value.len(),
            });
        }
        if !value
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'-' | b'_'))
        {
            return Err(OperationIdError::InvalidCharacter);
        }
        Ok(Self(value))
    }

    pub fn as_str(&self) -> &str {
        &self.0
    }
}

impl AsRef<str> for OperationId {
    fn as_ref(&self) -> &str {
        self.as_str()
    }
}

impl fmt::Display for OperationId {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        formatter.write_str(&self.0)
    }
}

impl From<OperationId> for String {
    fn from(value: OperationId) -> Self {
        value.0
    }
}

impl TryFrom<String> for OperationId {
    type Error = OperationIdError;

    fn try_from(value: String) -> Result<Self, Self::Error> {
        Self::new(value)
    }
}

impl TryFrom<&str> for OperationId {
    type Error = OperationIdError;

    fn try_from(value: &str) -> Result<Self, Self::Error> {
        Self::new(value)
    }
}

impl FromStr for OperationId {
    type Err = OperationIdError;

    fn from_str(value: &str) -> Result<Self, Self::Err> {
        Self::new(value)
    }
}

/// 32-byte host-local secret key used to compute keyed HMAC-SHA256 payload fingerprints.
#[derive(Clone)]
pub struct OperationHmacKey(Zeroizing<[u8; 32]>);

impl fmt::Debug for OperationHmacKey {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        formatter.write_str("OperationHmacKey([REDACTED])")
    }
}

impl OperationHmacKey {
    pub fn from_bytes(bytes: [u8; 32]) -> Self {
        Self(Zeroizing::new(bytes))
    }

    pub fn generate(rng: &dyn OperationRng) -> Result<Self, OperationStoreError> {
        let mut bytes = Zeroizing::new([0u8; 32]);
        rng.fill_bytes(&mut *bytes)?;
        Ok(Self(bytes))
    }

    pub fn as_bytes(&self) -> &[u8; 32] {
        &self.0
    }

    pub fn to_hex(&self) -> Zeroizing<String> {
        Zeroizing::new(encode_lower_hex(&*self.0))
    }

    pub fn from_hex(hex: &str) -> Result<Self, OperationValidationError> {
        let bytes = decode_hex_32(hex).map_err(|()| OperationValidationError::InvalidHmacKey)?;
        Ok(Self(Zeroizing::new(bytes)))
    }
}

/// Keyed HMAC-SHA256 digest binding `(peer_id, server_id, action, arguments)`.
///
/// Persisted instead of raw command text or sensitive arguments.
#[derive(Clone, Copy, Serialize, Deserialize)]
#[serde(try_from = "String", into = "String")]
pub struct PayloadFingerprint([u8; 32]);

impl PayloadFingerprint {
    pub const fn from_bytes(bytes: [u8; 32]) -> Self {
        Self(bytes)
    }

    pub const fn as_bytes(&self) -> &[u8; 32] {
        &self.0
    }

    pub fn to_hex(self) -> String {
        encode_lower_hex(&self.0)
    }
}

impl PartialEq for PayloadFingerprint {
    fn eq(&self, other: &Self) -> bool {
        constant_time_eq_32(&self.0, &other.0)
    }
}

impl Eq for PayloadFingerprint {}

impl fmt::Debug for PayloadFingerprint {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(formatter, "PayloadFingerprint({})", self.to_hex())
    }
}

impl fmt::Display for PayloadFingerprint {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        formatter.write_str(&self.to_hex())
    }
}

impl From<PayloadFingerprint> for String {
    fn from(fp: PayloadFingerprint) -> Self {
        fp.to_hex()
    }
}

impl TryFrom<String> for PayloadFingerprint {
    type Error = &'static str;

    fn try_from(value: String) -> Result<Self, Self::Error> {
        let bytes =
            decode_hex_32(&value).map_err(|()| "invalid 64-char hex payload fingerprint")?;
        Ok(Self(bytes))
    }
}

/// Computes a keyed HMAC-SHA256 payload fingerprint using `ring::hmac`.
pub fn compute_payload_fingerprint(
    key: &OperationHmacKey,
    peer_id: &PeerId,
    server_id: &ServerId,
    action: &MutationAction,
) -> PayloadFingerprint {
    let hmac_key = hmac::Key::new(hmac::HMAC_SHA256, key.as_bytes());
    let mut ctx = hmac::Context::with_key(&hmac_key);
    ctx.update(FINGERPRINT_DOMAIN);
    update_len_prefixed(&mut ctx, peer_id.as_str().as_bytes());
    update_len_prefixed(&mut ctx, server_id.as_str().as_bytes());
    action.write_canonical_bytes(&mut ctx);
    let tag = ctx.sign();
    let mut out = [0u8; 32];
    out.copy_from_slice(tag.as_ref());
    PayloadFingerprint(out)
}

/// Verifies a payload fingerprint in constant time.
pub fn verify_payload_fingerprint(
    expected: &PayloadFingerprint,
    actual: &PayloadFingerprint,
) -> Result<(), OperationError> {
    if constant_time_eq_32(expected.as_bytes(), actual.as_bytes()) {
        Ok(())
    } else {
        Err(OperationError::PayloadMismatch)
    }
}

fn constant_time_eq_32(a: &[u8; 32], b: &[u8; 32]) -> bool {
    let mut diff = 0u8;
    for idx in 0..32 {
        diff |= a[idx] ^ b[idx];
    }
    std::hint::black_box(diff) == 0
}

/// Host-issued expiring operation ticket binding
/// `(peer_id, operation_id, ticket_seq, issued_at, expires_at)` with a keyed HMAC-SHA256 tag.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct OperationTicket {
    pub peer_id: PeerId,
    pub operation_id: OperationId,
    pub ticket_seq: u64,
    pub issued_at_unix_ms: u64,
    pub expires_at_unix_ms: u64,
    pub mac: PayloadFingerprint,
}

impl OperationTicket {
    pub fn issue(
        key: &OperationHmacKey,
        peer_id: PeerId,
        operation_id: OperationId,
        ticket_seq: u64,
        issued_at_unix_ms: u64,
        expires_at_unix_ms: u64,
    ) -> Self {
        let mac = compute_ticket_mac(
            key,
            &peer_id,
            &operation_id,
            ticket_seq,
            issued_at_unix_ms,
            expires_at_unix_ms,
        );
        Self {
            peer_id,
            operation_id,
            ticket_seq,
            issued_at_unix_ms,
            expires_at_unix_ms,
            mac,
        }
    }

    pub fn verify(
        &self,
        key: &OperationHmacKey,
        expected_peer_id: &PeerId,
        expected_operation_id: &OperationId,
    ) -> Result<(), OperationError> {
        if self.ticket_seq == 0 {
            return Err(OperationError::InvalidInput(
                "ticket_seq must be greater than zero",
            ));
        }
        if &self.peer_id != expected_peer_id || &self.operation_id != expected_operation_id {
            return Err(OperationError::InvalidInput("ticket binding mismatch"));
        }
        if self.expires_at_unix_ms < self.issued_at_unix_ms {
            return Err(OperationError::InvalidInput(
                "ticket expiry precedes issuance",
            ));
        }
        let hmac_key = hmac::Key::new(hmac::HMAC_SHA256, key.as_bytes());
        let msg = build_ticket_message(
            &self.peer_id,
            &self.operation_id,
            self.ticket_seq,
            self.issued_at_unix_ms,
            self.expires_at_unix_ms,
        );
        hmac::verify(&hmac_key, &msg, self.mac.as_bytes())
            .map_err(|_| OperationError::InvalidInput("ticket signature verification failed"))
    }
}

pub(super) fn generate_ticket_operation_id(
    ticket_seq: u64,
    rng: &dyn OperationRng,
) -> Result<OperationId, OperationError> {
    let mut random_bytes = [0u8; 8];
    rng.fill_bytes(&mut random_bytes)?;
    let hex = encode_lower_hex(&random_bytes);
    OperationId::new(format!("op-{ticket_seq}-{hex}")).map_err(OperationError::from)
}

fn compute_ticket_mac(
    key: &OperationHmacKey,
    peer_id: &PeerId,
    operation_id: &OperationId,
    ticket_seq: u64,
    issued_at_unix_ms: u64,
    expires_at_unix_ms: u64,
) -> PayloadFingerprint {
    let hmac_key = hmac::Key::new(hmac::HMAC_SHA256, key.as_bytes());
    let msg = build_ticket_message(
        peer_id,
        operation_id,
        ticket_seq,
        issued_at_unix_ms,
        expires_at_unix_ms,
    );
    let tag = hmac::sign(&hmac_key, &msg);
    let mut out = [0u8; 32];
    out.copy_from_slice(tag.as_ref());
    PayloadFingerprint(out)
}

fn build_ticket_message(
    peer_id: &PeerId,
    operation_id: &OperationId,
    ticket_seq: u64,
    issued_at_unix_ms: u64,
    expires_at_unix_ms: u64,
) -> Vec<u8> {
    let peer_bytes = peer_id.as_str().as_bytes();
    let op_bytes = operation_id.as_str().as_bytes();
    let mut msg =
        Vec::with_capacity(TICKET_DOMAIN.len() + 4 + peer_bytes.len() + 4 + op_bytes.len() + 24);
    msg.extend_from_slice(TICKET_DOMAIN);
    let peer_len = u32::try_from(peer_bytes.len()).unwrap_or(u32::MAX);
    msg.extend_from_slice(&peer_len.to_be_bytes());
    msg.extend_from_slice(peer_bytes);
    let op_len = u32::try_from(op_bytes.len()).unwrap_or(u32::MAX);
    msg.extend_from_slice(&op_len.to_be_bytes());
    msg.extend_from_slice(op_bytes);
    msg.extend_from_slice(&ticket_seq.to_be_bytes());
    msg.extend_from_slice(&issued_at_unix_ms.to_be_bytes());
    msg.extend_from_slice(&expires_at_unix_ms.to_be_bytes());
    msg
}

pub(super) fn update_len_prefixed(ctx: &mut hmac::Context, bytes: &[u8]) {
    let len = u32::try_from(bytes.len()).unwrap_or(u32::MAX);
    ctx.update(&len.to_be_bytes());
    ctx.update(bytes);
}

/// Clock abstraction providing UTC timestamps in milliseconds for operation TTLs.
pub trait OperationClock: Send + Sync {
    fn now_unix_ms(&self) -> u64;
}

/// Default production UTC clock backed by `std::time::SystemTime`.
#[derive(Debug, Default, Clone, Copy)]
pub struct SystemOperationClock;

impl OperationClock for SystemOperationClock {
    fn now_unix_ms(&self) -> u64 {
        SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map_or(0, |duration| {
                u64::try_from(duration.as_millis()).unwrap_or(u64::MAX)
            })
    }
}

/// CSPRNG abstraction for generating host-local operation fingerprint keys.
pub trait OperationRng: Send + Sync {
    fn fill_bytes(&self, dest: &mut [u8]) -> Result<(), OperationStoreError>;
}

/// Default production CSPRNG backed by `ring::rand::SystemRandom`.
#[derive(Debug, Clone)]
pub struct SystemOperationRng(SystemRandom);

impl Default for SystemOperationRng {
    fn default() -> Self {
        Self::new()
    }
}

impl SystemOperationRng {
    pub fn new() -> Self {
        Self(SystemRandom::new())
    }
}

impl OperationRng for SystemOperationRng {
    fn fill_bytes(&self, dest: &mut [u8]) -> Result<(), OperationStoreError> {
        self.0
            .fill(dest)
            .map_err(|_| OperationStoreError::RngFailed)
    }
}

fn encode_lower_hex(bytes: &[u8]) -> String {
    const DIGITS: &[u8; 16] = b"0123456789abcdef";
    let mut out = String::with_capacity(bytes.len() * 2);
    for &byte in bytes {
        out.push(char::from(DIGITS[usize::from(byte >> 4)]));
        out.push(char::from(DIGITS[usize::from(byte & 0x0f)]));
    }
    out
}

fn decode_hex_32(hex: &str) -> Result<[u8; 32], ()> {
    let raw = hex.as_bytes();
    if raw.len() != 64 {
        return Err(());
    }
    let mut out = [0u8; 32];
    for (idx, slot) in out.iter_mut().enumerate() {
        let high = decode_lower_hex_nibble(raw[idx * 2]).ok_or(())?;
        let low = decode_lower_hex_nibble(raw[idx * 2 + 1]).ok_or(())?;
        *slot = (high << 4) | low;
    }
    Ok(out)
}

fn decode_lower_hex_nibble(byte: u8) -> Option<u8> {
    match byte {
        b'0'..=b'9' => Some(byte - b'0'),
        b'a'..=b'f' => Some(byte - b'a' + 10),
        _ => None,
    }
}
