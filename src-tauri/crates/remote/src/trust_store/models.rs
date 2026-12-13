use std::collections::{BTreeMap, HashSet};
use std::fmt;
use std::net::SocketAddr;

use serde::{Deserialize, Serialize};
use thiserror::Error;

use crate::grant::GrantLevel;
use crate::identity::ExpectedTrustIdentity;
use crate::ids::{PeerId, ServerId};
use crate::policy::TrustPolicy;

/// Current persisted schema version for `trust.json`.
pub const TRUST_SCHEMA_VERSION: u32 = 1;

/// Maximum number of persisted socket addresses stored per peer address list.
pub const MAX_PEER_ADDRS: usize = 8;

const MAX_ATTEMPT_ID_LEN: usize = 128;
const MAX_DISPLAY_NAME_LEN: usize = 128;

/// Errors returned when validating deserialized or mutated [`TrustState`].
#[derive(Debug, Clone, PartialEq, Eq, Error)]
pub enum TrustValidationError {
    #[error("trust schema version {0} is invalid")]
    InvalidSchemaVersion(u32),
    #[error("trust schema version {found} is newer than supported version {supported}")]
    UnsupportedSchemaVersion { found: u32, supported: u32 },
    #[error("trust state has paired or pending peers without an expected local peer ID")]
    MissingExpectedLocalPeerId,
    #[error("local device peer ID cannot appear as a remote paired or pending peer")]
    SelfPeerNotAllowed,
    #[error("pending pairing attempt ID is invalid")]
    InvalidPendingAttemptId,
    #[error("peer display name is invalid")]
    InvalidDisplayName,
    #[error("peer address hint is invalid (must have non-zero port and unicast IP)")]
    InvalidPeerAddress,
    #[error("peer address list exceeds maximum of {max} entries")]
    TooManyPeerAddresses { max: usize },
    #[error("grant revision counter overflowed u64::MAX")]
    RevisionOverflow,
}

/// Monotonically advancing policy revision stored in `trust.json`.
#[derive(
    Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash, Default, Serialize, Deserialize,
)]
#[serde(transparent)]
pub struct GrantRevision(u64);

impl GrantRevision {
    pub const ZERO: Self = Self(0);

    pub const fn new(value: u64) -> Self {
        Self(value)
    }

    pub const fn as_u64(self) -> u64 {
        self.0
    }

    pub fn next(self) -> Result<Self, TrustValidationError> {
        self.0
            .checked_add(1)
            .map(Self)
            .ok_or(TrustValidationError::RevisionOverflow)
    }

    pub fn to_decimal_string(self) -> String {
        self.0.to_string()
    }
}

impl fmt::Display for GrantRevision {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(formatter, "{}", self.0)
    }
}

/// Non-secret metadata and per-server grants for one paired remote peer.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct PairedPeerRecord {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub display_name: Option<String>,
    pub grants: BTreeMap<ServerId, GrantLevel>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub paired_at_unix_ms: Option<u64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub last_contact_unix_ms: Option<u64>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub last_known_addrs: Vec<SocketAddr>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub manual_addrs: Vec<SocketAddr>,
}

impl PairedPeerRecord {
    pub fn new(display_name: Option<String>, paired_at_unix_ms: Option<u64>) -> Self {
        Self {
            display_name,
            grants: BTreeMap::new(),
            paired_at_unix_ms,
            last_contact_unix_ms: None,
            last_known_addrs: Vec::new(),
            manual_addrs: Vec::new(),
        }
    }
}

/// Persisted pending-pairing slot (confers zero authorization rights until confirmed).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct PendingPairingRecord {
    pub attempt_id: String,
    pub peer_id: PeerId,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub display_name: Option<String>,
    pub expires_at_unix_ms: u64,
    pub local_confirmed: bool,
    pub peer_acknowledged: bool,
}

/// Versioned trust persistence document stored in `remote/trust.json`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct TrustState {
    pub schema_version: u32,
    pub grant_revision: GrantRevision,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub expected_local_peer_id: Option<PeerId>,
    pub peers: BTreeMap<PeerId, PairedPeerRecord>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub pending_pairing: Option<PendingPairingRecord>,
}

impl Default for TrustState {
    fn default() -> Self {
        Self::empty()
    }
}

impl TrustState {
    pub fn empty() -> Self {
        Self {
            schema_version: TRUST_SCHEMA_VERSION,
            grant_revision: GrantRevision::ZERO,
            expected_local_peer_id: None,
            peers: BTreeMap::new(),
            pending_pairing: None,
        }
    }

    /// Returns `true` when persisted trust already binds an identity, paired peer, or pending pairing.
    pub fn has_existing_trust(&self) -> bool {
        self.expected_local_peer_id.is_some()
            || !self.peers.is_empty()
            || self.pending_pairing.is_some()
    }

    pub fn expected_trust_identity(&self) -> ExpectedTrustIdentity {
        match &self.expected_local_peer_id {
            Some(peer_id) => ExpectedTrustIdentity::ExistingTrust {
                expected_local_peer_id: peer_id.clone(),
            },
            None => ExpectedTrustIdentity::NoExistingTrust,
        }
    }

    /// Validates schema version and internal trust invariants.
    pub fn validate(&self) -> Result<(), TrustValidationError> {
        if self.schema_version == 0 {
            return Err(TrustValidationError::InvalidSchemaVersion(
                self.schema_version,
            ));
        }
        if self.schema_version > TRUST_SCHEMA_VERSION {
            return Err(TrustValidationError::UnsupportedSchemaVersion {
                found: self.schema_version,
                supported: TRUST_SCHEMA_VERSION,
            });
        }

        if self.expected_local_peer_id.is_none()
            && (!self.peers.is_empty() || self.pending_pairing.is_some())
        {
            return Err(TrustValidationError::MissingExpectedLocalPeerId);
        }

        if let Some(local_peer_id) = &self.expected_local_peer_id {
            if self.peers.contains_key(local_peer_id) {
                return Err(TrustValidationError::SelfPeerNotAllowed);
            }
            if self
                .pending_pairing
                .as_ref()
                .is_some_and(|pending| &pending.peer_id == local_peer_id)
            {
                return Err(TrustValidationError::SelfPeerNotAllowed);
            }
        }

        for record in self.peers.values() {
            if let Some(name) = &record.display_name {
                validate_display_name(name)?;
            }
            validate_peer_addrs(&record.last_known_addrs)?;
            validate_peer_addrs(&record.manual_addrs)?;
        }

        if let Some(pending) = &self.pending_pairing {
            validate_attempt_id(&pending.attempt_id)?;
            if let Some(name) = &pending.display_name {
                validate_display_name(name)?;
            }
        }

        Ok(())
    }

    /// Projects confirmed paired peers and server grants into a pure [`TrustPolicy`].
    ///
    /// Pending pairing entries are excluded so incomplete pairing never infers access.
    pub fn to_trust_policy(&self) -> TrustPolicy {
        let mut policy = TrustPolicy::new();
        for (peer_id, record) in &self.peers {
            policy.register_peer(peer_id.clone());
            for (server_id, grant) in &record.grants {
                if grant.is_granted() {
                    policy.set_grant(peer_id.clone(), server_id.clone(), *grant);
                }
            }
        }
        policy
    }

    pub fn effective_grant(&self, peer_id: &PeerId, server_id: &ServerId) -> Option<GrantLevel> {
        let record = self.peers.get(peer_id)?;
        let grant = record
            .grants
            .get(server_id)
            .copied()
            .unwrap_or(GrantLevel::None);
        Some(grant)
    }
}

fn validate_attempt_id(value: &str) -> Result<(), TrustValidationError> {
    if value.is_empty()
        || value.len() > MAX_ATTEMPT_ID_LEN
        || value
            .chars()
            .any(|ch| ch.is_control() || ch.is_whitespace() || ch == '\0')
    {
        return Err(TrustValidationError::InvalidPendingAttemptId);
    }
    Ok(())
}

fn validate_display_name(value: &str) -> Result<(), TrustValidationError> {
    if value.len() > MAX_DISPLAY_NAME_LEN || value.chars().any(|ch| ch.is_control() || ch == '\0') {
        return Err(TrustValidationError::InvalidDisplayName);
    }
    Ok(())
}

fn validate_peer_addr(addr: &SocketAddr) -> Result<(), TrustValidationError> {
    if addr.port() == 0 || addr.ip().is_unspecified() || addr.ip().is_multicast() {
        return Err(TrustValidationError::InvalidPeerAddress);
    }
    Ok(())
}

fn validate_peer_addrs(addrs: &[SocketAddr]) -> Result<(), TrustValidationError> {
    if addrs.len() > MAX_PEER_ADDRS {
        return Err(TrustValidationError::TooManyPeerAddresses {
            max: MAX_PEER_ADDRS,
        });
    }
    for addr in addrs {
        validate_peer_addr(addr)?;
    }
    Ok(())
}

pub(crate) fn normalize_peer_addrs(
    addrs: Vec<SocketAddr>,
    truncate_to_max: bool,
) -> Result<Vec<SocketAddr>, TrustValidationError> {
    if !truncate_to_max && addrs.len() > MAX_PEER_ADDRS {
        return Err(TrustValidationError::TooManyPeerAddresses {
            max: MAX_PEER_ADDRS,
        });
    }
    let mut normalized = Vec::with_capacity(addrs.len().min(MAX_PEER_ADDRS));
    let mut seen = HashSet::with_capacity(addrs.len().min(MAX_PEER_ADDRS));
    for addr in addrs {
        validate_peer_addr(&addr)?;
        if seen.insert(addr) {
            normalized.push(addr);
            if truncate_to_max && normalized.len() >= MAX_PEER_ADDRS {
                break;
            }
        }
    }
    Ok(normalized)
}
