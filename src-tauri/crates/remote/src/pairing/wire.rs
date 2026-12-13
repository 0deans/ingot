use std::fmt;

use serde::{Deserialize, Serialize};

use super::invitation::{decode_lower_hex_vec, encode_lower_hex};
use super::PairingError;
use crate::protocol::{read_bounded_frame, write_bounded_frame};
use crate::transport::{RemoteRecvStream, RemoteSendStream};

/// Maximum encoded size of a single `ingot/pair/1` protocol frame (4 KiB).
pub const MAX_PAIRING_FRAME_BYTES: usize = 4 * 1024;

/// 16-byte value serialized as 32 lowercase ASCII hex chars on the wire.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(try_from = "String", into = "String")]
pub struct HexBytes16(pub [u8; 16]);

impl TryFrom<String> for HexBytes16 {
    type Error = &'static str;

    fn try_from(value: String) -> Result<Self, Self::Error> {
        let bytes = decode_lower_hex_vec(&value).map_err(|()| "expected lowercase hex")?;
        let arr: [u8; 16] = bytes
            .try_into()
            .map_err(|_| "expected exactly 16 hex-encoded bytes")?;
        Ok(Self(arr))
    }
}

impl From<HexBytes16> for String {
    fn from(value: HexBytes16) -> Self {
        encode_lower_hex(&value.0)
    }
}

/// 32-byte value serialized as 64 lowercase ASCII hex chars on the wire.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(try_from = "String", into = "String")]
pub struct HexBytes32(pub [u8; 32]);

impl TryFrom<String> for HexBytes32 {
    type Error = &'static str;

    fn try_from(value: String) -> Result<Self, Self::Error> {
        let bytes = decode_lower_hex_vec(&value).map_err(|()| "expected lowercase hex")?;
        let arr: [u8; 32] = bytes
            .try_into()
            .map_err(|_| "expected exactly 32 hex-encoded bytes")?;
        Ok(Self(arr))
    }
}

impl From<HexBytes32> for String {
    fn from(value: HexBytes32) -> Self {
        encode_lower_hex(&value.0)
    }
}

/// Safe typed rejection codes sent over `ingot/pair/1` without exposing internal errors.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum WirePairingErrorCode {
    UnsupportedVersion,
    InvalidMessage,
    RateLimited,
    AuthenticationFailed,
    AlreadyReserved,
    Expired,
    SasMismatch,
    Cancelled,
    InvalidState,
}

impl fmt::Display for WirePairingErrorCode {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        let label = match self {
            Self::UnsupportedVersion => "unsupportedVersion",
            Self::InvalidMessage => "invalidMessage",
            Self::RateLimited => "rateLimited",
            Self::AuthenticationFailed => "authenticationFailed",
            Self::AlreadyReserved => "alreadyReserved",
            Self::Expired => "expired",
            Self::SasMismatch => "sasMismatch",
            Self::Cancelled => "cancelled",
            Self::InvalidState => "invalidState",
        };
        formatter.write_str(label)
    }
}

/// Bounded versioned messages exchanged over `ingot/pair/1`.
///
/// Neither `PeerId`s nor `invitation_secret` ever appear on the wire; peer identities
/// are always taken exclusively from the authenticated mTLS connection.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "type", rename_all = "camelCase", deny_unknown_fields)]
pub enum PairingWireMessage {
    Hello {
        version: u8,
        invitation_id: HexBytes16,
        joiner_nonce: HexBytes32,
        joiner_mac: HexBytes32,
    },
    Challenge {
        version: u8,
        inviter_nonce: HexBytes32,
        inviter_mac: HexBytes32,
    },
    Confirm {
        version: u8,
        confirm_mac: HexBytes32,
    },
    Ack {
        version: u8,
        ack_mac: HexBytes32,
    },
    ResumeAck {
        version: u8,
        attempt_id: String,
        confirm_mac: HexBytes32,
        ack_mac: HexBytes32,
        resume_binding_mac: HexBytes32,
    },
    Error {
        version: u8,
        code: WirePairingErrorCode,
    },
}

impl PairingWireMessage {
    pub const fn version(&self) -> u8 {
        match self {
            Self::Hello { version, .. }
            | Self::Challenge { version, .. }
            | Self::Confirm { version, .. }
            | Self::Ack { version, .. }
            | Self::ResumeAck { version, .. }
            | Self::Error { version, .. } => *version,
        }
    }

    pub fn encode(&self) -> Result<Vec<u8>, PairingError> {
        let bytes =
            serde_json::to_vec(self).map_err(|_| PairingError::ProtocolViolation("encode"))?;
        if bytes.len() > MAX_PAIRING_FRAME_BYTES {
            return Err(PairingError::ProtocolViolation("frame too large"));
        }
        Ok(bytes)
    }

    pub fn decode(bytes: &[u8]) -> Result<Self, PairingError> {
        if bytes.len() > MAX_PAIRING_FRAME_BYTES {
            return Err(PairingError::ProtocolViolation("frame too large"));
        }
        let msg: Self = serde_json::from_slice(bytes)
            .map_err(|_| PairingError::ProtocolViolation("malformed pairing message"))?;
        if msg.version() != super::PAIRING_PROTOCOL_VERSION {
            return Err(PairingError::UnsupportedProtocolVersion(msg.version()));
        }
        Ok(msg)
    }
}

pub(crate) async fn write_pairing_message(
    send: &mut Box<dyn RemoteSendStream>,
    message: &PairingWireMessage,
) -> Result<(), PairingError> {
    let encoded = message.encode()?;
    write_bounded_frame(send, &encoded, MAX_PAIRING_FRAME_BYTES).await?;
    Ok(())
}

pub(crate) async fn read_pairing_message(
    recv: &mut Box<dyn RemoteRecvStream>,
) -> Result<PairingWireMessage, PairingError> {
    let payload = read_bounded_frame(recv, MAX_PAIRING_FRAME_BYTES).await?;
    PairingWireMessage::decode(&payload)
}
