use serde::{Deserialize, Serialize};
use thiserror::Error;

use super::models::TrustState;
use crate::grant::GrantLevel;
use crate::ids::{PeerId, ServerId};

/// Current persisted schema version for `revocation-markers.json`.
pub const DENY_JOURNAL_SCHEMA_VERSION: u32 = 1;

/// Errors returned when validating a persisted [`DenyJournal`].
#[derive(Debug, Clone, PartialEq, Eq, Error)]
pub enum JournalValidationError {
    #[error("deny journal schema version {0} is invalid")]
    InvalidSchemaVersion(u32),
    #[error("deny journal schema version {found} is newer than supported version {supported}")]
    UnsupportedSchemaVersion { found: u32, supported: u32 },
    #[error("deny journal must contain at least one marker")]
    EmptyMarkers,
}

/// Write-ahead revocation or downgrade intent persisted before mutating `trust.json`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase", deny_unknown_fields)]
pub enum DenyMarker {
    RevokePeer {
        peer_id: PeerId,
    },
    DowngradeGrant {
        peer_id: PeerId,
        server_id: ServerId,
        max_level: GrantLevel,
    },
    RemoveServerGrants {
        server_id: ServerId,
    },
    ResetTrust,
}

/// Durable write-ahead deny journal stored in `remote/revocation-markers.json`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct DenyJournal {
    pub schema_version: u32,
    pub markers: Vec<DenyMarker>,
}

impl DenyJournal {
    pub fn from_markers(markers: Vec<DenyMarker>) -> Self {
        Self {
            schema_version: DENY_JOURNAL_SCHEMA_VERSION,
            markers,
        }
    }

    pub fn single(marker: DenyMarker) -> Self {
        Self::from_markers(vec![marker])
    }

    pub fn validate(&self) -> Result<(), JournalValidationError> {
        if self.schema_version == 0 {
            return Err(JournalValidationError::InvalidSchemaVersion(
                self.schema_version,
            ));
        }
        if self.schema_version > DENY_JOURNAL_SCHEMA_VERSION {
            return Err(JournalValidationError::UnsupportedSchemaVersion {
                found: self.schema_version,
                supported: DENY_JOURNAL_SCHEMA_VERSION,
            });
        }
        if self.markers.is_empty() {
            return Err(JournalValidationError::EmptyMarkers);
        }
        Ok(())
    }

    /// Returns `true` when every marker in the journal is a full trust reset.
    pub fn is_pure_reset(&self) -> bool {
        !self.markers.is_empty()
            && self
                .markers
                .iter()
                .all(|marker| matches!(marker, DenyMarker::ResetTrust))
    }

    /// Applies every deny marker idempotently to `state`, returning `true` if `state` changed.
    pub fn apply_to(&self, state: &mut TrustState) -> bool {
        let mut changed = false;
        for marker in &self.markers {
            if apply_marker(marker, state) {
                changed = true;
            }
        }
        changed
    }
}

fn apply_marker(marker: &DenyMarker, state: &mut TrustState) -> bool {
    match marker {
        DenyMarker::RevokePeer { peer_id } => {
            let mut changed = state.peers.remove(peer_id).is_some();
            if state
                .pending_pairing
                .as_ref()
                .is_some_and(|pending| &pending.peer_id == peer_id)
            {
                state.pending_pairing = None;
                changed = true;
            }
            changed
        }
        DenyMarker::DowngradeGrant {
            peer_id,
            server_id,
            max_level,
        } => {
            let Some(peer) = state.peers.get_mut(peer_id) else {
                return false;
            };
            let current = peer
                .grants
                .get(server_id)
                .copied()
                .unwrap_or(GrantLevel::None);
            if *max_level == GrantLevel::None {
                return peer.grants.remove(server_id).is_some();
            }
            if current > *max_level {
                peer.grants.insert(server_id.clone(), *max_level);
                return true;
            }
            false
        }
        DenyMarker::RemoveServerGrants { server_id } => {
            let mut changed = false;
            for peer in state.peers.values_mut() {
                if peer.grants.remove(server_id).is_some() {
                    changed = true;
                }
            }
            changed
        }
        DenyMarker::ResetTrust => {
            let had_trust = state.has_existing_trust();
            state.expected_local_peer_id = None;
            state.peers.clear();
            state.pending_pairing = None;
            had_trust
        }
    }
}
