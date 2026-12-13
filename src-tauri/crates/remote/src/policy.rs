use std::collections::BTreeMap;

use serde::{Deserialize, Serialize};

use crate::action::{ActionCategory, SupportedActions};
use crate::grant::GrantLevel;
use crate::ids::{PeerId, ServerId};

/// Read-only in-memory view of peer-to-server trust grants.
///
/// An absent [`PeerId`] represents an unknown peer. A known peer with no entry
/// for a given [`ServerId`] has an effective grant of [`GrantLevel::None`].
#[derive(Debug, Clone, PartialEq, Eq, Default, Serialize, Deserialize)]
pub struct TrustPolicy {
    peers: BTreeMap<PeerId, BTreeMap<ServerId, GrantLevel>>,
}

impl TrustPolicy {
    pub fn new() -> Self {
        Self::default()
    }

    /// Registers a paired peer with no implicit server grants.
    pub fn register_peer(&mut self, peer_id: PeerId) {
        self.peers.entry(peer_id).or_default();
    }

    /// Sets a peer's grant for a specific server, registering the peer if absent.
    pub fn set_grant(&mut self, peer_id: PeerId, server_id: ServerId, grant: GrantLevel) {
        self.peers
            .entry(peer_id)
            .or_default()
            .insert(server_id, grant);
    }

    pub fn has_peer(&self, peer_id: &PeerId) -> bool {
        self.peers.contains_key(peer_id)
    }

    /// Returns the peer's effective grant for `server_id`, or `None` if `peer_id` is unknown.
    pub fn effective_grant(&self, peer_id: &PeerId, server_id: &ServerId) -> Option<GrantLevel> {
        let server_grants = self.peers.get(peer_id)?;
        let grant = server_grants
            .get(server_id)
            .copied()
            .unwrap_or(GrantLevel::None);
        Some(grant)
    }
}

/// Inputs evaluated by [`authorize`] for a single remote request.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct AuthorizationRequest<'a> {
    pub host_enabled: bool,
    pub peer_id: &'a PeerId,
    pub server_id: &'a ServerId,
    pub action: ActionCategory,
    pub policy: &'a TrustPolicy,
    pub supported: &'a SupportedActions,
}

/// Reason a remote authorization check denied a request.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum DenyReason {
    HostDisabled,
    UnknownPeer,
    Unavailable,
    Unsupported,
    InsufficientGrant,
}

/// Outcome of evaluating an [`AuthorizationRequest`].
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Decision {
    Allowed,
    Denied(DenyReason),
}

impl Decision {
    pub const fn is_allowed(self) -> bool {
        matches!(self, Self::Allowed)
    }

    pub const fn deny_reason(self) -> Option<DenyReason> {
        match self {
            Self::Allowed => None,
            Self::Denied(reason) => Some(reason),
        }
    }
}

/// Evaluates whether an authenticated peer may execute `request.action` on `request.server_id`.
///
/// Check precedence is security-sensitive:
/// 1. Disabled host overrides all peer/grant checks.
/// 2. Unknown peers fail before any server grant lookup.
/// 3. Absent or `None` server grants return `Unavailable` before checking capability
///    support so hidden and nonexistent servers never leak capability differences.
/// 4. Unsupported actions return `Unsupported` for visible servers.
/// 5. Cumulative grant comparison enforces the action's required level.
pub fn authorize(request: AuthorizationRequest<'_>) -> Decision {
    if !request.host_enabled {
        return Decision::Denied(DenyReason::HostDisabled);
    }

    let Some(grant) = request
        .policy
        .effective_grant(request.peer_id, request.server_id)
    else {
        return Decision::Denied(DenyReason::UnknownPeer);
    };

    if !grant.is_granted() {
        return Decision::Denied(DenyReason::Unavailable);
    }

    if !request.supported.contains(request.action) {
        return Decision::Denied(DenyReason::Unsupported);
    }

    if !grant.allows(request.action.required_grant()) {
        return Decision::Denied(DenyReason::InsufficientGrant);
    }

    Decision::Allowed
}
