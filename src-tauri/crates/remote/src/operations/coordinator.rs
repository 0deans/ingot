use std::collections::HashMap;
use std::sync::{Arc, Mutex};

use tokio::sync::watch;

use super::action::{
    EffectExecutionContext, EffectFailureKind, MutationAction, OperationEffectExecutor,
    PreStartAuthCheck,
};
use super::error::OperationError;
use super::ids::{
    verify_payload_fingerprint, OperationClock, OperationId, OperationRng, OperationTicket,
    PayloadFingerprint, SystemOperationClock, SystemOperationRng,
};
use super::models::{OperationSnapshot, OperationStatus, ReconciliationResolution};
use super::store::{IntentPreparation, OperationStore};
use crate::action::{ActionCategory, SupportedActions};
use crate::audit::{
    AuditClock, AuditError, AuditLog, AuditOutcome, AuditRecordInput, SystemAuditClock,
};
use crate::control::{ControlPolicySource, HostOperationService};
use crate::ids::{PeerId, ServerId};
use crate::manager::CancelToken;
use crate::policy::{authorize, AuthorizationRequest, Decision, DenyReason};
use crate::transport::BoxFuture;
use crate::trust_store::{LocalTrustStorage, TrustStorageBackend};

/// Request submitted to [`OperationCoordinator::submit_operation`].
#[derive(Debug, Clone)]
pub struct SubmitOperationRequest {
    pub peer_id: PeerId,
    pub server_id: ServerId,
    pub operation_id: OperationId,
    pub action: MutationAction,
    pub issued_at_unix_ms: u64,
    pub ticket: OperationTicket,
}

impl SubmitOperationRequest {
    pub fn new(
        peer_id: PeerId,
        server_id: ServerId,
        operation_id: OperationId,
        action: MutationAction,
        issued_at_unix_ms: u64,
        ticket: OperationTicket,
    ) -> Self {
        Self {
            peer_id,
            server_id,
            operation_id,
            action,
            issued_at_unix_ms,
            ticket,
        }
    }

    pub fn from_ticket(
        server_id: ServerId,
        action: MutationAction,
        ticket: OperationTicket,
    ) -> Self {
        Self {
            peer_id: ticket.peer_id.clone(),
            server_id,
            operation_id: ticket.operation_id.clone(),
            action,
            issued_at_unix_ms: ticket.issued_at_unix_ms,
            ticket,
        }
    }
}

/// Optional deterministic lifecycle hook used in tests to place barriers between
/// durable intent persistence, auth recheck, and effect dispatch.
pub trait OperationLifecycleHook: Send + Sync {
    fn after_intent_recorded(
        &self,
        _peer_id: &PeerId,
        _operation_id: &OperationId,
    ) -> BoxFuture<'_, ()> {
        Box::pin(async {})
    }

    fn before_dispatch(&self, _peer_id: &PeerId, _operation_id: &OperationId) -> BoxFuture<'_, ()> {
        Box::pin(async {})
    }
}

/// Default no-op lifecycle hook for production [`OperationCoordinator`] instances.
#[derive(Debug, Default, Clone, Copy)]
pub struct NoopOperationLifecycleHook;

impl OperationLifecycleHook for NoopOperationLifecycleHook {}

#[derive(Clone)]
struct InFlightEntry {
    fingerprint: PayloadFingerprint,
    snapshot_meta: OperationSnapshot,
    result_rx: watch::Receiver<Option<Result<OperationSnapshot, InFlightFailure>>>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum InFlightFailure {
    Cancelled,
    Denied(crate::policy::DenyReason),
    Expired,
    PayloadMismatch,
    RateLimited { retry_after_ms: Option<u64> },
    UncertainOutcome,
    StorageFailure,
    PolicyUnavailable,
    PolicyStorageFailure,
    InvalidInput(&'static str),
}

impl InFlightFailure {
    fn from_operation_error(err: &OperationError) -> Self {
        match err {
            OperationError::Cancelled => Self::Cancelled,
            OperationError::Denied(reason) => Self::Denied(*reason),
            OperationError::Expired => Self::Expired,
            OperationError::PayloadMismatch => Self::PayloadMismatch,
            OperationError::RateLimited { retry_after_ms } => Self::RateLimited {
                retry_after_ms: *retry_after_ms,
            },
            OperationError::UncertainOutcome
            | OperationError::MutationsBlockedUncertainOutcome { .. } => Self::UncertainOutcome,
            OperationError::PolicyFailure(crate::control::ControlPolicyError::InboundHalted) => {
                Self::PolicyUnavailable
            }
            OperationError::PolicyFailure(crate::control::ControlPolicyError::StorageFailure) => {
                Self::PolicyStorageFailure
            }
            OperationError::InvalidInput(msg) => Self::InvalidInput(msg),
            _ => Self::StorageFailure,
        }
    }

    fn into_operation_error(self) -> OperationError {
        match self {
            Self::Cancelled => OperationError::Cancelled,
            Self::Denied(reason) => OperationError::Denied(reason),
            Self::Expired => OperationError::Expired,
            Self::PayloadMismatch => OperationError::PayloadMismatch,
            Self::RateLimited { retry_after_ms } => OperationError::RateLimited { retry_after_ms },
            Self::UncertainOutcome => OperationError::UncertainOutcome,
            Self::PolicyUnavailable => {
                OperationError::PolicyFailure(crate::control::ControlPolicyError::InboundHalted)
            }
            Self::PolicyStorageFailure => {
                OperationError::PolicyFailure(crate::control::ControlPolicyError::StorageFailure)
            }
            Self::InvalidInput(msg) => OperationError::InvalidInput(msg),
            Self::StorageFailure => OperationError::InvalidInput("in-flight storage failure"),
        }
    }
}

struct ReservationGuard<B, COp, R, CAudit>
where
    B: TrustStorageBackend + 'static,
    COp: OperationClock + 'static,
    R: OperationRng + 'static,
    CAudit: AuditClock + 'static,
{
    key: (PeerId, OperationId),
    server_id: ServerId,
    action_category: crate::action::ActionCategory,
    in_flight: Arc<Mutex<HashMap<(PeerId, OperationId), InFlightEntry>>>,
    result_tx: watch::Sender<Option<Result<OperationSnapshot, InFlightFailure>>>,
    store: Arc<OperationStore<B, COp, R>>,
    audit: Arc<AuditLog<B, CAudit>>,
    intent_recorded: bool,
    dispatched: bool,
    finalized: bool,
}

impl<B, COp, R, CAudit> ReservationGuard<B, COp, R, CAudit>
where
    B: TrustStorageBackend + 'static,
    COp: OperationClock + 'static,
    R: OperationRng + 'static,
    CAudit: AuditClock + 'static,
{
    fn finish_with(&mut self, outcome: Result<OperationSnapshot, InFlightFailure>) {
        if let Ok(mut map) = self.in_flight.lock() {
            map.remove(&self.key);
        }
        let _ = self.result_tx.send(Some(outcome));
        self.finalized = true;
    }

    fn into_dispatched_owner(mut self) -> DispatchedOwner<B, COp, R, CAudit> {
        self.dispatched = true;
        self.finalized = true;
        DispatchedOwner {
            key: self.key.clone(),
            server_id: self.server_id.clone(),
            action_category: self.action_category,
            in_flight: self.in_flight.clone(),
            result_tx: self.result_tx.clone(),
            store: self.store.clone(),
            audit: self.audit.clone(),
            completed: false,
        }
    }
}

impl<B, COp, R, CAudit> Drop for ReservationGuard<B, COp, R, CAudit>
where
    B: TrustStorageBackend + 'static,
    COp: OperationClock + 'static,
    R: OperationRng + 'static,
    CAudit: AuditClock + 'static,
{
    fn drop(&mut self) {
        if self.finalized || self.dispatched {
            return;
        }
        if let Ok(mut map) = self.in_flight.lock() {
            map.remove(&self.key);
        }
        if self.intent_recorded {
            let _ = self.store.mark_pre_dispatch_terminal(
                &self.key.0,
                &self.key.1,
                OperationStatus::Cancelled,
            );
            let _ = self.audit.record(AuditRecordInput {
                peer_id: self.key.0.clone(),
                server_id: Some(self.server_id.clone()),
                operation_id: Some(self.key.1.clone()),
                action_category: self.action_category,
                outcome: AuditOutcome::Cancelled,
            });
        }
        let _ = self.result_tx.send(Some(Err(InFlightFailure::Cancelled)));
    }
}

struct DispatchedOwner<B, COp, R, CAudit>
where
    B: TrustStorageBackend + 'static,
    COp: OperationClock + 'static,
    R: OperationRng + 'static,
    CAudit: AuditClock + 'static,
{
    key: (PeerId, OperationId),
    server_id: ServerId,
    action_category: crate::action::ActionCategory,
    in_flight: Arc<Mutex<HashMap<(PeerId, OperationId), InFlightEntry>>>,
    result_tx: watch::Sender<Option<Result<OperationSnapshot, InFlightFailure>>>,
    store: Arc<OperationStore<B, COp, R>>,
    audit: Arc<AuditLog<B, CAudit>>,
    completed: bool,
}

impl<B, COp, R, CAudit> DispatchedOwner<B, COp, R, CAudit>
where
    B: TrustStorageBackend + 'static,
    COp: OperationClock + 'static,
    R: OperationRng + 'static,
    CAudit: AuditClock + 'static,
{
    fn finish(mut self, outcome: Result<OperationSnapshot, InFlightFailure>) {
        if let Ok(mut map) = self.in_flight.lock() {
            map.remove(&self.key);
        }
        let _ = self.result_tx.send(Some(outcome));
        self.completed = true;
    }
}

impl<B, COp, R, CAudit> Drop for DispatchedOwner<B, COp, R, CAudit>
where
    B: TrustStorageBackend + 'static,
    COp: OperationClock + 'static,
    R: OperationRng + 'static,
    CAudit: AuditClock + 'static,
{
    fn drop(&mut self) {
        if self.completed {
            return;
        }
        let _ = self
            .store
            .record_completion(&self.key.0, &self.key.1, OperationStatus::Uncertain);
        let _ = self.audit.record(AuditRecordInput {
            peer_id: self.key.0.clone(),
            server_id: Some(self.server_id.clone()),
            operation_id: Some(self.key.1.clone()),
            action_category: self.action_category,
            outcome: AuditOutcome::Uncertain,
        });
        if let Ok(mut map) = self.in_flight.lock() {
            map.remove(&self.key);
        }
        let _ = self
            .result_tx
            .send(Some(Err(InFlightFailure::UncertainOutcome)));
    }
}

/// Host-side coordinator enforcing D1 mutation lifecycle:
/// `Validate -> Authorize -> Reserve -> Record Intent -> Recheck Auth -> Dispatch -> Record Result`.
pub struct OperationCoordinator<
    B = LocalTrustStorage,
    COp = SystemOperationClock,
    R = SystemOperationRng,
    CAudit = SystemAuditClock,
> where
    B: TrustStorageBackend + 'static,
    COp: OperationClock + 'static,
    R: OperationRng + 'static,
    CAudit: AuditClock + 'static,
{
    store: Arc<OperationStore<B, COp, R>>,
    audit: Arc<AuditLog<B, CAudit>>,
    policy_source: Arc<dyn ControlPolicySource>,
    host_enabled: Arc<dyn Fn() -> bool + Send + Sync>,
    supported_actions: Arc<dyn Fn(&ServerId) -> SupportedActions + Send + Sync>,
    executor: Arc<dyn OperationEffectExecutor>,
    hook: Arc<dyn OperationLifecycleHook>,
    in_flight: Arc<Mutex<HashMap<(PeerId, OperationId), InFlightEntry>>>,
}

impl<B, COp, R, CAudit> OperationCoordinator<B, COp, R, CAudit>
where
    B: TrustStorageBackend + 'static,
    COp: OperationClock + 'static,
    R: OperationRng + 'static,
    CAudit: AuditClock + 'static,
{
    pub fn new(
        store: Arc<OperationStore<B, COp, R>>,
        audit: Arc<AuditLog<B, CAudit>>,
        policy_source: Arc<dyn ControlPolicySource>,
        host_enabled: Arc<dyn Fn() -> bool + Send + Sync>,
        supported_actions: Arc<dyn Fn(&ServerId) -> SupportedActions + Send + Sync>,
        executor: Arc<dyn OperationEffectExecutor>,
    ) -> Self {
        Self::with_hook(
            store,
            audit,
            policy_source,
            host_enabled,
            supported_actions,
            executor,
            Arc::new(NoopOperationLifecycleHook),
        )
    }

    pub fn with_hook(
        store: Arc<OperationStore<B, COp, R>>,
        audit: Arc<AuditLog<B, CAudit>>,
        policy_source: Arc<dyn ControlPolicySource>,
        host_enabled: Arc<dyn Fn() -> bool + Send + Sync>,
        supported_actions: Arc<dyn Fn(&ServerId) -> SupportedActions + Send + Sync>,
        executor: Arc<dyn OperationEffectExecutor>,
        hook: Arc<dyn OperationLifecycleHook>,
    ) -> Self {
        Self {
            store,
            audit,
            policy_source,
            host_enabled,
            supported_actions,
            executor,
            hook,
            in_flight: Arc::new(Mutex::new(HashMap::new())),
        }
    }

    pub fn store(&self) -> &Arc<OperationStore<B, COp, R>> {
        &self.store
    }

    pub fn audit(&self) -> &Arc<AuditLog<B, CAudit>> {
        &self.audit
    }

    pub fn are_mutations_blocked(&self) -> bool {
        self.store.are_mutations_blocked()
    }

    /// Issues a host-assigned, HMAC-bound expiring operation ticket for an enabled host
    /// and paired known peer.
    pub async fn issue_operation_ticket(
        &self,
        peer_id: &PeerId,
    ) -> Result<OperationTicket, OperationError> {
        if !(self.host_enabled)() {
            return Err(OperationError::Denied(DenyReason::HostDisabled));
        }
        let snapshot = self
            .policy_source
            .load_policy_snapshot()
            .await
            .map_err(OperationError::PolicyFailure)?;
        if !(self.host_enabled)() {
            return Err(OperationError::Denied(DenyReason::HostDisabled));
        }
        if !snapshot.policy.has_peer(peer_id) {
            return Err(OperationError::Denied(DenyReason::UnknownPeer));
        }
        self.store.issue_operation_ticket(peer_id)
    }

    pub fn list_unresolved_operations(&self) -> Result<Vec<OperationSnapshot>, OperationError> {
        self.store.list_unresolved()
    }

    /// Reconciles an unresolved operation, persisting the operator-confirmed status and
    /// recording the corresponding audit outcome.
    pub fn reconcile_unresolved_operation(
        &self,
        peer_id: &PeerId,
        operation_id: &OperationId,
        resolution: ReconciliationResolution,
    ) -> Result<OperationSnapshot, OperationError> {
        let snapshot = self
            .store
            .reconcile_unresolved(peer_id, operation_id, resolution)?;
        let audit_outcome = status_to_audit_outcome(snapshot.status);
        self.audit.record(AuditRecordInput {
            peer_id: snapshot.peer_id.clone(),
            server_id: Some(snapshot.server_id.clone()),
            operation_id: Some(snapshot.operation_id.clone()),
            action_category: snapshot.action_category,
            outcome: audit_outcome,
        })?;
        Ok(snapshot)
    }

    /// Queries an operation outcome strictly scoped to `peer_id`.
    pub fn get_operation(
        &self,
        peer_id: &PeerId,
        operation_id: &OperationId,
    ) -> Result<OperationSnapshot, OperationError> {
        {
            let map = self
                .in_flight
                .lock()
                .map_err(|_| OperationError::LockPoisoned)?;
            if let Some(entry) = map.get(&(peer_id.clone(), operation_id.clone())) {
                return Ok(entry.snapshot_meta.clone());
            }
        }
        self.store.get_operation(peer_id, operation_id)
    }

    /// Executes the full D1 mutation lifecycle with deduplication, durable intent,
    /// pre-dispatch cancellation, and host-owned post-dispatch completion.
    pub async fn submit_operation(
        &self,
        request: SubmitOperationRequest,
        cancel_token: Option<CancelToken>,
    ) -> Result<OperationSnapshot, OperationError> {
        // 1. Validate
        request.action.validate()?;
        if is_cancelled(cancel_token.as_ref()) {
            return Err(OperationError::Cancelled);
        }

        // Ensure store is recovered/initialized before checking fingerprint or authorization.
        let fingerprint = self.store.compute_fingerprint(
            &request.peer_id,
            &request.server_id,
            &request.action,
        )?;

        // 2. Authorize (initial check before acquiring any reservation)
        let _initial_revision = self
            .authorize_and_audit_denial(
                &request.peer_id,
                &request.server_id,
                Some(&request.operation_id),
                request.action.category(),
            )
            .await?;

        if is_cancelled(cancel_token.as_ref()) {
            return Err(OperationError::Cancelled);
        }

        // Verify host-issued ticket signature and bindings before reserving or recording intent.
        self.store.verify_ticket(
            &request.peer_id,
            &request.operation_id,
            request.issued_at_unix_ms,
            &request.ticket,
        )?;

        // 3. Reserve (deduplicate concurrent submissions for same (peer_id, operation_id))
        let mut reservation = match self.acquire_or_join_reservation(&request, fingerprint)? {
            ReservationAction::Join(rx) => {
                return await_joined_result(rx, cancel_token).await;
            }
            ReservationAction::Owned(guard) => guard,
        };

        // 4. Record Intent (durably on disk before dispatch)
        let preparation = match self.store.prepare_and_record_intent(
            &request.peer_id,
            &request.server_id,
            &request.operation_id,
            &request.action,
            request.issued_at_unix_ms,
            &request.ticket,
        ) {
            Ok(prep) => prep,
            Err(err) => {
                reservation.finish_with(Err(InFlightFailure::from_operation_error(&err)));
                return Err(err);
            }
        };

        match preparation {
            IntentPreparation::AlreadyTerminal(snapshot) => {
                reservation.finish_with(Ok(snapshot.clone()));
                return Ok(snapshot);
            }
            IntentPreparation::IntentRecorded { .. } => {
                reservation.intent_recorded = true;
            }
        }

        // Record Accepted in audit log; fail closed before dispatch if audit cannot persist.
        if let Err(audit_err) = self.audit.record(AuditRecordInput {
            peer_id: request.peer_id.clone(),
            server_id: Some(request.server_id.clone()),
            operation_id: Some(request.operation_id.clone()),
            action_category: request.action.category(),
            outcome: AuditOutcome::Accepted,
        }) {
            let _ = self.store.mark_pre_dispatch_terminal(
                &request.peer_id,
                &request.operation_id,
                OperationStatus::Cancelled,
            );
            let op_err = OperationError::Audit(audit_err);
            reservation.finish_with(Err(InFlightFailure::from_operation_error(&op_err)));
            return Err(op_err);
        }

        // Optional deterministic test barrier after intent persistence.
        if !run_cancellable_hook(
            self.hook
                .after_intent_recorded(&request.peer_id, &request.operation_id),
            cancel_token.as_ref(),
        )
        .await
        {
            return self.cancel_before_dispatch(reservation, &request);
        }

        // 5. Recheck Auth & Cancellation right before dispatch
        let grant_revision = match self
            .authorize_and_audit_denial(
                &request.peer_id,
                &request.server_id,
                Some(&request.operation_id),
                request.action.category(),
            )
            .await
        {
            Ok(rev) => rev,
            Err(err) => {
                if matches!(err, OperationError::Denied(_)) {
                    let _ = self.store.mark_pre_dispatch_terminal(
                        &request.peer_id,
                        &request.operation_id,
                        OperationStatus::Denied,
                    );
                } else {
                    let _ = self.store.mark_pre_dispatch_terminal(
                        &request.peer_id,
                        &request.operation_id,
                        OperationStatus::Cancelled,
                    );
                }
                reservation.finish_with(Err(InFlightFailure::from_operation_error(&err)));
                return Err(err);
            }
        };

        if !run_cancellable_hook(
            self.hook
                .before_dispatch(&request.peer_id, &request.operation_id),
            cancel_token.as_ref(),
        )
        .await
        {
            return self.cancel_before_dispatch(reservation, &request);
        }

        // 6. Dispatch Effect (host-owned spawned task; survives caller cancellation/drop)
        let mut waiter_rx = reservation.result_tx.subscribe();
        let owner = reservation.into_dispatched_owner();
        let executor = self.executor.clone();
        let store = self.store.clone();
        let audit = self.audit.clone();
        let peer_id = request.peer_id.clone();
        let server_id = request.server_id.clone();
        let operation_id = request.operation_id.clone();
        let action_category = request.action.category();
        let pre_start_check: Arc<dyn PreStartAuthCheck> = Arc::new(CoordinatorPreStartAuthCheck {
            peer_id: peer_id.clone(),
            server_id: server_id.clone(),
            operation_id: operation_id.clone(),
            expected_action: action_category,
            store: Arc::clone(&store),
            policy_source: Arc::clone(&self.policy_source),
            host_enabled: Arc::clone(&self.host_enabled),
            supported_actions: Arc::clone(&self.supported_actions),
            in_flight: Arc::clone(&self.in_flight),
        });
        let exec_ctx = EffectExecutionContext {
            peer_id: peer_id.clone(),
            server_id: server_id.clone(),
            operation_id: operation_id.clone(),
            action: request.action,
            grant_revision,
            pre_start_check: Some(pre_start_check),
        };

        tokio::spawn(async move {
            let outcome = executor.execute(exec_ctx).await;
            let status = OperationStatus::from(outcome);
            let completion = store.record_completion(&peer_id, &operation_id, status);
            match completion {
                Ok(snapshot) => {
                    let _ = audit.record(AuditRecordInput {
                        peer_id,
                        server_id: Some(server_id),
                        operation_id: Some(operation_id),
                        action_category,
                        outcome: status_to_audit_outcome(snapshot.status),
                    });
                    owner.finish(Ok(snapshot));
                }
                Err(err) => {
                    let _ = audit.record(AuditRecordInput {
                        peer_id,
                        server_id: Some(server_id),
                        operation_id: Some(operation_id),
                        action_category,
                        outcome: AuditOutcome::Uncertain,
                    });
                    owner.finish(Err(InFlightFailure::from_operation_error(&err)));
                }
            }
        });

        await_joined_result_from_ref(&mut waiter_rx, cancel_token).await
    }

    fn cancel_before_dispatch(
        &self,
        mut reservation: ReservationGuard<B, COp, R, CAudit>,
        request: &SubmitOperationRequest,
    ) -> Result<OperationSnapshot, OperationError> {
        let _ = self.store.mark_pre_dispatch_terminal(
            &request.peer_id,
            &request.operation_id,
            OperationStatus::Cancelled,
        );
        let _ = self.audit.record(AuditRecordInput {
            peer_id: request.peer_id.clone(),
            server_id: Some(request.server_id.clone()),
            operation_id: Some(request.operation_id.clone()),
            action_category: request.action.category(),
            outcome: AuditOutcome::Cancelled,
        });
        reservation.finish_with(Err(InFlightFailure::Cancelled));
        Err(OperationError::Cancelled)
    }

    async fn authorize_and_audit_denial(
        &self,
        peer_id: &PeerId,
        server_id: &ServerId,
        operation_id: Option<&OperationId>,
        action_category: crate::action::ActionCategory,
    ) -> Result<crate::trust_store::GrantRevision, OperationError> {
        let snapshot = self
            .policy_source
            .load_policy_snapshot()
            .await
            .map_err(OperationError::PolicyFailure)?;

        let supported = (self.supported_actions)(server_id);
        let decision = authorize(AuthorizationRequest {
            host_enabled: (self.host_enabled)(),
            peer_id,
            server_id,
            action: action_category,
            policy: &snapshot.policy,
            supported: &supported,
        });

        match decision {
            Decision::Allowed => Ok(snapshot.grant_revision),
            Decision::Denied(reason) => {
                self.audit.record(AuditRecordInput {
                    peer_id: peer_id.clone(),
                    server_id: Some(server_id.clone()),
                    operation_id: operation_id.cloned(),
                    action_category,
                    outcome: AuditOutcome::Denied,
                })?;
                Err(OperationError::Denied(reason))
            }
        }
    }

    fn acquire_or_join_reservation(
        &self,
        request: &SubmitOperationRequest,
        fingerprint: PayloadFingerprint,
    ) -> Result<ReservationAction<B, COp, R, CAudit>, OperationError> {
        let key = (request.peer_id.clone(), request.operation_id.clone());
        let mut map = self
            .in_flight
            .lock()
            .map_err(|_| OperationError::LockPoisoned)?;

        if let Some(existing) = map.get(&key) {
            verify_payload_fingerprint(&existing.fingerprint, &fingerprint)?;
            return Ok(ReservationAction::Join(existing.result_rx.clone()));
        }

        let now = self.store.now_unix_ms();
        let expires_at = now.saturating_add(self.store.config().operation_ttl_ms);
        let snapshot_meta = OperationSnapshot {
            peer_id: request.peer_id.clone(),
            operation_id: request.operation_id.clone(),
            server_id: request.server_id.clone(),
            action_category: request.action.category(),
            status: OperationStatus::Pending,
            outcome_detail: None,
            issued_at_unix_ms: request.issued_at_unix_ms,
            created_at_unix_ms: now,
            expires_at_unix_ms: expires_at,
            updated_at_unix_ms: now,
        };

        let (result_tx, result_rx) = watch::channel(None);
        map.insert(
            key.clone(),
            InFlightEntry {
                fingerprint,
                snapshot_meta,
                result_rx,
            },
        );

        Ok(ReservationAction::Owned(ReservationGuard {
            key,
            server_id: request.server_id.clone(),
            action_category: request.action.category(),
            in_flight: self.in_flight.clone(),
            result_tx,
            store: self.store.clone(),
            audit: self.audit.clone(),
            intent_recorded: false,
            dispatched: false,
            finalized: false,
        }))
    }
}

impl<B, COp, R, CAudit> HostOperationService for OperationCoordinator<B, COp, R, CAudit>
where
    B: TrustStorageBackend + 'static,
    COp: OperationClock + 'static,
    R: OperationRng + 'static,
    CAudit: AuditClock + 'static,
{
    fn issue_operation_ticket(
        &self,
        peer_id: &PeerId,
    ) -> BoxFuture<'_, Result<OperationTicket, OperationError>> {
        let peer_id = peer_id.clone();
        Box::pin(async move { OperationCoordinator::issue_operation_ticket(self, &peer_id).await })
    }

    fn submit_operation(
        &self,
        request: SubmitOperationRequest,
        cancel_token: Option<CancelToken>,
    ) -> BoxFuture<'_, Result<OperationSnapshot, OperationError>> {
        Box::pin(OperationCoordinator::submit_operation(
            self,
            request,
            cancel_token,
        ))
    }

    fn get_operation(
        &self,
        peer_id: &PeerId,
        operation_id: &OperationId,
    ) -> Result<OperationSnapshot, OperationError> {
        OperationCoordinator::get_operation(self, peer_id, operation_id)
    }

    fn record_audit_denial(
        &self,
        peer_id: PeerId,
        server_id: Option<ServerId>,
        operation_id: Option<OperationId>,
        action_category: ActionCategory,
    ) -> Result<(), AuditError> {
        self.audit
            .record(AuditRecordInput {
                peer_id,
                server_id,
                operation_id,
                action_category,
                outcome: AuditOutcome::Denied,
            })
            .map(|_| ())
    }
}

enum ReservationAction<B, COp, R, CAudit>
where
    B: TrustStorageBackend + 'static,
    COp: OperationClock + 'static,
    R: OperationRng + 'static,
    CAudit: AuditClock + 'static,
{
    Owned(ReservationGuard<B, COp, R, CAudit>),
    Join(watch::Receiver<Option<Result<OperationSnapshot, InFlightFailure>>>),
}

fn is_cancelled(cancel_token: Option<&CancelToken>) -> bool {
    cancel_token.is_some_and(CancelToken::is_cancelled)
}

async fn run_cancellable_hook(fut: BoxFuture<'_, ()>, cancel_token: Option<&CancelToken>) -> bool {
    let Some(token) = cancel_token else {
        fut.await;
        return true;
    };
    if token.is_cancelled() {
        return false;
    }
    tokio::select! {
        biased;
        () = token.cancelled() => false,
        () = fut => !token.is_cancelled(),
    }
}

async fn await_joined_result(
    mut rx: watch::Receiver<Option<Result<OperationSnapshot, InFlightFailure>>>,
    cancel_token: Option<CancelToken>,
) -> Result<OperationSnapshot, OperationError> {
    await_joined_result_from_ref(&mut rx, cancel_token).await
}

async fn await_joined_result_from_ref(
    rx: &mut watch::Receiver<Option<Result<OperationSnapshot, InFlightFailure>>>,
    cancel_token: Option<CancelToken>,
) -> Result<OperationSnapshot, OperationError> {
    loop {
        if let Some(outcome) = rx.borrow_and_update().clone() {
            return outcome.map_err(InFlightFailure::into_operation_error);
        }
        if is_cancelled(cancel_token.as_ref()) {
            return Err(OperationError::Cancelled);
        }
        match &cancel_token {
            Some(token) => {
                tokio::select! {
                    biased;
                    () = token.cancelled() => return Err(OperationError::Cancelled),
                    changed = rx.changed() => {
                        if changed.is_err() {
                            return Err(OperationError::UncertainOutcome);
                        }
                    }
                }
            }
            None => {
                if rx.changed().await.is_err() {
                    return Err(OperationError::UncertainOutcome);
                }
            }
        }
    }
}

const fn status_to_audit_outcome(status: OperationStatus) -> AuditOutcome {
    match status {
        OperationStatus::Pending => AuditOutcome::Accepted,
        OperationStatus::Succeeded => AuditOutcome::Succeeded,
        OperationStatus::Failed { .. } => AuditOutcome::Failed,
        OperationStatus::Partial { .. } => AuditOutcome::Partial,
        OperationStatus::Denied => AuditOutcome::Denied,
        OperationStatus::Cancelled => AuditOutcome::Cancelled,
        OperationStatus::Uncertain => AuditOutcome::Uncertain,
    }
}

struct CoordinatorPreStartAuthCheck<B, COp, R>
where
    B: TrustStorageBackend + 'static,
    COp: OperationClock + 'static,
    R: OperationRng + 'static,
{
    peer_id: PeerId,
    server_id: ServerId,
    operation_id: OperationId,
    expected_action: ActionCategory,
    store: Arc<OperationStore<B, COp, R>>,
    policy_source: Arc<dyn ControlPolicySource>,
    host_enabled: Arc<dyn Fn() -> bool + Send + Sync>,
    supported_actions: Arc<dyn Fn(&ServerId) -> SupportedActions + Send + Sync>,
    in_flight: Arc<Mutex<HashMap<(PeerId, OperationId), InFlightEntry>>>,
}

impl<B, COp, R> PreStartAuthCheck for CoordinatorPreStartAuthCheck<B, COp, R>
where
    B: TrustStorageBackend + 'static,
    COp: OperationClock + 'static,
    R: OperationRng + 'static,
{
    fn verify_pre_start(
        &self,
        action: ActionCategory,
    ) -> BoxFuture<'_, Result<crate::trust_store::GrantRevision, EffectFailureKind>> {
        Box::pin(async move {
            let still_in_flight = self
                .in_flight
                .lock()
                .map(|map| map.contains_key(&(self.peer_id.clone(), self.operation_id.clone())))
                .map_err(|_| EffectFailureKind::ExecutionFailed)?;
            if !still_in_flight {
                return Err(EffectFailureKind::Rejected);
            }

            let persisted = self
                .store
                .get_operation(&self.peer_id, &self.operation_id)
                .map_err(|_| EffectFailureKind::ExecutionFailed)?;
            if persisted.status != OperationStatus::Pending
                || persisted.server_id != self.server_id
                || persisted.action_category != self.expected_action
                || action != self.expected_action
            {
                return Err(EffectFailureKind::Rejected);
            }

            if !(self.host_enabled)() {
                return Err(EffectFailureKind::Rejected);
            }

            let snapshot = match self.policy_source.load_policy_snapshot().await {
                Ok(snap) => snap,
                Err(crate::control::ControlPolicyError::InboundHalted) => {
                    return Err(EffectFailureKind::Rejected);
                }
                Err(crate::control::ControlPolicyError::StorageFailure) => {
                    return Err(EffectFailureKind::ExecutionFailed);
                }
            };

            let supported = (self.supported_actions)(&self.server_id);
            let decision = authorize(AuthorizationRequest {
                host_enabled: (self.host_enabled)(),
                peer_id: &self.peer_id,
                server_id: &self.server_id,
                action,
                policy: &snapshot.policy,
                supported: &supported,
            });

            match decision {
                Decision::Allowed => Ok(snapshot.grant_revision),
                Decision::Denied(
                    DenyReason::HostDisabled
                    | DenyReason::UnknownPeer
                    | DenyReason::InsufficientGrant,
                ) => Err(EffectFailureKind::Rejected),
                Decision::Denied(DenyReason::Unavailable) => Err(EffectFailureKind::Unavailable),
                Decision::Denied(DenyReason::Unsupported) => Err(EffectFailureKind::Unsupported),
            }
        })
    }
}
