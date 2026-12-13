use std::collections::HashSet;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Mutex;

use super::action::MutationAction;
use super::error::{OperationError, OperationStoreError, OperationValidationError};
use super::ids::{
    compute_payload_fingerprint, generate_ticket_operation_id, verify_payload_fingerprint,
    OperationClock, OperationHmacKey, OperationId, OperationRng, OperationTicket,
    PayloadFingerprint, SystemOperationClock, SystemOperationRng,
};
use super::models::{
    OperationConfig, OperationSnapshot, OperationStatus, OperationStoreState,
    PersistedOperationPhase, PersistedOperationRecord, ReconciliationResolution,
};
use crate::audit::store::write_atomic_bytes;
use crate::ids::{PeerId, ServerId};
use crate::trust_store::{LocalTrustStorage, TrustStorageBackend};

/// Default filename for persisted remote operation intents and outcomes under `remote/`.
pub const OPERATIONS_FILE_NAME: &str = "operations.json";

/// Result of preparing and persisting an intent before effect dispatch.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum IntentPreparation {
    /// New intent was durably written to disk; caller holds dispatch responsibility.
    IntentRecorded {
        created_at_unix_ms: u64,
        fingerprint: PayloadFingerprint,
    },
    /// Same `(peer_id, operation_id)` with matching fingerprint already reached a terminal state.
    AlreadyTerminal(OperationSnapshot),
}

struct StoreInner {
    recovered_on_boot: bool,
    cached_hmac_key: Option<OperationHmacKey>,
    uncertain_in_memory: HashSet<(PeerId, OperationId)>,
}

/// Synchronized, durable operation store enforcing intent-before-dispatch,
/// keyed payload fingerprints, expiring retention, and uncertain-outcome blocking.
///
/// All read-modify-write operations execute synchronously under `lock` with no `.await`
/// held across the mutex guard.
pub struct OperationStore<B = LocalTrustStorage, C = SystemOperationClock, R = SystemOperationRng> {
    path: PathBuf,
    backend: B,
    clock: C,
    rng: R,
    config: OperationConfig,
    lock: Mutex<StoreInner>,
    mutations_blocked: AtomicBool,
}

impl OperationStore<LocalTrustStorage, SystemOperationClock, SystemOperationRng> {
    pub fn new(path: PathBuf) -> Result<Self, OperationStoreError> {
        Self::with_backend_clock_rng(
            path,
            LocalTrustStorage,
            SystemOperationClock,
            SystemOperationRng::new(),
            OperationConfig::default(),
        )
    }

    pub fn new_default(path: PathBuf) -> Self {
        Self {
            path,
            backend: LocalTrustStorage,
            clock: SystemOperationClock,
            rng: SystemOperationRng::new(),
            config: OperationConfig::default(),
            lock: Mutex::new(StoreInner {
                recovered_on_boot: false,
                cached_hmac_key: None,
                uncertain_in_memory: HashSet::new(),
            }),
            mutations_blocked: AtomicBool::new(false),
        }
    }
}

impl<B: TrustStorageBackend, C: OperationClock, R: OperationRng> OperationStore<B, C, R> {
    pub fn with_backend_clock_rng(
        path: PathBuf,
        backend: B,
        clock: C,
        rng: R,
        config: OperationConfig,
    ) -> Result<Self, OperationStoreError> {
        config.validate()?;
        Ok(Self {
            path,
            backend,
            clock,
            rng,
            config,
            lock: Mutex::new(StoreInner {
                recovered_on_boot: false,
                cached_hmac_key: None,
                uncertain_in_memory: HashSet::new(),
            }),
            mutations_blocked: AtomicBool::new(false),
        })
    }

    pub fn path(&self) -> &Path {
        &self.path
    }

    pub fn config(&self) -> OperationConfig {
        self.config
    }

    pub fn now_unix_ms(&self) -> u64 {
        self.clock.now_unix_ms()
    }

    /// Returns `true` when unresolved/uncertain operations block new mutations.
    pub fn are_mutations_blocked(&self) -> bool {
        self.mutations_blocked.load(Ordering::SeqCst)
    }

    /// Loads and recovers persisted operation state, promoting any interrupted
    /// `IntentRecorded` entries from a previous process into `Uncertain`.
    pub fn load(&self) -> Result<OperationStoreState, OperationError> {
        let mut guard = self.lock_store()?;
        self.load_and_recover_unlocked(&mut guard)
    }

    /// Ensures the host-local HMAC key exists and returns it for fingerprinting/tickets.
    pub fn hmac_key(&self) -> Result<OperationHmacKey, OperationError> {
        let mut guard = self.lock_store()?;
        if let Some(key) = &guard.cached_hmac_key {
            return Ok(key.clone());
        }
        let state = self.load_and_recover_unlocked(&mut guard)?;
        let key = state.hmac_key().map_err(OperationStoreError::from)?;
        guard.cached_hmac_key = Some(key.clone());
        Ok(key)
    }

    /// Issues a host-assigned, monotonically sequenced, HMAC-bound expiring operation ticket
    /// for `peer_id`, persisting `next_ticket_seq` atomically before returning the ticket.
    pub fn issue_operation_ticket(
        &self,
        peer_id: &PeerId,
    ) -> Result<OperationTicket, OperationError> {
        let mut guard = self.lock_store()?;
        let mut state = self.load_and_recover_unlocked(&mut guard)?;
        let key = state.hmac_key().map_err(OperationStoreError::from)?;
        guard.cached_hmac_key = Some(key.clone());

        let ticket_seq =
            state
                .next_ticket_seq
                .checked_add(1)
                .ok_or(OperationStoreError::Validation(
                    OperationValidationError::InvalidConfig("operation ticket sequence overflow"),
                ))?;
        let operation_id = generate_ticket_operation_id(ticket_seq, &self.rng)?;
        state.next_ticket_seq = ticket_seq;
        self.write_state_unlocked(&state)?;

        let issued_at_unix_ms = self.clock.now_unix_ms();
        let expires_at_unix_ms = issued_at_unix_ms.saturating_add(self.config.operation_ttl_ms);
        Ok(OperationTicket::issue(
            &key,
            peer_id.clone(),
            operation_id,
            ticket_seq,
            issued_at_unix_ms,
            expires_at_unix_ms,
        ))
    }

    /// Verifies a host-issued ticket's HMAC signature and request bindings without mutating store state.
    pub fn verify_ticket(
        &self,
        peer_id: &PeerId,
        operation_id: &OperationId,
        issued_at_unix_ms: u64,
        ticket: &OperationTicket,
    ) -> Result<(), OperationError> {
        let key = self.hmac_key()?;
        ticket.verify(&key, peer_id, operation_id)?;
        if ticket.issued_at_unix_ms != issued_at_unix_ms {
            return Err(OperationError::InvalidInput(
                "ticket issued_at_unix_ms does not match request",
            ));
        }
        Ok(())
    }

    /// Computes the keyed HMAC-SHA256 fingerprint for `(peer_id, server_id, action)`.
    pub fn compute_fingerprint(
        &self,
        peer_id: &PeerId,
        server_id: &ServerId,
        action: &MutationAction,
    ) -> Result<PayloadFingerprint, OperationError> {
        let key = self.hmac_key()?;
        Ok(compute_payload_fingerprint(
            &key, peer_id, server_id, action,
        ))
    }

    /// Persists an `IntentRecorded` record before dispatch, or returns an existing terminal
    /// outcome if this `(peer_id, operation_id)` was already completed within its retention window.
    pub fn prepare_and_record_intent(
        &self,
        peer_id: &PeerId,
        server_id: &ServerId,
        operation_id: &OperationId,
        action: &MutationAction,
        issued_at_unix_ms: u64,
        ticket: &OperationTicket,
    ) -> Result<IntentPreparation, OperationError> {
        let mut guard = self.lock_store()?;
        let mut state = self.load_and_recover_unlocked(&mut guard)?;
        let key = state.hmac_key().map_err(OperationStoreError::from)?;
        guard.cached_hmac_key = Some(key.clone());

        ticket.verify(&key, peer_id, operation_id)?;
        if ticket.issued_at_unix_ms != issued_at_unix_ms {
            return Err(OperationError::InvalidInput(
                "ticket issued_at_unix_ms does not match request",
            ));
        }

        let now_unix_ms = self.clock.now_unix_ms();
        let fingerprint = compute_payload_fingerprint(&key, peer_id, server_id, action);

        if let Some(existing) = state.get(peer_id, operation_id).cloned() {
            verify_payload_fingerprint(&existing.payload_fingerprint, &fingerprint)?;
            if guard
                .uncertain_in_memory
                .contains(&(peer_id.clone(), operation_id.clone()))
                || matches!(existing.state, PersistedOperationPhase::Uncertain)
            {
                return Err(OperationError::UncertainOutcome);
            }
            if existing.is_expired_at(now_unix_ms) {
                return Err(OperationError::Expired);
            }
            return Ok(IntentPreparation::AlreadyTerminal(existing.to_snapshot()));
        }

        let unresolved_count = state.uncertain_count() + guard.uncertain_in_memory.len();
        if self.mutations_blocked.load(Ordering::SeqCst) || unresolved_count > 0 {
            self.mutations_blocked.store(true, Ordering::SeqCst);
            return Err(OperationError::MutationsBlockedUncertainOutcome {
                unresolved_count: unresolved_count.max(1),
            });
        }

        state.validate_ticket_issuance(
            ticket.ticket_seq,
            issued_at_unix_ms,
            ticket.expires_at_unix_ms,
            now_unix_ms,
            self.config,
        )?;
        state.prune_for_capacity(now_unix_ms, self.config.max_retained_operations)?;
        // Re-check watermarks in case pruning an expired/older record moved them past this ticket.
        if ticket.ticket_seq <= state.eviction_watermark_seq
            || issued_at_unix_ms < state.eviction_watermark_unix_ms
        {
            return Err(OperationError::Expired);
        }

        let expires_at_unix_ms = now_unix_ms.saturating_add(self.config.operation_ttl_ms);
        let record = PersistedOperationRecord {
            peer_id: peer_id.clone(),
            operation_id: operation_id.clone(),
            server_id: server_id.clone(),
            action_category: action.category(),
            payload_fingerprint: fingerprint,
            ticket_seq: ticket.ticket_seq,
            issued_at_unix_ms,
            created_at_unix_ms: now_unix_ms,
            expires_at_unix_ms,
            updated_at_unix_ms: now_unix_ms,
            state: PersistedOperationPhase::IntentRecorded,
        };
        state.insert(record);
        self.write_state_unlocked(&state)?;

        Ok(IntentPreparation::IntentRecorded {
            created_at_unix_ms: now_unix_ms,
            fingerprint,
        })
    }

    /// Marks an `IntentRecorded` operation as terminal before dispatch (e.g. `Cancelled` or `Denied`).
    pub fn mark_pre_dispatch_terminal(
        &self,
        peer_id: &PeerId,
        operation_id: &OperationId,
        status: OperationStatus,
    ) -> Result<OperationSnapshot, OperationError> {
        let mut guard = self.lock_store()?;
        let mut state = self.load_and_recover_unlocked(&mut guard)?;
        let now_unix_ms = self.clock.now_unix_ms();

        let record = state
            .get_mut(peer_id, operation_id)
            .ok_or(OperationError::OperationNotFound)?;
        if !matches!(record.state, PersistedOperationPhase::IntentRecorded) {
            return Ok(record.to_snapshot());
        }
        record.state = PersistedOperationPhase::Terminal { status };
        record.updated_at_unix_ms = now_unix_ms.max(record.created_at_unix_ms);
        let snapshot = record.to_snapshot();

        self.write_state_unlocked(&state)?;
        Ok(snapshot)
    }

    /// Persists the final outcome after effect dispatch.
    ///
    /// If persistence fails (or the effect itself returned `Uncertain`), blocks further
    /// mutations and returns [`OperationError::UncertainOutcome`].
    pub fn record_completion(
        &self,
        peer_id: &PeerId,
        operation_id: &OperationId,
        status: OperationStatus,
    ) -> Result<OperationSnapshot, OperationError> {
        let mut guard = self.lock_store()?;
        let mut state = match self.load_and_recover_unlocked(&mut guard) {
            Ok(state) => state,
            Err(err) => {
                guard
                    .uncertain_in_memory
                    .insert((peer_id.clone(), operation_id.clone()));
                self.mutations_blocked.store(true, Ordering::SeqCst);
                let _ = err;
                return Err(OperationError::UncertainOutcome);
            }
        };
        let now_unix_ms = self.clock.now_unix_ms();

        let is_uncertain_outcome = matches!(status, OperationStatus::Uncertain);
        let phase = if is_uncertain_outcome {
            PersistedOperationPhase::Uncertain
        } else {
            PersistedOperationPhase::Terminal { status }
        };

        let Some(record) = state.get_mut(peer_id, operation_id) else {
            guard
                .uncertain_in_memory
                .insert((peer_id.clone(), operation_id.clone()));
            self.mutations_blocked.store(true, Ordering::SeqCst);
            return Err(OperationError::UncertainOutcome);
        };
        record.state = phase;
        record.updated_at_unix_ms = now_unix_ms.max(record.created_at_unix_ms);
        let snapshot = record.to_snapshot();

        if self.write_state_unlocked(&state).is_err() {
            guard
                .uncertain_in_memory
                .insert((peer_id.clone(), operation_id.clone()));
            self.mutations_blocked.store(true, Ordering::SeqCst);
            return Err(OperationError::UncertainOutcome);
        }

        if is_uncertain_outcome {
            self.mutations_blocked.store(true, Ordering::SeqCst);
            return Err(OperationError::UncertainOutcome);
        }

        Ok(snapshot)
    }

    /// Queries an operation strictly scoped to `peer_id`.
    ///
    /// Another peer's operation is never visible and returns [`OperationError::Unavailable`].
    pub fn get_operation(
        &self,
        peer_id: &PeerId,
        operation_id: &OperationId,
    ) -> Result<OperationSnapshot, OperationError> {
        let mut guard = self.lock_store()?;
        let state = self.load_and_recover_unlocked(&mut guard)?;
        let record = state
            .get(peer_id, operation_id)
            .ok_or(OperationError::Unavailable)?;

        let mut snapshot = record.to_snapshot();
        if guard
            .uncertain_in_memory
            .contains(&(peer_id.clone(), operation_id.clone()))
        {
            snapshot.status = OperationStatus::Uncertain;
            return Ok(snapshot);
        }

        if !record.state.is_uncertain() && record.is_expired_at(self.clock.now_unix_ms()) {
            return Err(OperationError::Expired);
        }

        Ok(snapshot)
    }

    /// Lists all unresolved (`Uncertain` or crash-interrupted) operations requiring operator reconciliation.
    pub fn list_unresolved(&self) -> Result<Vec<OperationSnapshot>, OperationError> {
        let mut guard = self.lock_store()?;
        let state = self.load_and_recover_unlocked(&mut guard)?;
        let mut out = Vec::new();

        for ops in state.peers.values() {
            for record in ops.values() {
                let mut snapshot = record.to_snapshot();
                if guard
                    .uncertain_in_memory
                    .contains(&(record.peer_id.clone(), record.operation_id.clone()))
                {
                    snapshot.status = OperationStatus::Uncertain;
                    out.push(snapshot);
                } else if record.state.is_unresolved() {
                    out.push(snapshot);
                }
            }
        }
        Ok(out)
    }

    /// Explicitly reconciles an unresolved operation, clearing the mutation block once none remain.
    pub fn reconcile_unresolved(
        &self,
        peer_id: &PeerId,
        operation_id: &OperationId,
        resolution: ReconciliationResolution,
    ) -> Result<OperationSnapshot, OperationError> {
        let mut guard = self.lock_store()?;
        let mut state = self.load_and_recover_unlocked(&mut guard)?;
        let now_unix_ms = self.clock.now_unix_ms();

        let in_memory_uncertain = guard
            .uncertain_in_memory
            .contains(&(peer_id.clone(), operation_id.clone()));

        let record = state
            .get_mut(peer_id, operation_id)
            .ok_or(OperationError::OperationNotFound)?;
        if !record.state.is_unresolved() && !in_memory_uncertain {
            return Err(OperationError::OperationNotUncertain);
        }

        let terminal_status = resolution.to_terminal_status();
        record.state = PersistedOperationPhase::Terminal {
            status: terminal_status,
        };
        record.updated_at_unix_ms = now_unix_ms.max(record.created_at_unix_ms);
        let snapshot = record.to_snapshot();

        self.write_state_unlocked(&state)?;
        guard
            .uncertain_in_memory
            .remove(&(peer_id.clone(), operation_id.clone()));

        let remaining_unresolved = state.uncertain_count() + guard.uncertain_in_memory.len();
        self.mutations_blocked
            .store(remaining_unresolved > 0, Ordering::SeqCst);

        Ok(snapshot)
    }

    fn lock_store(&self) -> Result<std::sync::MutexGuard<'_, StoreInner>, OperationError> {
        self.lock.lock().map_err(|_| OperationError::LockPoisoned)
    }

    fn load_and_recover_unlocked(
        &self,
        guard: &mut StoreInner,
    ) -> Result<OperationStoreState, OperationError> {
        let Some(bytes) =
            self.backend
                .read_file(&self.path)
                .map_err(|source| OperationStoreError::Io {
                    operation: "read",
                    path: self.path.clone(),
                    source,
                })?
        else {
            let key = match &guard.cached_hmac_key {
                Some(existing) => existing.clone(),
                None => {
                    let generated = OperationHmacKey::generate(&self.rng)?;
                    guard.cached_hmac_key = Some(generated.clone());
                    generated
                }
            };
            let state = OperationStoreState::empty_with_key(&key);
            self.write_state_unlocked(&state)?;
            guard.recovered_on_boot = true;
            return Ok(state);
        };

        let mut state: OperationStoreState = serde_json::from_slice(&bytes).map_err(|source| {
            OperationStoreError::CorruptOperationsFile {
                path: self.path.clone(),
                source,
            }
        })?;

        if let Err(err) = state.validate() {
            return Err(match err {
                OperationValidationError::UnsupportedSchemaVersion { found, supported } => {
                    OperationStoreError::UnsupportedSchemaVersion {
                        path: self.path.clone(),
                        found,
                        supported,
                    }
                    .into()
                }
                other => OperationStoreError::InvalidOperationsState {
                    path: self.path.clone(),
                    source: other,
                }
                .into(),
            });
        }

        if guard.cached_hmac_key.is_none() {
            let key = state.hmac_key().map_err(OperationStoreError::from)?;
            guard.cached_hmac_key = Some(key);
        }

        if !guard.recovered_on_boot {
            let promoted = state.promote_interrupted_intents_to_uncertain();
            if promoted > 0 {
                self.mutations_blocked.store(true, Ordering::SeqCst);
                // Persist promoted Uncertain states when storage is writable; if persistence fails,
                // keep the mutation block active and track them in memory.
                if self.write_state_unlocked(&state).is_err() {
                    for ops in state.peers.values() {
                        for record in ops.values() {
                            if record.state.is_unresolved() {
                                guard
                                    .uncertain_in_memory
                                    .insert((record.peer_id.clone(), record.operation_id.clone()));
                            }
                        }
                    }
                }
            } else if state.uncertain_count() > 0 {
                self.mutations_blocked.store(true, Ordering::SeqCst);
            }
            guard.recovered_on_boot = true;
        } else if state.uncertain_count() > 0 || !guard.uncertain_in_memory.is_empty() {
            self.mutations_blocked.store(true, Ordering::SeqCst);
        }

        Ok(state)
    }

    fn write_state_unlocked(&self, state: &OperationStoreState) -> Result<(), OperationStoreError> {
        state.validate()?;
        let bytes = serde_json::to_vec_pretty(state)?;
        write_atomic_bytes(&self.backend, &self.path, &bytes).map_err(|(operation, source)| {
            OperationStoreError::Io {
                operation,
                path: self.path.clone(),
                source,
            }
        })
    }
}
