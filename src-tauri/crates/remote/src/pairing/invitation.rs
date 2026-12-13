use std::fmt;
use std::net::SocketAddr;

use thiserror::Error;
use zeroize::{Zeroize, ZeroizeOnDrop, Zeroizing};

use crate::ids::PeerId;

/// Prefix identifying an Ingot pairing invitation payload.
pub const INVITATION_SCHEME: &str = "ingot-pair:";

/// Supported invitation payload format version.
pub const INVITATION_VERSION_V1: &str = "v1";

/// Byte length of the pairing invitation identifier.
pub const INVITATION_ID_BYTES: usize = 16;

/// Minimum allowed invitation secret length in bytes (128 bits).
pub const INVITATION_SECRET_MIN_BYTES: usize = 16;

/// Generated invitation secret length in bytes (256 bits).
pub const INVITATION_SECRET_GENERATED_BYTES: usize = 32;

/// Maximum accepted invitation secret length in bytes.
pub const INVITATION_SECRET_MAX_BYTES: usize = 64;

/// Maximum accepted raw invitation string length in bytes.
pub const MAX_INVITATION_STRING_LEN: usize = 2048;

/// Maximum number of direct socket address hints permitted in an invitation.
pub const MAX_INVITATION_ADDRS: usize = 8;

/// Errors returned when validating or parsing a pairing invitation string.
#[derive(Debug, Clone, PartialEq, Eq, Error)]
pub enum InvitationParseError {
    #[error("pairing invitation is empty")]
    Empty,
    #[error("pairing invitation exceeds maximum length of {max} bytes")]
    TooLong { max: usize },
    #[error("pairing invitation contains disallowed control or whitespace characters")]
    DisallowedCharacters,
    #[error("pairing invitation must start with '{INVITATION_SCHEME}'")]
    InvalidScheme,
    #[error("unsupported pairing invitation version '{0}'")]
    UnsupportedVersion(String),
    #[error("pairing invitation is malformed: {0}")]
    Malformed(&'static str),
    #[error("pairing invitation contains disallowed relay or URL field")]
    DisallowedRelayOrUrl,
    #[error("pairing invitation contains unexpected field '{0}'")]
    UnexpectedField(String),
    #[error("pairing invitation contains duplicate field '{0}'")]
    DuplicateField(String),
    #[error("pairing invitation is missing required field '{0}'")]
    MissingField(&'static str),
    #[error("pairing invitation secret must be at least {min} bytes, got {actual}")]
    SecretTooShort { min: usize, actual: usize },
    #[error("pairing invitation secret exceeds maximum {max} bytes, got {actual}")]
    SecretTooLong { max: usize, actual: usize },
    #[error("pairing invitation has invalid peer ID")]
    InvalidPeerId,
    #[error("pairing invitation targets the local device peer ID")]
    SelfInvitation,
    #[error("pairing invitation contains invalid direct address hint")]
    InvalidDirectAddr,
    #[error("pairing invitation exceeds maximum of {max} direct address hints")]
    TooManyDirectAddrs { max: usize },
}

/// Zeroized pairing secret material (>= 128 bits).
///
/// Redacts `Debug`, omits `Display` and `Serialize`, and zeroizes backing storage on drop.
#[derive(Clone, Zeroize, ZeroizeOnDrop)]
pub struct InvitationSecret(Vec<u8>);

impl InvitationSecret {
    pub fn new(bytes: Vec<u8>) -> Result<Self, InvitationParseError> {
        let actual = bytes.len();
        if actual < INVITATION_SECRET_MIN_BYTES {
            let mut wiped = bytes;
            wiped.zeroize();
            return Err(InvitationParseError::SecretTooShort {
                min: INVITATION_SECRET_MIN_BYTES,
                actual,
            });
        }
        if actual > INVITATION_SECRET_MAX_BYTES {
            let mut wiped = bytes;
            wiped.zeroize();
            return Err(InvitationParseError::SecretTooLong {
                max: INVITATION_SECRET_MAX_BYTES,
                actual,
            });
        }
        Ok(Self(bytes))
    }

    pub fn as_bytes(&self) -> &[u8] {
        &self.0
    }
}

impl fmt::Debug for InvitationSecret {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        formatter.write_str("InvitationSecret([REDACTED])")
    }
}

/// Validated pairing invitation exchanged out-of-band via QR code or copy/paste.
#[derive(Clone)]
pub struct PairingInvitation {
    pub invitation_id: [u8; INVITATION_ID_BYTES],
    pub secret: InvitationSecret,
    pub inviter_peer_id: PeerId,
    pub direct_addrs: Vec<SocketAddr>,
}

impl fmt::Debug for PairingInvitation {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        formatter
            .debug_struct("PairingInvitation")
            .field("invitation_id", &encode_lower_hex(&self.invitation_id))
            .field("secret", &self.secret)
            .field("inviter_peer_id", &self.inviter_peer_id)
            .field("direct_addrs", &self.direct_addrs)
            .finish()
    }
}

impl PairingInvitation {
    /// Encodes the invitation into a versioned QR/text string wrapped in [`Zeroizing`].
    pub fn to_qr_string(&self) -> Zeroizing<String> {
        let mut out = Zeroizing::new(String::with_capacity(256));
        out.push_str(INVITATION_SCHEME);
        out.push_str(INVITATION_VERSION_V1);
        out.push_str(";id=");
        out.push_str(&encode_lower_hex(&self.invitation_id));
        out.push_str(";secret=");
        let secret_hex = Zeroizing::new(encode_lower_hex(self.secret.as_bytes()));
        out.push_str(&secret_hex);
        out.push_str(";peer=");
        out.push_str(self.inviter_peer_id.as_str());
        if !self.direct_addrs.is_empty() {
            out.push_str(";addrs=");
            for (idx, addr) in self.direct_addrs.iter().enumerate() {
                if idx > 0 {
                    out.push(',');
                }
                out.push_str(&addr.to_string());
            }
        }
        out
    }

    /// Parses and strictly validates an invitation payload.
    ///
    /// Rejects unknown versions, malformed syntax, arbitrary relay/URL fields, extra or duplicate
    /// fields, short secrets (< 16 bytes), invalid socket address hints, and self-invitations
    /// when `local_peer_id` is supplied.
    pub fn parse(raw: &str, local_peer_id: Option<&PeerId>) -> Result<Self, InvitationParseError> {
        let trimmed = raw.trim();
        if trimmed.is_empty() {
            return Err(InvitationParseError::Empty);
        }
        if trimmed.len() > MAX_INVITATION_STRING_LEN {
            return Err(InvitationParseError::TooLong {
                max: MAX_INVITATION_STRING_LEN,
            });
        }
        if trimmed
            .chars()
            .any(|ch| ch.is_control() || ch.is_whitespace() || ch == '\0')
        {
            return Err(InvitationParseError::DisallowedCharacters);
        }
        if trimmed.contains("://") {
            return Err(InvitationParseError::DisallowedRelayOrUrl);
        }

        let Some(rest) = trimmed.strip_prefix(INVITATION_SCHEME) else {
            return Err(InvitationParseError::InvalidScheme);
        };

        let Some((version, params_str)) = rest.split_once(';') else {
            return Err(InvitationParseError::Malformed("missing version separator"));
        };
        if version.is_empty() {
            return Err(InvitationParseError::Malformed("empty invitation version"));
        }
        if version != INVITATION_VERSION_V1 {
            return Err(InvitationParseError::UnsupportedVersion(version.to_owned()));
        }
        if params_str.is_empty() {
            return Err(InvitationParseError::Malformed("missing invitation fields"));
        }

        let mut invitation_id: Option<[u8; INVITATION_ID_BYTES]> = None;
        let mut secret: Option<InvitationSecret> = None;
        let mut inviter_peer_id: Option<PeerId> = None;
        let mut direct_addrs: Option<Vec<SocketAddr>> = None;

        for segment in params_str.split(';') {
            if segment.is_empty() {
                return Err(InvitationParseError::Malformed("empty field segment"));
            }
            let Some((key, value)) = segment.split_once('=') else {
                return Err(InvitationParseError::Malformed("field missing '='"));
            };
            if value.is_empty() {
                return Err(InvitationParseError::Malformed("empty field value"));
            }

            match key {
                "id" => {
                    if invitation_id.is_some() {
                        return Err(InvitationParseError::DuplicateField("id".to_owned()));
                    }
                    let decoded = decode_lower_hex_vec(value)
                        .map_err(|_| InvitationParseError::Malformed("invalid id hex"))?;
                    if decoded.len() != INVITATION_ID_BYTES {
                        return Err(InvitationParseError::Malformed("invalid id length"));
                    }
                    let mut id = [0u8; INVITATION_ID_BYTES];
                    id.copy_from_slice(&decoded);
                    invitation_id = Some(id);
                }
                "secret" => {
                    if secret.is_some() {
                        return Err(InvitationParseError::DuplicateField("secret".to_owned()));
                    }
                    let decoded = decode_lower_hex_vec(value)
                        .map_err(|_| InvitationParseError::Malformed("invalid secret hex"))?;
                    secret = Some(InvitationSecret::new(decoded)?);
                }
                "peer" => {
                    if inviter_peer_id.is_some() {
                        return Err(InvitationParseError::DuplicateField("peer".to_owned()));
                    }
                    let peer =
                        PeerId::new(value).map_err(|_| InvitationParseError::InvalidPeerId)?;
                    inviter_peer_id = Some(peer);
                }
                "addrs" => {
                    if direct_addrs.is_some() {
                        return Err(InvitationParseError::DuplicateField("addrs".to_owned()));
                    }
                    direct_addrs = Some(parse_direct_addrs(value)?);
                }
                "relay" | "relay_url" | "relayUrl" | "url" | "endpoint" => {
                    return Err(InvitationParseError::DisallowedRelayOrUrl);
                }
                other => {
                    return Err(InvitationParseError::UnexpectedField(other.to_owned()));
                }
            }
        }

        let invitation_id = invitation_id.ok_or(InvitationParseError::MissingField("id"))?;
        let secret = secret.ok_or(InvitationParseError::MissingField("secret"))?;
        let inviter_peer_id = inviter_peer_id.ok_or(InvitationParseError::MissingField("peer"))?;

        if local_peer_id == Some(&inviter_peer_id) {
            return Err(InvitationParseError::SelfInvitation);
        }

        Ok(Self {
            invitation_id,
            secret,
            inviter_peer_id,
            direct_addrs: direct_addrs.unwrap_or_default(),
        })
    }

    pub fn attempt_id(&self) -> String {
        encode_lower_hex(&self.invitation_id)
    }
}

fn parse_direct_addrs(value: &str) -> Result<Vec<SocketAddr>, InvitationParseError> {
    let mut addrs = Vec::new();
    for item in value.split(',') {
        if item.is_empty() {
            return Err(InvitationParseError::InvalidDirectAddr);
        }
        if addrs.len() >= MAX_INVITATION_ADDRS {
            return Err(InvitationParseError::TooManyDirectAddrs {
                max: MAX_INVITATION_ADDRS,
            });
        }
        let addr: SocketAddr = item
            .parse()
            .map_err(|_| InvitationParseError::InvalidDirectAddr)?;
        if addr.port() == 0 || addr.ip().is_unspecified() || addr.ip().is_multicast() {
            return Err(InvitationParseError::InvalidDirectAddr);
        }
        addrs.push(addr);
    }
    Ok(addrs)
}

pub(crate) fn encode_lower_hex(bytes: &[u8]) -> String {
    const DIGITS: &[u8; 16] = b"0123456789abcdef";
    let mut out = String::with_capacity(bytes.len() * 2);
    for &byte in bytes {
        out.push(char::from(DIGITS[usize::from(byte >> 4)]));
        out.push(char::from(DIGITS[usize::from(byte & 0x0f)]));
    }
    out
}

pub(crate) fn decode_lower_hex_vec(hex: &str) -> Result<Vec<u8>, ()> {
    if hex.is_empty() || !hex.len().is_multiple_of(2) {
        return Err(());
    }
    let bytes = hex.as_bytes();
    let mut out = Vec::with_capacity(bytes.len() / 2);
    let (pairs, _) = bytes.as_chunks::<2>();
    for pair in pairs {
        let Some(high) = decode_nibble(pair[0]) else {
            out.zeroize();
            return Err(());
        };
        let Some(low) = decode_nibble(pair[1]) else {
            out.zeroize();
            return Err(());
        };
        out.push((high << 4) | low);
    }
    Ok(out)
}

fn decode_nibble(byte: u8) -> Option<u8> {
    match byte {
        b'0'..=b'9' => Some(byte - b'0'),
        b'a'..=b'f' => Some(byte - b'a' + 10),
        _ => None,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn sample_peer(byte: u8) -> PeerId {
        PeerId::new(format!("{byte:02x}").repeat(32)).expect("valid peer")
    }

    #[test]
    fn invitation_roundtrip_and_secret_redaction() {
        let inviter = sample_peer(0xaa);
        let joiner = sample_peer(0xbb);
        let invitation = PairingInvitation {
            invitation_id: [0x12; 16],
            secret: InvitationSecret::new(vec![0xab; 32]).expect("valid secret"),
            inviter_peer_id: inviter.clone(),
            direct_addrs: vec![
                "127.0.0.1:41001".parse().unwrap(),
                "[::1]:41002".parse().unwrap(),
            ],
        };

        let encoded = invitation.to_qr_string();
        let debug_str = format!("{invitation:?}");
        assert!(!debug_str.contains(&"ab".repeat(32)));
        assert!(debug_str.contains("[REDACTED]"));

        let parsed = PairingInvitation::parse(&encoded, Some(&joiner)).expect("parse valid");
        assert_eq!(parsed.invitation_id, [0x12; 16]);
        assert_eq!(parsed.secret.as_bytes(), &[0xab; 32]);
        assert_eq!(parsed.inviter_peer_id, inviter);
        assert_eq!(parsed.direct_addrs, invitation.direct_addrs);
    }

    #[test]
    fn rejects_invalid_versions_malformed_relay_urls_extra_fields_short_secret_and_self_invite() {
        let inviter = sample_peer(0xaa);
        let id = "11".repeat(16);
        let valid_secret = "22".repeat(32);

        // Unsupported version
        let v2 = format!("ingot-pair:v2;id={id};secret={valid_secret};peer={inviter}");
        assert_eq!(
            PairingInvitation::parse(&v2, None).unwrap_err(),
            InvitationParseError::UnsupportedVersion("v2".to_owned())
        );

        // Short secret (< 16 bytes)
        let short_secret = "22".repeat(15);
        let short = format!("ingot-pair:v1;id={id};secret={short_secret};peer={inviter}");
        assert_eq!(
            PairingInvitation::parse(&short, None).unwrap_err(),
            InvitationParseError::SecretTooShort {
                min: 16,
                actual: 15
            }
        );

        // Arbitrary relay URL / URL schemes
        let with_relay = format!(
            "ingot-pair:v1;id={id};secret={valid_secret};peer={inviter};relay=evil.example"
        );
        assert_eq!(
            PairingInvitation::parse(&with_relay, None).unwrap_err(),
            InvitationParseError::DisallowedRelayOrUrl
        );
        let with_https = format!(
            "ingot-pair:v1;id={id};secret={valid_secret};peer={inviter};addrs=https://evil.example"
        );
        assert_eq!(
            PairingInvitation::parse(&with_https, None).unwrap_err(),
            InvitationParseError::DisallowedRelayOrUrl
        );

        // Extra unknown field
        let extra =
            format!("ingot-pair:v1;id={id};secret={valid_secret};peer={inviter};grant=admin");
        assert_eq!(
            PairingInvitation::parse(&extra, None).unwrap_err(),
            InvitationParseError::UnexpectedField("grant".to_owned())
        );

        // Self-invitation
        let valid = format!("ingot-pair:v1;id={id};secret={valid_secret};peer={inviter}");
        assert_eq!(
            PairingInvitation::parse(&valid, Some(&inviter)).unwrap_err(),
            InvitationParseError::SelfInvitation
        );

        // Malformed / empty / invalid scheme / bad socket addr
        assert_eq!(
            PairingInvitation::parse("", None).unwrap_err(),
            InvitationParseError::Empty
        );
        assert_eq!(
            PairingInvitation::parse("https://example.com", None).unwrap_err(),
            InvitationParseError::DisallowedRelayOrUrl
        );
        assert_eq!(
            PairingInvitation::parse("garbage", None).unwrap_err(),
            InvitationParseError::InvalidScheme
        );
        let bad_addr = format!(
            "ingot-pair:v1;id={id};secret={valid_secret};peer={inviter};addrs=0.0.0.0:1234"
        );
        assert_eq!(
            PairingInvitation::parse(&bad_addr, None).unwrap_err(),
            InvitationParseError::InvalidDirectAddr
        );
    }
}
