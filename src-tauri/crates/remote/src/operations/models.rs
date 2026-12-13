use std::collections::BTreeMap;

use serde::{Deserialize, Serialize};

use super::action::{EffectFailureKind, EffectOutcome};
use super::error::{OperationError, OperationValidationError};
use super::ids::{OperationHmacKey, OperationId, PayloadFingerprint};
use crate::action::ActionCategory;
use crate::ids::{PeerId, ServerId};

/// Current persisted schema version for `operations.json`.
pub const OPERATIONS_SCHEMA_VERSION: u32 = 1;

/// Default retention TTL for deduplicating operation outcomes (5 minutes).
pub const DEFAULT_OPERATION_TTL_MS: u64 = 300_000;

/// Default maximum number of retained operation records across peers.
pub const DEFAULT_MAX_RETAINED_OPERATIONS: usize = 512;

/// Default tolerated future clock skew on client-provided issuance timestamps (30 seconds).
pub const DEFAULT_MAX_CLOCK_SKEW_MS: u64 = 30_000;

/// Retention and anti-replay configuration for [`super::OperationStore`].
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct OperationConfig {
    pub operation_ttl_ms: u64,
    pub max_retained_operations: usize,
    pub max_clock_skew_ms: u64,
}

impl Default for OperationConfig {
    fn default() -> Self {
        Self {
            operation_ttl_ms: DEFAULT_OPERATION_TTL_MS,
            max_retained_operations: DEFAULT_MAX_RETAINED_OPERATIONS,
            max_clock_skew_ms: DEFAULT_MAX_CLOCK_SKEW_MS,
        }
    }
}

impl OperationConfig {
    pub fn validate(&self) -> Result<(), OperationValidationError> {
        if self.operation_ttl_ms == 0 {
            return Err(OperationValidationError::InvalidConfig(
                "operation_ttl_ms must be greater than zero",
            ));
        }
        if self.max_retained_operations == 0 {
            return Err(OperationValidationError::InvalidConfig(
                "max_retained_operations must be greater than zero",
            ));
        }
        Ok(())
    }
}

/// Explicit outcome qualification separating console command delivery from verified in-game enforcement.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum OperationOutcomeDetail {
    CommandDelivered,
}

/// Externally observable status of a tracked remote mutation operation.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase", deny_unknown_fields)]
pub enum OperationStatus {
    Pending,
    Succeeded,
    Failed { reason: EffectFailureKind },
    Partial { reason: EffectFailureKind },
    Denied,
    Cancelled,
    Uncertain,
}

impl From<EffectOutcome> for OperationStatus {
    fn from(outcome: EffectOutcome) -> Self {
        match outcome {
            EffectOutcome::Succeeded => Self::Succeeded,
            EffectOutcome::Failed { reason } => Self::Failed { reason },
            EffectOutcome::Partial { reason } => Self::Partial { reason },
            EffectOutcome::Uncertain => Self::Uncertain,
        }
    }
}

/// Durable lifecycle phase stored in `operations.json`.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "phase", rename_all = "camelCase", deny_unknown_fields)]
pub enum PersistedOperationPhase {
    IntentRecorded,
    Terminal { status: OperationStatus },
    Uncertain,
}

impl PersistedOperationPhase {
    pub const fn to_status(self) -> OperationStatus {
        match self {
            Self::IntentRecorded => OperationStatus::Pending,
            Self::Terminal { status } => status,
            Self::Uncertain => OperationStatus::Uncertain,
        }
    }

    pub const fn is_unresolved(self) -> bool {
        matches!(self, Self::IntentRecorded | Self::Uncertain)
    }

    pub const fn is_uncertain(self) -> bool {
        matches!(self, Self::Uncertain)
    }

    pub const fn is_evictable(self) -> bool {
        matches!(self, Self::Terminal { .. })
    }
}

/// Persisted operation record keyed by `(PeerId, OperationId)`.
///
/// Stores only a keyed HMAC payload fingerprint, never raw command text or secrets.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct PersistedOperationRecord {
    pub peer_id: PeerId,
    pub operation_id: OperationId,
    pub server_id: ServerId,
    pub action_category: ActionCategory,
    pub payload_fingerprint: PayloadFingerprint,
    #[serde(default)]
    pub ticket_seq: u64,
    pub issued_at_unix_ms: u64,
    pub created_at_unix_ms: u64,
    pub expires_at_unix_ms: u64,
    pub updated_at_unix_ms: u64,
    pub state: PersistedOperationPhase,
}

impl PersistedOperationRecord {
    pub fn validate(&self) -> Result<(), OperationValidationError> {
        if self.expires_at_unix_ms < self.created_at_unix_ms {
            return Err(OperationValidationError::InvalidExpiryOrder);
        }
        if self.updated_at_unix_ms < self.created_at_unix_ms {
            return Err(OperationValidationError::InvalidUpdatedOrder);
        }
        if matches!(
            self.state,
            PersistedOperationPhase::Terminal {
                status: OperationStatus::Pending | OperationStatus::Uncertain
            }
        ) {
            return Err(OperationValidationError::InvalidConfig(
                "terminal operation phase cannot hold pending or uncertain status",
            ));
        }
        Ok(())
    }

    pub fn to_snapshot(&self) -> OperationSnapshot {
        let status = self.state.to_status();
        let outcome_detail = match (self.action_category, status) {
            (
                ActionCategory::ConsoleCommand | ActionCategory::PlayerAdmin,
                OperationStatus::Succeeded,
            ) => Some(OperationOutcomeDetail::CommandDelivered),
            _ => None,
        };
        OperationSnapshot {
            peer_id: self.peer_id.clone(),
            operation_id: self.operation_id.clone(),
            server_id: self.server_id.clone(),
            action_category: self.action_category,
            status,
            outcome_detail,
            issued_at_unix_ms: self.issued_at_unix_ms,
            created_at_unix_ms: self.created_at_unix_ms,
            expires_at_unix_ms: self.expires_at_unix_ms,
            updated_at_unix_ms: self.updated_at_unix_ms,
        }
    }

    pub fn is_expired_at(&self, now_unix_ms: u64) -> bool {
        now_unix_ms >= self.expires_at_unix_ms
    }
}

/// Safe public view of a tracked operation returned by submit/query/reconcile calls.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct OperationSnapshot {
    pub peer_id: PeerId,
    pub operation_id: OperationId,
    pub server_id: ServerId,
    pub action_category: ActionCategory,
    pub status: OperationStatus,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub outcome_detail: Option<OperationOutcomeDetail>,
    pub issued_at_unix_ms: u64,
    pub created_at_unix_ms: u64,
    pub expires_at_unix_ms: u64,
    pub updated_at_unix_ms: u64,
}

/// Explicit host/operator reconciliation resolution for an `Uncertain` operation.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase", deny_unknown_fields)]
pub enum ReconciliationResolution {
    ConfirmedSucceeded,
    ConfirmedFailed { reason: EffectFailureKind },
    ConfirmedPartial { reason: EffectFailureKind },
    ConfirmedNotExecuted,
}

impl ReconciliationResolution {
    pub const fn to_terminal_status(self) -> OperationStatus {
        match self {
            Self::ConfirmedSucceeded => OperationStatus::Succeeded,
            Self::ConfirmedFailed { reason } => OperationStatus::Failed { reason },
            Self::ConfirmedPartial { reason } => OperationStatus::Partial { reason },
            Self::ConfirmedNotExecuted => OperationStatus::Cancelled,
        }
    }
}

/// Versioned operations persistence document stored in `remote/operations.json`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct OperationStoreState {
    pub schema_version: u32,
    pub hmac_key_hex: String,
    #[serde(default)]
    pub next_ticket_seq: u64,
    pub eviction_watermark_unix_ms: u64,
    #[serde(default)]
    pub eviction_watermark_seq: u64,
    pub peers: BTreeMap<PeerId, BTreeMap<OperationId, PersistedOperationRecord>>,
}

impl OperationStoreState {
    pub fn empty_with_key(key: &OperationHmacKey) -> Self {
        Self {
            schema_version: OPERATIONS_SCHEMA_VERSION,
            hmac_key_hex: key.to_hex().to_string(),
            next_ticket_seq: 0,
            eviction_watermark_unix_ms: 0,
            eviction_watermark_seq: 0,
            peers: BTreeMap::new(),
        }
    }

    pub fn hmac_key(&self) -> Result<OperationHmacKey, OperationValidationError> {
        OperationHmacKey::from_hex(&self.hmac_key_hex)
    }

    pub fn validate(&self) -> Result<(), OperationValidationError> {
        if self.schema_version == 0 {
            return Err(OperationValidationError::InvalidSchemaVersion(
                self.schema_version,
            ));
        }
        if self.schema_version > OPERATIONS_SCHEMA_VERSION {
            return Err(OperationValidationError::UnsupportedSchemaVersion {
                found: self.schema_version,
                supported: OPERATIONS_SCHEMA_VERSION,
            });
        }
        let _ = self.hmac_key()?;

        for (peer_key, ops) in &self.peers {
            for (op_key, record) in ops {
                if &record.peer_id != peer_key || &record.operation_id != op_key {
                    return Err(OperationValidationError::KeyMismatch);
                }
                record.validate()?;
            }
        }
        Ok(())
    }

    pub fn get(
        &self,
        peer_id: &PeerId,
        operation_id: &OperationId,
    ) -> Option<&PersistedOperationRecord> {
        self.peers
            .get(peer_id)
            .and_then(|ops| ops.get(operation_id))
    }

    pub fn get_mut(
        &mut self,
        peer_id: &PeerId,
        operation_id: &OperationId,
    ) -> Option<&mut PersistedOperationRecord> {
        self.peers
            .get_mut(peer_id)
            .and_then(|ops| ops.get_mut(operation_id))
    }

    pub fn insert(&mut self, record: PersistedOperationRecord) {
        self.peers
            .entry(record.peer_id.clone())
            .or_default()
            .insert(record.operation_id.clone(), record);
    }

    pub fn total_records(&self) -> usize {
        self.peers.values().map(BTreeMap::len).sum()
    }

    pub fn uncertain_count(&self) -> usize {
        self.peers
            .values()
            .flat_map(|ops| ops.values())
            .filter(|record| record.state.is_uncertain())
            .count()
    }

    /// Promotes any `IntentRecorded` persisted on disk (from an interrupted process) to `Uncertain`.
    pub fn promote_interrupted_intents_to_uncertain(&mut self) -> usize {
        let mut promoted = 0usize;
        for ops in self.peers.values_mut() {
            for record in ops.values_mut() {
                if matches!(record.state, PersistedOperationPhase::IntentRecorded) {
                    record.state = PersistedOperationPhase::Uncertain;
                    promoted += 1;
                }
            }
        }
        promoted
    }

    /// Validates a host-issued ticket for a new (unseen) operation against expiry, TTL,
    /// clock skew, and both monotonic eviction watermarks (`eviction_watermark_seq` and
    /// `eviction_watermark_unix_ms`).
    pub fn validate_ticket_issuance(
        &self,
        ticket_seq: u64,
        issued_at_unix_ms: u64,
        expires_at_unix_ms: u64,
        now_unix_ms: u64,
        config: OperationConfig,
    ) -> Result<(), OperationError> {
        if now_unix_ms >= expires_at_unix_ms {
            return Err(OperationError::Expired);
        }
        if now_unix_ms.saturating_sub(issued_at_unix_ms) > config.operation_ttl_ms {
            return Err(OperationError::Expired);
        }
        if issued_at_unix_ms > now_unix_ms.saturating_add(config.max_clock_skew_ms) {
            return Err(OperationError::InvalidInput(
                "operation issued_at_unix_ms exceeds allowed clock skew",
            ));
        }
        if ticket_seq == 0 || ticket_seq <= self.eviction_watermark_seq {
            return Err(OperationError::Expired);
        }
        if issued_at_unix_ms < self.eviction_watermark_unix_ms {
            return Err(OperationError::Expired);
        }
        Ok(())
    }

    /// Prunes expired terminal records first, then oldest terminal records down to
    /// `max_retained_operations - 1` (reserving one slot for the incoming record),
    /// advancing `eviction_watermark_unix_ms` and `eviction_watermark_seq` on every eviction.
    pub fn prune_for_capacity(
        &mut self,
        now_unix_ms: u64,
        max_retained_operations: usize,
    ) -> Result<(), OperationError> {
        // 1. Prune all expired terminal records.
        let mut expired_keys = Vec::new();
        for (peer_id, ops) in &self.peers {
            for (op_id, record) in ops {
                if record.state.is_evictable() && record.is_expired_at(now_unix_ms) {
                    expired_keys.push((
                        peer_id.clone(),
                        op_id.clone(),
                        record.issued_at_unix_ms,
                        record.ticket_seq,
                    ));
                }
            }
        }
        for (peer_id, op_id, issued_at, ticket_seq) in expired_keys {
            self.remove_and_advance_watermark(&peer_id, &op_id, issued_at, ticket_seq);
        }

        // 2. If still at/above capacity, evict oldest terminal records.
        while self.total_records() >= max_retained_operations {
            let candidate = self
                .peers
                .iter()
                .flat_map(|(peer_id, ops)| {
                    ops.iter().filter_map(move |(op_id, record)| {
                        if record.state.is_evictable() {
                            Some((
                                record.issued_at_unix_ms,
                                record.ticket_seq,
                                record.created_at_unix_ms,
                                peer_id.clone(),
                                op_id.clone(),
                            ))
                        } else {
                            None
                        }
                    })
                })
                .min();

            let Some((issued_at, ticket_seq, _, peer_id, op_id)) = candidate else {
                return Err(OperationError::RateLimited {
                    retry_after_ms: Some(1_000),
                });
            };
            self.remove_and_advance_watermark(&peer_id, &op_id, issued_at, ticket_seq);
        }

        Ok(())
    }

    fn remove_and_advance_watermark(
        &mut self,
        peer_id: &PeerId,
        op_id: &OperationId,
        issued_at_unix_ms: u64,
        ticket_seq: u64,
    ) {
        if let Some(ops) = self.peers.get_mut(peer_id) {
            ops.remove(op_id);
            if ops.is_empty() {
                self.peers.remove(peer_id);
            }
        }
        self.eviction_watermark_unix_ms = self.eviction_watermark_unix_ms.max(issued_at_unix_ms);
        self.eviction_watermark_seq = self.eviction_watermark_seq.max(ticket_seq);
    }
}
