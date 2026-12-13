use std::fmt;

use thiserror::Error;

/// Length of an Ed25519 / iroh `SecretKey` seed in bytes.
pub const SEED_BYTE_LEN: usize = 32;

/// Length of a hex-encoded 32-byte seed in ASCII characters.
pub const SEED_HEX_LEN: usize = SEED_BYTE_LEN * 2;

/// 32-byte Ed25519 device identity seed held in process memory.
///
/// `iroh 1.7.0` requires exportable 32-byte seed material (`SecretKey::from_bytes` /
/// `SecretKey::to_bytes`) rather than an opaque OS hardware signer handle.
/// To preserve the secret exposure boundary:
/// - `Debug` is permanently redacted;
/// - `Display`, `Serialize`, and `Deserialize` are intentionally not implemented;
/// - Drop wipes the backing array.
#[derive(Clone, PartialEq, Eq)]
pub struct DeviceSeed([u8; SEED_BYTE_LEN]);

impl DeviceSeed {
    pub fn from_bytes(bytes: [u8; SEED_BYTE_LEN]) -> Self {
        Self(bytes)
    }

    pub fn as_bytes(&self) -> &[u8; SEED_BYTE_LEN] {
        &self.0
    }

    pub fn from_hex(raw: &str) -> Result<Self, SeedFormatError> {
        let mut bytes = decode_hex_32(raw)?;
        let seed = Self(bytes);
        wipe_bytes(&mut bytes);
        Ok(seed)
    }

    pub(super) fn to_zeroizing_hex(&self) -> ZeroizingSecret {
        ZeroizingSecret(encode_hex_32(&self.0))
    }
}

impl fmt::Debug for DeviceSeed {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        formatter.write_str("DeviceSeed([REDACTED])")
    }
}

impl Drop for DeviceSeed {
    fn drop(&mut self) {
        wipe_bytes(&mut self.0);
    }
}

pub(super) struct ZeroizingSecret(pub(super) String);

impl ZeroizingSecret {
    pub(super) fn as_str(&self) -> &str {
        &self.0
    }
}

impl Drop for ZeroizingSecret {
    fn drop(&mut self) {
        let mut bytes = std::mem::take(&mut self.0).into_bytes();
        wipe_bytes(&mut bytes);
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Error)]
pub enum SeedFormatError {
    #[error("stored seed must be {expected} hex characters, got {actual}")]
    InvalidLength { expected: usize, actual: usize },
    #[error("stored seed must contain only lowercase ASCII hex characters")]
    InvalidHex,
}

fn encode_hex_32(bytes: &[u8; SEED_BYTE_LEN]) -> String {
    const HEX_DIGITS: &[u8; 16] = b"0123456789abcdef";
    let mut out = String::with_capacity(SEED_HEX_LEN);
    for &byte in bytes {
        out.push(char::from(HEX_DIGITS[usize::from(byte >> 4)]));
        out.push(char::from(HEX_DIGITS[usize::from(byte & 0x0f)]));
    }
    out
}

fn decode_hex_32(raw: &str) -> Result<[u8; SEED_BYTE_LEN], SeedFormatError> {
    if raw.len() != SEED_HEX_LEN {
        return Err(SeedFormatError::InvalidLength {
            expected: SEED_HEX_LEN,
            actual: raw.len(),
        });
    }
    let mut out = [0u8; SEED_BYTE_LEN];
    let (pairs, remainder) = raw.as_bytes().as_chunks::<2>();
    if !remainder.is_empty() {
        return Err(SeedFormatError::InvalidHex);
    }
    for (pair, slot) in pairs.iter().zip(out.iter_mut()) {
        let [high_byte, low_byte] = *pair;
        let Some(high) = decode_lower_hex_nibble(high_byte) else {
            wipe_bytes(&mut out);
            return Err(SeedFormatError::InvalidHex);
        };
        let Some(low) = decode_lower_hex_nibble(low_byte) else {
            wipe_bytes(&mut out);
            return Err(SeedFormatError::InvalidHex);
        };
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

fn wipe_bytes(bytes: &mut [u8]) {
    bytes.fill(0);
    std::hint::black_box(bytes);
}
