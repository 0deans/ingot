use std::fmt;
use std::str::FromStr;

use serde::{Deserialize, Serialize};
use thiserror::Error;

/// Errors returned when constructing a [`PeerId`] from unvalidated input.
#[derive(Debug, Clone, PartialEq, Eq, Error)]
pub enum PeerIdError {
    #[error("peer ID must be {expected} lowercase hex characters, got {actual}")]
    InvalidLength { expected: usize, actual: usize },
    #[error("peer ID must contain only lowercase ASCII hex characters")]
    InvalidCharacter,
}

/// Errors returned when constructing a [`ServerId`] from unvalidated input.
#[derive(Debug, Clone, PartialEq, Eq, Error)]
pub enum ServerIdError {
    #[error("server ID cannot be empty")]
    Empty,
    #[error("server ID cannot exceed {max} bytes, got {actual}")]
    TooLong { max: usize, actual: usize },
    #[error("server ID cannot be a reserved path segment")]
    ReservedSegment,
    #[error("server ID contains disallowed control, whitespace, or separator characters")]
    InvalidCharacter,
}

/// Authenticated remote peer identifier.
///
/// Represents a 32-byte Ed25519 public key (matching iroh endpoint identity)
/// normalized as 64 lowercase ASCII hex characters so peer comparisons are
/// unambiguous across trust lookups and wire/storage boundaries.
#[derive(Debug, Clone, PartialEq, Eq, PartialOrd, Ord, Hash, Serialize, Deserialize)]
#[serde(try_from = "String", into = "String")]
pub struct PeerId(String);

impl PeerId {
    pub const HEX_LEN: usize = 64;

    /// Validates and constructs a [`PeerId`].
    pub fn new(value: impl Into<String>) -> Result<Self, PeerIdError> {
        let value = value.into();
        validate_peer_id(&value)?;
        Ok(Self(value))
    }

    pub fn as_str(&self) -> &str {
        &self.0
    }
}

impl AsRef<str> for PeerId {
    fn as_ref(&self) -> &str {
        self.as_str()
    }
}

impl fmt::Display for PeerId {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        formatter.write_str(&self.0)
    }
}

impl From<PeerId> for String {
    fn from(peer_id: PeerId) -> Self {
        peer_id.0
    }
}

impl TryFrom<String> for PeerId {
    type Error = PeerIdError;

    fn try_from(value: String) -> Result<Self, Self::Error> {
        Self::new(value)
    }
}

impl TryFrom<&str> for PeerId {
    type Error = PeerIdError;

    fn try_from(value: &str) -> Result<Self, Self::Error> {
        Self::new(value)
    }
}

impl FromStr for PeerId {
    type Err = PeerIdError;

    fn from_str(value: &str) -> Result<Self, Self::Err> {
        Self::new(value)
    }
}

/// Host-local server identifier referenced by remote authorization rules.
///
/// Must be non-empty, at most [`ServerId::MAX_LEN`] UTF-8 bytes, not `"."` or
/// `".."`, and free of control characters, whitespace, and path/command
/// separators (`/`, `\`, `\0`) so IDs remain safe single-segment identifiers.
#[derive(Debug, Clone, PartialEq, Eq, PartialOrd, Ord, Hash, Serialize, Deserialize)]
#[serde(try_from = "String", into = "String")]
pub struct ServerId(String);

impl ServerId {
    pub const MAX_LEN: usize = 128;

    /// Validates and constructs a [`ServerId`].
    pub fn new(value: impl Into<String>) -> Result<Self, ServerIdError> {
        let value = value.into();
        validate_server_id(&value)?;
        Ok(Self(value))
    }

    pub fn as_str(&self) -> &str {
        &self.0
    }
}

impl AsRef<str> for ServerId {
    fn as_ref(&self) -> &str {
        self.as_str()
    }
}

impl fmt::Display for ServerId {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        formatter.write_str(&self.0)
    }
}

impl From<ServerId> for String {
    fn from(server_id: ServerId) -> Self {
        server_id.0
    }
}

impl TryFrom<String> for ServerId {
    type Error = ServerIdError;

    fn try_from(value: String) -> Result<Self, Self::Error> {
        Self::new(value)
    }
}

impl TryFrom<&str> for ServerId {
    type Error = ServerIdError;

    fn try_from(value: &str) -> Result<Self, Self::Error> {
        Self::new(value)
    }
}

impl FromStr for ServerId {
    type Err = ServerIdError;

    fn from_str(value: &str) -> Result<Self, Self::Err> {
        Self::new(value)
    }
}

fn validate_peer_id(value: &str) -> Result<(), PeerIdError> {
    if value.len() != PeerId::HEX_LEN {
        return Err(PeerIdError::InvalidLength {
            expected: PeerId::HEX_LEN,
            actual: value.len(),
        });
    }

    if !value.bytes().all(is_lower_hex_byte) {
        return Err(PeerIdError::InvalidCharacter);
    }

    Ok(())
}

fn is_lower_hex_byte(byte: u8) -> bool {
    matches!(byte, b'0'..=b'9' | b'a'..=b'f')
}

fn validate_server_id(value: &str) -> Result<(), ServerIdError> {
    if value.is_empty() {
        return Err(ServerIdError::Empty);
    }

    if value.len() > ServerId::MAX_LEN {
        return Err(ServerIdError::TooLong {
            max: ServerId::MAX_LEN,
            actual: value.len(),
        });
    }

    if value == "." || value == ".." {
        return Err(ServerIdError::ReservedSegment);
    }

    if value.chars().any(is_disallowed_server_id_char) {
        return Err(ServerIdError::InvalidCharacter);
    }

    Ok(())
}

fn is_disallowed_server_id_char(ch: char) -> bool {
    ch.is_ascii_control()
        || ch.is_control()
        || ch.is_whitespace()
        || matches!(ch, '/' | '\\' | '\0')
}
