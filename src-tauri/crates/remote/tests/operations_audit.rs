use std::fs;
use std::io;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicU64, AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use ingot_remote::{
    ActionCategory, AuditClock, AuditConfig, AuditError, AuditLog, AuditOutcome, AuditRecordInput,
    BoxFuture, CancelToken, ControlPolicyError, ControlPolicySnapshot, ControlPolicySource,
    DenyReason, EffectExecutionContext, EffectFailureKind, EffectOutcome, GrantLevel,
    GrantRevision, LocalTrustStorage, MutationAction, OperationClock, OperationConfig,
    OperationCoordinator, OperationEffectExecutor, OperationError, OperationId,
    OperationLifecycleHook, OperationOutcomeDetail, OperationRng, OperationStatus, OperationStore,
    OperationStoreError, OperationTicket, PlayerAdminVerb, ReconciliationResolution,
    RemoteWireError, ServerId, StagedTempFile, SubmitOperationRequest, SupportedActions,
    TrustPolicy, TrustStorageBackend, ValidatedConsoleCommand, ValidatedPlayerTarget,
};
use tokio::sync::{watch, Notify};

const TEST_TIMEOUT: Duration = Duration::from_secs(5);
static TEST_DIR_SEQ: AtomicU64 = AtomicU64::new(0);

struct UniqueTempDir {
    path: PathBuf,
}

impl UniqueTempDir {
    fn new(label: &str) -> Self {
        let seq = TEST_DIR_SEQ.fetch_add(1, Ordering::Relaxed);
        let path = std::env::temp_dir().join(format!(
            "ingot-remote-d1-{label}-{}-{seq}",
            std::process::id()
        ));
        if path.exists() {
            let _ = fs::remove_dir_all(&path);
        }
        fs::create_dir_all(&path).expect("create isolated test tempdir");
        Self { path }
    }

    fn path(&self) -> &Path {
        &self.path
    }
}

impl Drop for UniqueTempDir {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.path);
    }
}

fn peer(fill: &str) -> ingot_remote::PeerId {
    ingot_remote::PeerId::new(fill.repeat(32)).expect("valid peer id")
}

fn server(name: &str) -> ServerId {
    ServerId::new(name).expect("valid server id")
}

fn op_id(name: &str) -> OperationId {
    OperationId::new(name).expect("valid operation id")
}

#[derive(Clone)]
struct FakeClock(Arc<AtomicU64>);

impl FakeClock {
    fn new(initial_ms: u64) -> Self {
        Self(Arc::new(AtomicU64::new(initial_ms)))
    }

    fn set(&self, ms: u64) {
        self.0.store(ms, Ordering::SeqCst);
    }

    fn advance(&self, delta_ms: u64) -> u64 {
        self.0.fetch_add(delta_ms, Ordering::SeqCst) + delta_ms
    }

    fn now(&self) -> u64 {
        self.0.load(Ordering::SeqCst)
    }
}

impl OperationClock for FakeClock {
    fn now_unix_ms(&self) -> u64 {
        self.now()
    }
}

impl AuditClock for FakeClock {
    fn now_unix_ms(&self) -> u64 {
        self.now()
    }
}

#[derive(Clone, Default)]
struct FaultyStorage {
    fail_replace_for_name: Arc<Mutex<Option<String>>>,
    fail_remaining_writes: Arc<AtomicUsize>,
    target_substring: Arc<Mutex<Option<String>>>,
}

impl FaultyStorage {
    fn fail_next_replace(&self, file_name: &str) {
        *self.fail_replace_for_name.lock().expect("lock") = Some(file_name.to_owned());
    }

    fn clear_faults(&self) {
        *self.fail_replace_for_name.lock().expect("lock") = None;
        *self.target_substring.lock().expect("lock") = None;
        self.fail_remaining_writes.store(0, Ordering::SeqCst);
    }

    fn should_fail_replace(&self, destination: &Path) -> bool {
        let mut guard = self.fail_replace_for_name.lock().expect("lock");
        if let Some(target) = guard.as_ref() {
            if destination
                .file_name()
                .and_then(|name| name.to_str())
                .is_some_and(|name| name == target)
            {
                *guard = None;
                return true;
            }
        }
        let target = self.target_substring.lock().expect("lock");
        if let Some(sub) = target.as_ref() {
            if destination
                .file_name()
                .and_then(|name| name.to_str())
                .is_some_and(|name| name.contains(sub))
            {
                let remaining = self.fail_remaining_writes.load(Ordering::SeqCst);
                if remaining > 0 {
                    self.fail_remaining_writes.fetch_sub(1, Ordering::SeqCst);
                    return true;
                }
            }
        }
        false
    }
}

impl TrustStorageBackend for FaultyStorage {
    fn read_file(&self, path: &Path) -> io::Result<Option<Vec<u8>>> {
        LocalTrustStorage.read_file(path)
    }

    fn remove_file(&self, path: &Path) -> io::Result<()> {
        LocalTrustStorage.remove_file(path)
    }

    fn ensure_dir(&self, dir: &Path) -> io::Result<()> {
        LocalTrustStorage.ensure_dir(dir)
    }

    fn stage_temp(&self, parent: &Path, target_name: &str) -> io::Result<StagedTempFile> {
        LocalTrustStorage.stage_temp(parent, target_name)
    }

    fn write_staged(&self, staged: &mut StagedTempFile, bytes: &[u8]) -> io::Result<()> {
        LocalTrustStorage.write_staged(staged, bytes)
    }

    fn flush_staged(&self, staged: &mut StagedTempFile) -> io::Result<()> {
        LocalTrustStorage.flush_staged(staged)
    }

    fn replace_staged(&self, staged: StagedTempFile, destination: &Path) -> io::Result<()> {
        if self.should_fail_replace(destination) {
            return Err(io::Error::new(
                io::ErrorKind::PermissionDenied,
                "injected replace failure",
            ));
        }
        LocalTrustStorage.replace_staged(staged, destination)
    }
}

#[derive(Clone)]
struct MutablePolicySource {
    snapshot: Arc<Mutex<ControlPolicySnapshot>>,
}

impl MutablePolicySource {
    fn new(policy: TrustPolicy) -> Self {
        Self {
            snapshot: Arc::new(Mutex::new(ControlPolicySnapshot {
                policy,
                grant_revision: GrantRevision::new(1),
            })),
        }
    }

    fn update_policy(&self, policy: TrustPolicy) {
        let mut guard = self.snapshot.lock().expect("policy lock");
        guard.policy = policy;
        guard.grant_revision = guard.grant_revision.next().expect("revision");
    }
}

impl ControlPolicySource for MutablePolicySource {
    fn load_policy_snapshot(
        &self,
    ) -> BoxFuture<'_, Result<ControlPolicySnapshot, ControlPolicyError>> {
        let snapshot = self.snapshot.lock().expect("policy lock").clone();
        Box::pin(async move { Ok(snapshot) })
    }
}

struct BarrierExecutor {
    calls: AtomicUsize,
    entered: Notify,
    release_tx: watch::Sender<bool>,
    release_rx: watch::Receiver<bool>,
    hold_on_barrier: AtomicBool,
    finished: Notify,
    outcome: Mutex<EffectOutcome>,
    last_actions: Mutex<Vec<(ServerId, ActionCategory)>>,
}

impl BarrierExecutor {
    fn immediate(outcome: EffectOutcome) -> Self {
        let (release_tx, release_rx) = watch::channel(true);
        Self {
            calls: AtomicUsize::new(0),
            entered: Notify::new(),
            release_tx,
            release_rx,
            hold_on_barrier: AtomicBool::new(false),
            finished: Notify::new(),
            outcome: Mutex::new(outcome),
            last_actions: Mutex::new(Vec::new()),
        }
    }

    fn paused(outcome: EffectOutcome) -> Self {
        let (release_tx, release_rx) = watch::channel(false);
        Self {
            calls: AtomicUsize::new(0),
            entered: Notify::new(),
            release_tx,
            release_rx,
            hold_on_barrier: AtomicBool::new(true),
            finished: Notify::new(),
            outcome: Mutex::new(outcome),
            last_actions: Mutex::new(Vec::new()),
        }
    }

    fn release_all(&self) {
        let _ = self.release_tx.send(true);
    }

    fn call_count(&self) -> usize {
        self.calls.load(Ordering::SeqCst)
    }
}

impl OperationEffectExecutor for BarrierExecutor {
    fn execute(&self, ctx: EffectExecutionContext) -> BoxFuture<'_, EffectOutcome> {
        Box::pin(async move {
            self.calls.fetch_add(1, Ordering::SeqCst);
            self.last_actions
                .lock()
                .expect("actions lock")
                .push((ctx.server_id, ctx.action.category()));
            self.entered.notify_waiters();
            if self.hold_on_barrier.load(Ordering::SeqCst) {
                let mut rx = self.release_rx.clone();
                while !*rx.borrow_and_update() {
                    if rx.changed().await.is_err() {
                        break;
                    }
                }
            }
            let outcome = *self.outcome.lock().expect("outcome lock");
            self.finished.notify_waiters();
            outcome
        })
    }
}

struct BarrierHook {
    pause_after_intent: AtomicBool,
    pause_before_dispatch: AtomicBool,
    after_intent_entered: Notify,
    after_intent_tx: watch::Sender<bool>,
    after_intent_rx: watch::Receiver<bool>,
    before_dispatch_entered: Notify,
    before_dispatch_tx: watch::Sender<bool>,
    before_dispatch_rx: watch::Receiver<bool>,
}

impl BarrierHook {
    fn pause_after_intent() -> Self {
        let (after_intent_tx, after_intent_rx) = watch::channel(false);
        let (before_dispatch_tx, before_dispatch_rx) = watch::channel(true);
        Self {
            pause_after_intent: AtomicBool::new(true),
            pause_before_dispatch: AtomicBool::new(false),
            after_intent_entered: Notify::new(),
            after_intent_tx,
            after_intent_rx,
            before_dispatch_entered: Notify::new(),
            before_dispatch_tx,
            before_dispatch_rx,
        }
    }

    fn pause_before_dispatch() -> Self {
        let (after_intent_tx, after_intent_rx) = watch::channel(true);
        let (before_dispatch_tx, before_dispatch_rx) = watch::channel(false);
        Self {
            pause_after_intent: AtomicBool::new(false),
            pause_before_dispatch: AtomicBool::new(true),
            after_intent_entered: Notify::new(),
            after_intent_tx,
            after_intent_rx,
            before_dispatch_entered: Notify::new(),
            before_dispatch_tx,
            before_dispatch_rx,
        }
    }

    fn release_after_intent(&self) {
        let _ = self.after_intent_tx.send(true);
    }

    fn release_before_dispatch(&self) {
        let _ = self.before_dispatch_tx.send(true);
    }
}

impl OperationLifecycleHook for BarrierHook {
    fn after_intent_recorded(
        &self,
        _peer_id: &ingot_remote::PeerId,
        _operation_id: &OperationId,
    ) -> BoxFuture<'_, ()> {
        Box::pin(async move {
            self.after_intent_entered.notify_waiters();
            if self.pause_after_intent.load(Ordering::SeqCst) {
                let mut rx = self.after_intent_rx.clone();
                while !*rx.borrow_and_update() {
                    if rx.changed().await.is_err() {
                        break;
                    }
                }
            }
        })
    }

    fn before_dispatch(
        &self,
        _peer_id: &ingot_remote::PeerId,
        _operation_id: &OperationId,
    ) -> BoxFuture<'_, ()> {
        Box::pin(async move {
            self.before_dispatch_entered.notify_waiters();
            if self.pause_before_dispatch.load(Ordering::SeqCst) {
                let mut rx = self.before_dispatch_rx.clone();
                while !*rx.borrow_and_update() {
                    if rx.changed().await.is_err() {
                        break;
                    }
                }
            }
        })
    }
}

#[derive(Clone)]
struct FixedRng(u8);

impl OperationRng for FixedRng {
    fn fill_bytes(&self, dest: &mut [u8]) -> Result<(), OperationStoreError> {
        dest.fill(self.0);
        Ok(())
    }
}

fn make_coordinator(
    dir: &Path,
    storage: FaultyStorage,
    clock: FakeClock,
    (op_config, audit_config): (OperationConfig, AuditConfig),
    policy_source: Arc<MutablePolicySource>,
    executor: Arc<dyn OperationEffectExecutor>,
    hook: Arc<dyn OperationLifecycleHook>,
) -> Arc<OperationCoordinator<FaultyStorage, FakeClock, FixedRng, FakeClock>> {
    let store = Arc::new(
        OperationStore::with_backend_clock_rng(
            dir.join("operations.json"),
            storage.clone(),
            clock.clone(),
            FixedRng(0x42),
            op_config,
        )
        .expect("create operation store"),
    );
    let audit = Arc::new(
        AuditLog::with_backend_and_clock(dir.join("audit.json"), storage, clock, audit_config)
            .expect("create audit log"),
    );
    Arc::new(OperationCoordinator::with_hook(
        store,
        audit,
        policy_source,
        Arc::new(|| true),
        Arc::new(|_| SupportedActions::all()),
        executor,
        hook,
    ))
}

#[test]
fn operation_id_and_mutation_validation_rejects_unsafe_inputs() {
    assert!(OperationId::new("").is_err());
    assert!(OperationId::new("a".repeat(129)).is_err());
    assert!(OperationId::new("op with space").is_err());
    assert!(OperationId::new("op/slash").is_err());
    assert!(OperationId::new("..").is_err());
    assert!(OperationId::new("op-123_ABC").is_ok());

    assert!(ValidatedConsoleCommand::new("   ").is_err());
    assert!(ValidatedConsoleCommand::new("say\nhello").is_err());
    assert!(ValidatedConsoleCommand::new("say\rhello").is_err());
    assert!(ValidatedConsoleCommand::new("say\0hello").is_err());
    assert!(ValidatedConsoleCommand::new("say\x1b[31mhi").is_err());
    assert!(ValidatedConsoleCommand::new("/say hello").is_err());
    assert!(ValidatedConsoleCommand::new(" /op Steve").is_err());
    assert!(ValidatedConsoleCommand::new("a".repeat(4097)).is_err());
    let valid_cmd = ValidatedConsoleCommand::new("say secret-value").expect("valid cmd");
    let debug_text = format!("{valid_cmd:?}");
    assert!(!debug_text.contains("secret-value"));

    assert!(ValidatedPlayerTarget::new("").is_err());
    assert!(ValidatedPlayerTarget::new("steve;op").is_err());
    assert!(ValidatedPlayerTarget::new("steve&&op").is_err());
    assert!(ValidatedPlayerTarget::new("steve||op").is_err());
    assert!(ValidatedPlayerTarget::new("steve/alex").is_err());
    assert!(ValidatedPlayerTarget::new("steve\\alex").is_err());
    assert!(ValidatedPlayerTarget::new("steve\nalex").is_err());
    assert!(ValidatedPlayerTarget::new("steve\ralex").is_err());
    assert!(ValidatedPlayerTarget::new("steve\0alex").is_err());
    assert!(ValidatedPlayerTarget::new("steve alex").is_err());
    assert!(ValidatedPlayerTarget::new("/Steve").is_err());
    assert!(ValidatedPlayerTarget::new("@a").is_err());
    assert!(ValidatedPlayerTarget::new("*").is_err());
    assert!(ValidatedPlayerTarget::new("a".repeat(33)).is_err());
    assert!(ValidatedPlayerTarget::new("a".repeat(65)).is_err());
    let valid_name = ValidatedPlayerTarget::new("Steve_123").expect("valid username");
    assert!(valid_name.is_username());
    assert!(!valid_name.is_uuid());
    let valid_uuid =
        ValidatedPlayerTarget::new("550e8400-e29b-41d4-a716-446655440000").expect("valid uuid");
    assert!(valid_uuid.is_uuid());
    assert!(!valid_uuid.is_username());
}

#[tokio::test]
async fn concurrent_identical_submissions_execute_once_and_deduplicate() {
    let dir = UniqueTempDir::new("concurrent-dedup");
    let clock = FakeClock::new(10_000);
    let storage = FaultyStorage::default();
    let peer_a = peer("aa");
    let srv = server("srv-1");

    let mut policy = TrustPolicy::new();
    policy.set_grant(peer_a.clone(), srv.clone(), GrantLevel::Operate);
    let policy_source = Arc::new(MutablePolicySource::new(policy));
    let executor = Arc::new(BarrierExecutor::paused(EffectOutcome::Succeeded));
    let coord = make_coordinator(
        dir.path(),
        storage,
        clock.clone(),
        (OperationConfig::default(), AuditConfig::default()),
        policy_source,
        executor.clone(),
        Arc::new(ingot_remote::NoopOperationLifecycleHook),
    );

    let ticket = coord
        .issue_operation_ticket(&peer_a)
        .await
        .expect("issue ticket");
    let req1 =
        SubmitOperationRequest::from_ticket(srv.clone(), MutationAction::Start, ticket.clone());
    let req2 = req1.clone();

    let c1 = coord.clone();
    let h1 = tokio::spawn(async move { c1.submit_operation(req1, None).await });

    tokio::time::timeout(TEST_TIMEOUT, executor.entered.notified())
        .await
        .expect("task 1 reaches executor");

    // While task 1 is in-flight, task 2 submits the identical operation.
    let c2 = coord.clone();
    let h2 = tokio::spawn(async move { c2.submit_operation(req2, None).await });

    // Confirm query sees Pending while in-flight.
    let in_flight_view = coord
        .get_operation(&peer_a, &ticket.operation_id)
        .expect("in-flight lookup");
    assert_eq!(in_flight_view.status, OperationStatus::Pending);

    executor.release_all();

    let res1 = tokio::time::timeout(TEST_TIMEOUT, h1)
        .await
        .expect("h1 finish")
        .expect("h1 join")
        .expect("h1 ok");
    let res2 = tokio::time::timeout(TEST_TIMEOUT, h2)
        .await
        .expect("h2 finish")
        .expect("h2 join")
        .expect("h2 ok");

    assert_eq!(executor.call_count(), 1);
    assert_eq!(res1.status, OperationStatus::Succeeded);
    assert_eq!(res2.status, OperationStatus::Succeeded);
}

#[tokio::test]
async fn reusing_operation_id_with_changed_payload_is_rejected() {
    let dir = UniqueTempDir::new("payload-mismatch");
    let clock = FakeClock::new(20_000);
    let storage = FaultyStorage::default();
    let peer_a = peer("aa");
    let srv_1 = server("srv-1");
    let srv_2 = server("srv-2");

    let mut policy = TrustPolicy::new();
    policy.set_grant(peer_a.clone(), srv_1.clone(), GrantLevel::Admin);
    policy.set_grant(peer_a.clone(), srv_2.clone(), GrantLevel::Admin);
    let policy_source = Arc::new(MutablePolicySource::new(policy));
    let executor = Arc::new(BarrierExecutor::immediate(EffectOutcome::Succeeded));
    let coord = make_coordinator(
        dir.path(),
        storage,
        clock.clone(),
        (OperationConfig::default(), AuditConfig::default()),
        policy_source,
        executor.clone(),
        Arc::new(ingot_remote::NoopOperationLifecycleHook),
    );

    let ticket = coord
        .issue_operation_ticket(&peer_a)
        .await
        .expect("issue ticket");
    let cmd1 = ValidatedConsoleCommand::new("say first").expect("cmd1");
    let first = SubmitOperationRequest::from_ticket(
        srv_1.clone(),
        MutationAction::ConsoleCommand { command: cmd1 },
        ticket.clone(),
    );
    let snap = coord
        .submit_operation(first, None)
        .await
        .expect("initial operation succeeds");
    assert_eq!(snap.status, OperationStatus::Succeeded);
    assert_eq!(executor.call_count(), 1);

    // Changed console command argument.
    let cmd2 = ValidatedConsoleCommand::new("say second").expect("cmd2");
    let diff_args = SubmitOperationRequest::from_ticket(
        srv_1.clone(),
        MutationAction::ConsoleCommand { command: cmd2 },
        ticket.clone(),
    );
    let err = coord
        .submit_operation(diff_args, None)
        .await
        .expect_err("changed arguments must fail");
    assert!(matches!(err, OperationError::PayloadMismatch));
    assert_eq!(err.to_wire_error(), RemoteWireError::InvalidInput);

    // Changed target server.
    let cmd1_again = ValidatedConsoleCommand::new("say first").expect("cmd1");
    let diff_server = SubmitOperationRequest::from_ticket(
        srv_2.clone(),
        MutationAction::ConsoleCommand {
            command: cmd1_again,
        },
        ticket.clone(),
    );
    assert!(matches!(
        coord.submit_operation(diff_server, None).await,
        Err(OperationError::PayloadMismatch)
    ));

    // Changed action category.
    let diff_action =
        SubmitOperationRequest::from_ticket(srv_1.clone(), MutationAction::Stop, ticket);
    assert!(matches!(
        coord.submit_operation(diff_action, None).await,
        Err(OperationError::PayloadMismatch)
    ));

    assert_eq!(executor.call_count(), 1);
}

#[tokio::test]
async fn intent_write_failure_rejects_mutation_without_dispatching_effect() {
    let dir = UniqueTempDir::new("intent-write-fail");
    let clock = FakeClock::new(30_000);
    let storage = FaultyStorage::default();
    let peer_a = peer("aa");
    let srv = server("srv-1");

    let mut policy = TrustPolicy::new();
    policy.set_grant(peer_a.clone(), srv.clone(), GrantLevel::Operate);
    let policy_source = Arc::new(MutablePolicySource::new(policy));
    let executor = Arc::new(BarrierExecutor::immediate(EffectOutcome::Succeeded));
    let coord = make_coordinator(
        dir.path(),
        storage.clone(),
        clock.clone(),
        (OperationConfig::default(), AuditConfig::default()),
        policy_source,
        executor.clone(),
        Arc::new(ingot_remote::NoopOperationLifecycleHook),
    );

    // Issue ticket first so operations.json exists, then fail the next write (intent write).
    let ticket = coord
        .issue_operation_ticket(&peer_a)
        .await
        .expect("issue ticket");
    storage.fail_next_replace("operations.json");

    let req = SubmitOperationRequest::from_ticket(srv, MutationAction::Start, ticket);
    let err = coord
        .submit_operation(req, None)
        .await
        .expect_err("intent write failure must reject");
    assert!(matches!(err, OperationError::Store(_)));
    assert_eq!(err.to_wire_error(), RemoteWireError::StorageFailure);
    assert_eq!(executor.call_count(), 0);
}

#[tokio::test]
async fn audit_write_failure_pre_dispatch_fails_closed() {
    let dir = UniqueTempDir::new("audit-write-fail");
    let clock = FakeClock::new(35_000);
    let storage = FaultyStorage::default();
    let peer_a = peer("aa");
    let srv = server("srv-1");

    let mut policy = TrustPolicy::new();
    policy.set_grant(peer_a.clone(), srv.clone(), GrantLevel::Operate);
    let policy_source = Arc::new(MutablePolicySource::new(policy));
    let executor = Arc::new(BarrierExecutor::immediate(EffectOutcome::Succeeded));
    let coord = make_coordinator(
        dir.path(),
        storage.clone(),
        clock.clone(),
        (OperationConfig::default(), AuditConfig::default()),
        policy_source,
        executor.clone(),
        Arc::new(ingot_remote::NoopOperationLifecycleHook),
    );

    let ticket = coord
        .issue_operation_ticket(&peer_a)
        .await
        .expect("issue ticket");
    storage.fail_next_replace("audit.json");
    let req = SubmitOperationRequest::from_ticket(srv, MutationAction::Start, ticket);
    let err = coord
        .submit_operation(req, None)
        .await
        .expect_err("audit failure must fail closed");
    assert!(matches!(err, OperationError::Audit(_)));
    assert_eq!(executor.call_count(), 0);
}

#[tokio::test]
async fn crash_after_intent_surfaces_uncertain_and_blocks_until_reconciled() {
    let dir = UniqueTempDir::new("crash-restart");
    let clock = FakeClock::new(40_000);
    let storage = FaultyStorage::default();
    let peer_a = peer("aa");
    let srv = server("srv-1");

    let mut policy = TrustPolicy::new();
    policy.set_grant(peer_a.clone(), srv.clone(), GrantLevel::Operate);
    let policy_source = Arc::new(MutablePolicySource::new(policy));

    // Instance 1 records IntentRecorded on disk, then hangs/crashes before completion is written.
    let executor1 = Arc::new(BarrierExecutor::paused(EffectOutcome::Succeeded));
    let coord1 = make_coordinator(
        dir.path(),
        storage.clone(),
        clock.clone(),
        (OperationConfig::default(), AuditConfig::default()),
        policy_source.clone(),
        executor1.clone(),
        Arc::new(ingot_remote::NoopOperationLifecycleHook),
    );

    let ticket1 = coord1
        .issue_operation_ticket(&peer_a)
        .await
        .expect("issue ticket1");
    let req1 =
        SubmitOperationRequest::from_ticket(srv.clone(), MutationAction::Stop, ticket1.clone());
    let c1 = coord1.clone();
    let _in_flight_task = tokio::spawn(async move { c1.submit_operation(req1, None).await });
    tokio::time::timeout(TEST_TIMEOUT, executor1.entered.notified())
        .await
        .expect("intent written and effect entered");

    // Simulated restart: brand new OperationCoordinator loading the same operations.json directory.
    let executor2 = Arc::new(BarrierExecutor::immediate(EffectOutcome::Succeeded));
    let coord2 = make_coordinator(
        dir.path(),
        storage,
        clock.clone(),
        (OperationConfig::default(), AuditConfig::default()),
        policy_source,
        executor2.clone(),
        Arc::new(ingot_remote::NoopOperationLifecycleHook),
    );

    let restarted_view = coord2
        .get_operation(&peer_a, &ticket1.operation_id)
        .expect("query after restart");
    assert_eq!(restarted_view.status, OperationStatus::Uncertain);
    assert!(coord2.are_mutations_blocked());

    let unresolved = coord2
        .list_unresolved_operations()
        .expect("list unresolved");
    assert_eq!(unresolved.len(), 1);
    assert_eq!(unresolved[0].operation_id, ticket1.operation_id);

    // New mutations must be blocked until reconciled.
    clock.advance(10);
    let blocked_ticket = coord2
        .issue_operation_ticket(&peer_a)
        .await
        .expect("issue blocked ticket");
    let blocked_req =
        SubmitOperationRequest::from_ticket(srv.clone(), MutationAction::Start, blocked_ticket);
    let blocked_err = coord2
        .submit_operation(blocked_req.clone(), None)
        .await
        .expect_err("blocked while unresolved");
    assert!(matches!(
        blocked_err,
        OperationError::MutationsBlockedUncertainOutcome {
            unresolved_count: 1
        }
    ));
    assert_eq!(
        blocked_err.to_wire_error(),
        RemoteWireError::UncertainOutcome
    );
    assert_eq!(executor2.call_count(), 0);

    // Reconcile the unresolved operation.
    let reconciled = coord2
        .reconcile_unresolved_operation(
            &peer_a,
            &ticket1.operation_id,
            ReconciliationResolution::ConfirmedSucceeded,
        )
        .expect("reconcile succeeds");
    assert_eq!(reconciled.status, OperationStatus::Succeeded);
    assert!(!coord2.are_mutations_blocked());

    // Now further mutations succeed!
    let unblocked = coord2
        .submit_operation(blocked_req, None)
        .await
        .expect("mutations resume after reconciliation");
    assert_eq!(unblocked.status, OperationStatus::Succeeded);
    assert_eq!(executor2.call_count(), 1);

    // Release task 1 cleanup cleanly.
    executor1.release_all();
}

#[tokio::test]
async fn completion_write_failure_surfaces_uncertain_and_blocks_until_reconciled() {
    let dir = UniqueTempDir::new("completion-write-fail");
    let clock = FakeClock::new(50_000);
    let storage = FaultyStorage::default();
    let peer_a = peer("aa");
    let srv = server("srv-1");

    let mut policy = TrustPolicy::new();
    policy.set_grant(peer_a.clone(), srv.clone(), GrantLevel::Operate);
    let policy_source = Arc::new(MutablePolicySource::new(policy));
    let executor = Arc::new(BarrierExecutor::immediate(EffectOutcome::Succeeded));
    let hook = Arc::new(BarrierHook::pause_before_dispatch());
    let coord = make_coordinator(
        dir.path(),
        storage.clone(),
        clock.clone(),
        (OperationConfig::default(), AuditConfig::default()),
        policy_source,
        executor.clone(),
        hook.clone(),
    );

    let ticket1 = coord
        .issue_operation_ticket(&peer_a)
        .await
        .expect("issue ticket1");
    let req1 =
        SubmitOperationRequest::from_ticket(srv.clone(), MutationAction::Start, ticket1.clone());
    let c1 = coord.clone();
    let handle = tokio::spawn(async move { c1.submit_operation(req1, None).await });

    tokio::time::timeout(TEST_TIMEOUT, hook.before_dispatch_entered.notified())
        .await
        .expect("intent written on disk before dispatch");

    // Inject write failure for completion persistence right before dispatch proceeds.
    storage.fail_next_replace("operations.json");
    hook.release_before_dispatch();

    let err = tokio::time::timeout(TEST_TIMEOUT, handle)
        .await
        .expect("finish")
        .expect("join")
        .expect_err("completion write failure surfaces UncertainOutcome");
    assert!(matches!(err, OperationError::UncertainOutcome));
    assert_eq!(err.to_wire_error(), RemoteWireError::UncertainOutcome);
    assert_eq!(executor.call_count(), 1);
    assert!(coord.are_mutations_blocked());

    let view = coord
        .get_operation(&peer_a, &ticket1.operation_id)
        .expect("query uncertain op");
    assert_eq!(view.status, OperationStatus::Uncertain);

    // Clear storage fault so we can issue the next ticket (still blocked by uncertain op).
    storage.clear_faults();
    clock.advance(50);
    let ticket2 = coord
        .issue_operation_ticket(&peer_a)
        .await
        .expect("issue ticket2");
    let req2 = SubmitOperationRequest::from_ticket(srv, MutationAction::Stop, ticket2);
    assert!(matches!(
        coord.submit_operation(req2.clone(), None).await,
        Err(OperationError::MutationsBlockedUncertainOutcome { .. })
    ));
    assert_eq!(executor.call_count(), 1);

    let reconciled = coord
        .reconcile_unresolved_operation(
            &peer_a,
            &ticket1.operation_id,
            ReconciliationResolution::ConfirmedFailed {
                reason: EffectFailureKind::ExecutionFailed,
            },
        )
        .expect("reconcile");
    assert_eq!(
        reconciled.status,
        OperationStatus::Failed {
            reason: EffectFailureKind::ExecutionFailed
        }
    );
    assert!(!coord.are_mutations_blocked());

    let ok2 = coord
        .submit_operation(req2, None)
        .await
        .expect("succeeds after reconciliation");
    assert_eq!(ok2.status, OperationStatus::Succeeded);
    assert_eq!(executor.call_count(), 2);
}

#[tokio::test]
async fn expired_and_evicted_operation_ids_are_never_re_executed() {
    let dir = UniqueTempDir::new("expiry-eviction");
    let clock = FakeClock::new(100_000);
    let storage = FaultyStorage::default();
    let peer_a = peer("aa");
    let srv = server("srv-1");

    let mut policy = TrustPolicy::new();
    policy.set_grant(peer_a.clone(), srv.clone(), GrantLevel::Operate);
    let policy_source = Arc::new(MutablePolicySource::new(policy));
    let executor = Arc::new(BarrierExecutor::immediate(EffectOutcome::Succeeded));

    let op_config = OperationConfig {
        operation_ttl_ms: 10_000,
        max_retained_operations: 2,
        max_clock_skew_ms: 1_000,
    };
    let coord = make_coordinator(
        dir.path(),
        storage.clone(),
        clock.clone(),
        (op_config, AuditConfig::default()),
        policy_source.clone(),
        executor.clone(),
        Arc::new(ingot_remote::NoopOperationLifecycleHook),
    );

    // Submit op1 at t=100_000, op2 at t=101_000, op3 at t=102_000 -> evicts op1, watermark = 100_000.
    let mut tickets = Vec::new();
    for ts in [100_000, 101_000, 102_000] {
        clock.set(ts);
        let ticket = coord
            .issue_operation_ticket(&peer_a)
            .await
            .expect("issue ticket");
        let req =
            SubmitOperationRequest::from_ticket(srv.clone(), MutationAction::Start, ticket.clone());
        coord
            .submit_operation(req, None)
            .await
            .expect("op succeeds");
        tickets.push(ticket);
    }
    let ticket_1 = tickets[0].clone();
    let ticket_3 = tickets[2].clone();
    assert_eq!(executor.call_count(), 3);

    // Even before TTL elapses (t=103_000), replaying evicted ticket_1 is rejected!
    clock.set(103_000);
    let replay_evicted =
        SubmitOperationRequest::from_ticket(srv.clone(), MutationAction::Start, ticket_1);
    assert!(matches!(
        coord.submit_operation(replay_evicted, None).await,
        Err(OperationError::Expired)
    ));
    assert_eq!(executor.call_count(), 3);

    // Host-issued OperationTicket expires once TTL passes.
    let ticket_4 = coord
        .issue_operation_ticket(&peer_a)
        .await
        .expect("issue ticket");
    clock.advance(10_500);
    let expired_ticket_req =
        SubmitOperationRequest::from_ticket(srv, MutationAction::Start, ticket_4);
    assert!(matches!(
        coord.submit_operation(expired_ticket_req, None).await,
        Err(OperationError::Expired)
    ));

    // Retained ticket_3 is also expired at t=113_500 -> rejected as Expired, never re-executed.
    let expired_retained =
        SubmitOperationRequest::from_ticket(server("srv-1"), MutationAction::Start, ticket_3);
    assert!(matches!(
        coord.submit_operation(expired_retained, None).await,
        Err(OperationError::Expired)
    ));
    assert_eq!(executor.call_count(), 3);
}

#[tokio::test]
async fn peer_cannot_query_another_peers_operation_outcome() {
    let dir = UniqueTempDir::new("peer-isolation");
    let clock = FakeClock::new(60_000);
    let storage = FaultyStorage::default();
    let peer_a = peer("aa");
    let peer_b = peer("bb");
    let srv = server("srv-1");

    let mut policy = TrustPolicy::new();
    policy.set_grant(peer_a.clone(), srv.clone(), GrantLevel::Operate);
    policy.set_grant(peer_b.clone(), srv.clone(), GrantLevel::Operate);
    let policy_source = Arc::new(MutablePolicySource::new(policy));
    let executor = Arc::new(BarrierExecutor::immediate(EffectOutcome::Succeeded));
    let coord = make_coordinator(
        dir.path(),
        storage,
        clock.clone(),
        (OperationConfig::default(), AuditConfig::default()),
        policy_source,
        executor,
        Arc::new(ingot_remote::NoopOperationLifecycleHook),
    );

    let ticket = coord
        .issue_operation_ticket(&peer_a)
        .await
        .expect("issue ticket");
    let req = SubmitOperationRequest::from_ticket(srv, MutationAction::Start, ticket.clone());
    coord
        .submit_operation(req, None)
        .await
        .expect("peer A succeeds");

    let peer_a_view = coord
        .get_operation(&peer_a, &ticket.operation_id)
        .expect("peer A sees own outcome");
    assert_eq!(peer_a_view.status, OperationStatus::Succeeded);

    let peer_b_err = coord
        .get_operation(&peer_b, &ticket.operation_id)
        .expect_err("peer B cannot read peer A outcome");
    assert!(matches!(peer_b_err, OperationError::Unavailable));
    assert_eq!(peer_b_err.to_wire_error(), RemoteWireError::Unavailable);
}

#[tokio::test]
async fn cancellation_before_dispatch_cancels_cleanly_while_after_dispatch_completes() {
    let dir = UniqueTempDir::new("cancellation");
    let clock = FakeClock::new(70_000);
    let storage = FaultyStorage::default();
    let peer_a = peer("aa");
    let srv = server("srv-1");

    let mut policy = TrustPolicy::new();
    policy.set_grant(peer_a.clone(), srv.clone(), GrantLevel::Operate);
    let policy_source = Arc::new(MutablePolicySource::new(policy));

    // 1. Cancel BEFORE dispatch barrier.
    let executor1 = Arc::new(BarrierExecutor::immediate(EffectOutcome::Succeeded));
    let hook1 = Arc::new(BarrierHook::pause_before_dispatch());
    let coord1 = make_coordinator(
        dir.path(),
        storage.clone(),
        clock.clone(),
        (OperationConfig::default(), AuditConfig::default()),
        policy_source.clone(),
        executor1.clone(),
        hook1.clone(),
    );

    let cancel_before = CancelToken::new();
    let token_clone = cancel_before.clone();
    let ticket1 = coord1
        .issue_operation_ticket(&peer_a)
        .await
        .expect("issue ticket1");
    let req1 =
        SubmitOperationRequest::from_ticket(srv.clone(), MutationAction::Start, ticket1.clone());
    let c1 = coord1.clone();
    let h1 = tokio::spawn(async move { c1.submit_operation(req1, Some(token_clone)).await });

    tokio::time::timeout(TEST_TIMEOUT, hook1.before_dispatch_entered.notified())
        .await
        .expect("reached pre-dispatch barrier");

    cancel_before.cancel();
    let res1 = tokio::time::timeout(TEST_TIMEOUT, h1)
        .await
        .expect("h1 finished")
        .expect("h1 join");
    assert!(matches!(res1, Err(OperationError::Cancelled)));
    assert_eq!(executor1.call_count(), 0);
    let snap1 = coord1
        .get_operation(&peer_a, &ticket1.operation_id)
        .expect("cancelled op persisted");
    assert_eq!(snap1.status, OperationStatus::Cancelled);

    // 2. Grant downgrade during pre-dispatch gap denies before dispatch.
    let hook2 = Arc::new(BarrierHook::pause_after_intent());
    let coord2 = make_coordinator(
        dir.path(),
        storage.clone(),
        clock.clone(),
        (OperationConfig::default(), AuditConfig::default()),
        policy_source.clone(),
        executor1.clone(),
        hook2.clone(),
    );
    clock.advance(10);
    let ticket2 = coord2
        .issue_operation_ticket(&peer_a)
        .await
        .expect("issue ticket2");
    let req2 = SubmitOperationRequest::from_ticket(srv.clone(), MutationAction::Start, ticket2);
    let c2 = coord2.clone();
    let h2 = tokio::spawn(async move { c2.submit_operation(req2, None).await });
    tokio::time::timeout(TEST_TIMEOUT, hook2.after_intent_entered.notified())
        .await
        .expect("paused after intent");

    let mut downgraded = TrustPolicy::new();
    downgraded.set_grant(peer_a.clone(), srv.clone(), GrantLevel::View);
    policy_source.update_policy(downgraded);
    hook2.release_after_intent();

    let res2 = tokio::time::timeout(TEST_TIMEOUT, h2)
        .await
        .expect("h2 finished")
        .expect("h2 join");
    assert!(matches!(
        res2,
        Err(OperationError::Denied(DenyReason::InsufficientGrant))
    ));
    assert_eq!(executor1.call_count(), 0);

    // Restore Operate grant.
    let mut restored = TrustPolicy::new();
    restored.set_grant(peer_a.clone(), srv.clone(), GrantLevel::Operate);
    policy_source.update_policy(restored);

    // 3. Cancel AFTER dispatch: host owns completion and records Succeeded.
    let executor3 = Arc::new(BarrierExecutor::paused(EffectOutcome::Succeeded));
    let coord3 = make_coordinator(
        dir.path(),
        storage,
        clock.clone(),
        (OperationConfig::default(), AuditConfig::default()),
        policy_source,
        executor3.clone(),
        Arc::new(ingot_remote::NoopOperationLifecycleHook),
    );

    let cancel_after = CancelToken::new();
    let token_after = cancel_after.clone();
    clock.advance(10);
    let ticket3 = coord3
        .issue_operation_ticket(&peer_a)
        .await
        .expect("issue ticket3");
    let req3 = SubmitOperationRequest::from_ticket(srv, MutationAction::Stop, ticket3.clone());
    let c3 = coord3.clone();
    let h3 = tokio::spawn(async move { c3.submit_operation(req3, Some(token_after)).await });

    tokio::time::timeout(TEST_TIMEOUT, executor3.entered.notified())
        .await
        .expect("dispatch entered executor");

    cancel_after.cancel();
    let caller_res = tokio::time::timeout(TEST_TIMEOUT, h3)
        .await
        .expect("caller unblocks on cancel")
        .expect("join");
    assert!(matches!(caller_res, Err(OperationError::Cancelled)));

    // Release host-owned effect execution and wait for completion.
    executor3.release_all();
    tokio::time::timeout(TEST_TIMEOUT, executor3.finished.notified())
        .await
        .expect("executor finished");

    // Poll briefly until spawned completion task flushes to store (no sleep loop; yield + bounded check).
    let mut final_status = OperationStatus::Pending;
    for _ in 0..100 {
        final_status = coord3
            .get_operation(&peer_a, &ticket3.operation_id)
            .expect("query op")
            .status;
        if final_status == OperationStatus::Succeeded {
            break;
        }
        tokio::task::yield_now().await;
    }
    assert_eq!(final_status, OperationStatus::Succeeded);
    assert_eq!(executor3.call_count(), 1);
}

#[tokio::test]
async fn audit_retention_denial_aggregation_pagination_and_privacy_exclusions() {
    let dir = UniqueTempDir::new("audit-privacy");
    let clock = FakeClock::new(80_000);
    let storage = FaultyStorage::default();
    let peer_a = peer("aa");
    let peer_b = peer("bb");
    let srv = server("srv-1");

    // peer_a only has View, peer_b has Admin.
    let mut policy = TrustPolicy::new();
    policy.set_grant(peer_a.clone(), srv.clone(), GrantLevel::View);
    policy.set_grant(peer_b.clone(), srv.clone(), GrantLevel::Admin);
    let policy_source = Arc::new(MutablePolicySource::new(policy));
    let executor = Arc::new(BarrierExecutor::immediate(EffectOutcome::Succeeded));

    let audit_config = AuditConfig {
        max_entries: 4,
        denial_aggregation_window_ms: 5_000,
    };
    let coord = make_coordinator(
        dir.path(),
        storage,
        clock.clone(),
        (OperationConfig::default(), audit_config),
        policy_source,
        executor,
        Arc::new(ingot_remote::NoopOperationLifecycleHook),
    );

    // 4 repeated denials for (peer_a, srv-1, ConsoleCommand) within 5s window -> 1 aggregated entry!
    let secret_denied_cmd = "op super_secret_token_999";
    for _idx in 0..4u64 {
        clock.advance(500);
        let ticket = coord
            .issue_operation_ticket(&peer_a)
            .await
            .expect("issue ticket");
        let req = SubmitOperationRequest::from_ticket(
            srv.clone(),
            MutationAction::ConsoleCommand {
                command: ValidatedConsoleCommand::new(secret_denied_cmd).expect("cmd"),
            },
            ticket,
        );
        let err = coord
            .submit_operation(req, None)
            .await
            .expect_err("View cannot execute ConsoleCommand");
        assert!(matches!(
            err,
            OperationError::Denied(DenyReason::InsufficientGrant)
        ));
    }

    let page = coord
        .audit()
        .list_entries(None, Some(10))
        .expect("list audit");
    assert_eq!(page.entries.len(), 1);
    assert_eq!(page.entries[0].outcome, AuditOutcome::Denied);
    assert_eq!(page.entries[0].repeat_count, 4);
    assert_eq!(page.entries[0].last_seen_unix_ms, clock.now());

    // Advance beyond denial window -> new entry starts.
    clock.advance(6_000);
    coord
        .audit()
        .record(AuditRecordInput {
            peer_id: peer_a.clone(),
            server_id: Some(srv.clone()),
            operation_id: None,
            action_category: ActionCategory::ConsoleCommand,
            outcome: AuditOutcome::Denied,
        })
        .expect("record out-of-window denial");

    // Admin peer executes secret console command + player admin action.
    let secret_allowed_cmd = "whitelist add SecretPlayerXYZ_token_abc";
    clock.advance(100);
    let admin_ticket = coord
        .issue_operation_ticket(&peer_b)
        .await
        .expect("issue admin ticket");
    let admin_req = SubmitOperationRequest::from_ticket(
        srv.clone(),
        MutationAction::ConsoleCommand {
            command: ValidatedConsoleCommand::new(secret_allowed_cmd).expect("cmd"),
        },
        admin_ticket,
    );
    let admin_snap = coord
        .submit_operation(admin_req, None)
        .await
        .expect("admin command succeeds");
    assert_eq!(admin_snap.status, OperationStatus::Succeeded);
    assert_eq!(
        admin_snap.outcome_detail,
        Some(OperationOutcomeDetail::CommandDelivered)
    );

    clock.advance(100);
    let player_ticket = coord
        .issue_operation_ticket(&peer_b)
        .await
        .expect("issue player ticket");
    let player_req = SubmitOperationRequest::from_ticket(
        srv,
        MutationAction::PlayerAdmin {
            verb: PlayerAdminVerb::Kick,
            target: ValidatedPlayerTarget::new("SecretTargetPlayer").expect("target"),
        },
        player_ticket,
    );
    let player_snap = coord
        .submit_operation(player_req, None)
        .await
        .expect("player kick succeeds");
    assert_eq!(player_snap.status, OperationStatus::Succeeded);
    assert_eq!(
        player_snap.outcome_detail,
        Some(OperationOutcomeDetail::CommandDelivered)
    );

    // Verify bounded retention (max_entries = 4) and cursor pagination.
    let page1 = coord.audit().list_entries(None, Some(2)).expect("page 1");
    assert_eq!(page1.total_retained, 4);
    assert_eq!(page1.entries.len(), 2);
    assert!(page1.next_cursor.is_some());

    let page2 = coord
        .audit()
        .list_entries(page1.next_cursor, Some(2))
        .expect("page 2");
    assert_eq!(page2.entries.len(), 2);
    assert!(page2.next_cursor.is_none());
    assert!(page1.entries[0].id > page1.entries[1].id);
    assert!(page1.entries[1].id > page2.entries[0].id);
    assert!(page2.entries[0].id > page2.entries[1].id);

    // Verify raw audit.json and operations.json on disk contain zero command text or targets.
    let audit_raw = fs::read_to_string(dir.path().join("audit.json")).expect("read audit.json");
    let ops_raw =
        fs::read_to_string(dir.path().join("operations.json")).expect("read operations.json");

    for forbidden in [
        "super_secret_token_999",
        "SecretPlayerXYZ_token_abc",
        "SecretTargetPlayer",
        "whitelist add",
    ] {
        assert!(
            !audit_raw.contains(forbidden),
            "audit.json must not contain '{forbidden}'"
        );
        assert!(
            !ops_raw.contains(forbidden),
            "operations.json must not contain '{forbidden}'"
        );
    }

    // Corrupt audit.json must fail cleanly without overwriting damaged file.
    let corrupt_payload = b"{not valid json";
    fs::write(dir.path().join("audit.json"), corrupt_payload).expect("corrupt file");
    let err = coord
        .audit()
        .list_entries(None, Some(10))
        .expect_err("corrupt audit must fail");
    assert!(matches!(err, AuditError::CorruptAuditFile { .. }));
    assert_eq!(
        fs::read(dir.path().join("audit.json")).expect("read back"),
        corrupt_payload
    );
}

#[tokio::test]
async fn dropping_future_before_dispatch_marks_cancelled_and_releases_reservation() {
    let dir = UniqueTempDir::new("drop-before-dispatch");
    let clock = FakeClock::new(90_000);
    let storage = FaultyStorage::default();
    let peer_a = peer("aa");
    let srv = server("srv-1");

    let mut policy = TrustPolicy::new();
    policy.set_grant(peer_a.clone(), srv.clone(), GrantLevel::Operate);
    let policy_source = Arc::new(MutablePolicySource::new(policy));
    let executor = Arc::new(BarrierExecutor::immediate(EffectOutcome::Succeeded));
    let hook = Arc::new(BarrierHook::pause_before_dispatch());
    let coord = make_coordinator(
        dir.path(),
        storage,
        clock.clone(),
        (OperationConfig::default(), AuditConfig::default()),
        policy_source,
        executor.clone(),
        hook.clone(),
    );

    let ticket = coord
        .issue_operation_ticket(&peer_a)
        .await
        .expect("issue ticket");
    let req = SubmitOperationRequest::from_ticket(srv, MutationAction::Start, ticket.clone());
    let c = coord.clone();
    let handle = tokio::spawn(async move { c.submit_operation(req, None).await });

    tokio::time::timeout(TEST_TIMEOUT, hook.before_dispatch_entered.notified())
        .await
        .expect("paused before dispatch");

    handle.abort();
    let join_res = handle.await;
    assert!(join_res.is_err());

    assert_eq!(executor.call_count(), 0);
    let snap = coord
        .get_operation(&peer_a, &ticket.operation_id)
        .expect("cancelled state persisted on drop");
    assert_eq!(snap.status, OperationStatus::Cancelled);
}

#[tokio::test]
async fn concurrent_in_flight_payload_mismatch_is_rejected_without_disrupting_owner() {
    let dir = UniqueTempDir::new("inflight-mismatch");
    let clock = FakeClock::new(95_000);
    let storage = FaultyStorage::default();
    let peer_a = peer("aa");
    let srv = server("srv-1");

    let mut policy = TrustPolicy::new();
    policy.set_grant(peer_a.clone(), srv.clone(), GrantLevel::Admin);
    let policy_source = Arc::new(MutablePolicySource::new(policy));
    let executor = Arc::new(BarrierExecutor::paused(EffectOutcome::Succeeded));
    let coord = make_coordinator(
        dir.path(),
        storage,
        clock.clone(),
        (OperationConfig::default(), AuditConfig::default()),
        policy_source,
        executor.clone(),
        Arc::new(ingot_remote::NoopOperationLifecycleHook),
    );

    let ticket = coord
        .issue_operation_ticket(&peer_a)
        .await
        .expect("issue ticket");
    let req1 = SubmitOperationRequest::from_ticket(
        srv.clone(),
        MutationAction::ConsoleCommand {
            command: ValidatedConsoleCommand::new("say alpha").expect("cmd"),
        },
        ticket.clone(),
    );
    let c1 = coord.clone();
    let h1 = tokio::spawn(async move { c1.submit_operation(req1, None).await });

    tokio::time::timeout(TEST_TIMEOUT, executor.entered.notified())
        .await
        .expect("task 1 inside executor");

    let req_mismatch = SubmitOperationRequest::from_ticket(
        srv,
        MutationAction::ConsoleCommand {
            command: ValidatedConsoleCommand::new("say beta").expect("cmd"),
        },
        ticket,
    );
    let err = coord
        .submit_operation(req_mismatch, None)
        .await
        .expect_err("in-flight mismatch must reject");
    assert!(matches!(err, OperationError::PayloadMismatch));

    executor.release_all();
    let snap1 = tokio::time::timeout(TEST_TIMEOUT, h1)
        .await
        .expect("h1 finished")
        .expect("h1 join")
        .expect("owner still succeeds");
    assert_eq!(snap1.status, OperationStatus::Succeeded);
    assert_eq!(executor.call_count(), 1);
}

#[tokio::test]
async fn multiple_unresolved_operations_keep_mutations_blocked_until_all_reconciled() {
    let dir = UniqueTempDir::new("multi-unresolved");
    let clock = FakeClock::new(98_000);
    let storage = FaultyStorage::default();
    let peer_a = peer("aa");
    let peer_b = peer("bb");
    let srv = server("srv-1");

    let mut policy = TrustPolicy::new();
    policy.set_grant(peer_a.clone(), srv.clone(), GrantLevel::Operate);
    policy.set_grant(peer_b.clone(), srv.clone(), GrantLevel::Operate);
    let policy_source = Arc::new(MutablePolicySource::new(policy));

    let executor1 = Arc::new(BarrierExecutor::paused(EffectOutcome::Succeeded));
    let coord1 = make_coordinator(
        dir.path(),
        storage.clone(),
        clock.clone(),
        (OperationConfig::default(), AuditConfig::default()),
        policy_source.clone(),
        executor1.clone(),
        Arc::new(ingot_remote::NoopOperationLifecycleHook),
    );

    let ticket_a = coord1
        .issue_operation_ticket(&peer_a)
        .await
        .expect("issue ticket a");
    let ticket_b = coord1
        .issue_operation_ticket(&peer_b)
        .await
        .expect("issue ticket b");
    let req_a =
        SubmitOperationRequest::from_ticket(srv.clone(), MutationAction::Start, ticket_a.clone());
    let req_b =
        SubmitOperationRequest::from_ticket(srv.clone(), MutationAction::Stop, ticket_b.clone());

    let c1 = coord1.clone();
    let _ha = tokio::spawn(async move { c1.submit_operation(req_a, None).await });
    tokio::time::timeout(TEST_TIMEOUT, executor1.entered.notified())
        .await
        .expect("op A intent recorded");

    let c2 = coord1.clone();
    let _hb = tokio::spawn(async move { c2.submit_operation(req_b, None).await });
    tokio::time::timeout(TEST_TIMEOUT, executor1.entered.notified())
        .await
        .expect("op B intent recorded");

    // Simulate restart with two IntentRecorded entries on disk.
    let executor2 = Arc::new(BarrierExecutor::immediate(EffectOutcome::Succeeded));
    let coord2 = make_coordinator(
        dir.path(),
        storage,
        clock.clone(),
        (OperationConfig::default(), AuditConfig::default()),
        policy_source,
        executor2.clone(),
        Arc::new(ingot_remote::NoopOperationLifecycleHook),
    );

    let unresolved = coord2.list_unresolved_operations().expect("list");
    assert_eq!(unresolved.len(), 2);
    assert!(coord2.are_mutations_blocked());

    // Reconciling only op A keeps mutations blocked because op B is still unresolved.
    coord2
        .reconcile_unresolved_operation(
            &peer_a,
            &ticket_a.operation_id,
            ReconciliationResolution::ConfirmedNotExecuted,
        )
        .expect("reconcile A");
    assert!(coord2.are_mutations_blocked());

    clock.advance(50);
    let blocked_ticket = coord2
        .issue_operation_ticket(&peer_a)
        .await
        .expect("issue blocked ticket");
    let blocked_req =
        SubmitOperationRequest::from_ticket(srv, MutationAction::Start, blocked_ticket);
    assert!(matches!(
        coord2.submit_operation(blocked_req.clone(), None).await,
        Err(OperationError::MutationsBlockedUncertainOutcome {
            unresolved_count: 1
        })
    ));

    // Reconciling op B unblocks mutations.
    coord2
        .reconcile_unresolved_operation(
            &peer_b,
            &ticket_b.operation_id,
            ReconciliationResolution::ConfirmedSucceeded,
        )
        .expect("reconcile B");
    assert!(!coord2.are_mutations_blocked());

    let ok = coord2
        .submit_operation(blocked_req, None)
        .await
        .expect("unblocked after all reconciled");
    assert_eq!(ok.status, OperationStatus::Succeeded);
    assert_eq!(executor2.call_count(), 1);

    executor1.release_all();
}

struct RecheckExecutor {
    entered: Notify,
    release_tx: watch::Sender<bool>,
    release_rx: watch::Receiver<bool>,
    second_phase_ran: AtomicUsize,
}

impl RecheckExecutor {
    fn paused() -> Self {
        let (release_tx, release_rx) = watch::channel(false);
        Self {
            entered: Notify::new(),
            release_tx,
            release_rx,
            second_phase_ran: AtomicUsize::new(0),
        }
    }

    fn release(&self) {
        let _ = self.release_tx.send(true);
    }
}

impl OperationEffectExecutor for RecheckExecutor {
    fn execute(&self, ctx: EffectExecutionContext) -> BoxFuture<'_, EffectOutcome> {
        Box::pin(async move {
            self.entered.notify_waiters();
            let mut rx = self.release_rx.clone();
            while !*rx.borrow_and_update() {
                if rx.changed().await.is_err() {
                    break;
                }
            }
            let Some(check) = ctx.pre_start_check.as_ref() else {
                return EffectOutcome::Failed {
                    reason: EffectFailureKind::ExecutionFailed,
                };
            };
            match check.verify_pre_start(ActionCategory::Restart).await {
                Ok(_) => {
                    self.second_phase_ran.fetch_add(1, Ordering::SeqCst);
                    EffectOutcome::Succeeded
                }
                Err(reason) => EffectOutcome::Partial { reason },
            }
        })
    }
}

#[tokio::test]
async fn pre_start_check_detects_mid_effect_grant_downgrade_and_records_partial() {
    let dir = UniqueTempDir::new("pre-start-recheck");
    let clock = FakeClock::new(105_000);
    let storage = FaultyStorage::default();
    let peer_a = peer("aa");
    let srv = server("srv-1");

    let mut policy = TrustPolicy::new();
    policy.set_grant(peer_a.clone(), srv.clone(), GrantLevel::Operate);
    let policy_source = Arc::new(MutablePolicySource::new(policy));
    let executor = Arc::new(RecheckExecutor::paused());
    let coord = make_coordinator(
        dir.path(),
        storage,
        clock.clone(),
        (OperationConfig::default(), AuditConfig::default()),
        policy_source.clone(),
        executor.clone(),
        Arc::new(ingot_remote::NoopOperationLifecycleHook),
    );

    let ticket = coord
        .issue_operation_ticket(&peer_a)
        .await
        .expect("issue ticket");
    let req = SubmitOperationRequest::from_ticket(srv.clone(), MutationAction::Restart, ticket);
    let handle = tokio::spawn({
        let coord = coord.clone();
        async move { coord.submit_operation(req, None).await }
    });

    tokio::time::timeout(TEST_TIMEOUT, executor.entered.notified())
        .await
        .expect("entered executor");

    // Downgrade Operate -> View before phase 2 (start).
    let mut downgraded = TrustPolicy::new();
    downgraded.set_grant(peer_a.clone(), srv, GrantLevel::View);
    policy_source.update_policy(downgraded);
    executor.release();

    let snap = tokio::time::timeout(TEST_TIMEOUT, handle)
        .await
        .expect("completed")
        .expect("join")
        .expect("returns partial operation snapshot");
    assert_eq!(
        snap.status,
        OperationStatus::Partial {
            reason: EffectFailureKind::Rejected
        }
    );
    assert_eq!(executor.second_phase_ran.load(Ordering::SeqCst), 0);

    let audit = coord.audit().list_entries(None, Some(10)).expect("audit");
    assert!(audit
        .entries
        .iter()
        .any(|entry| entry.action_category == ActionCategory::Restart
            && entry.outcome == AuditOutcome::Partial));
}

#[tokio::test]
async fn resubmission_of_ticket_after_ttl_expiration_is_rejected() {
    let dir = UniqueTempDir::new("ticket-ttl-expired");
    let clock = FakeClock::new(200_000);
    let storage = FaultyStorage::default();
    let peer_a = peer("aa");
    let srv = server("srv-1");

    let mut policy = TrustPolicy::new();
    policy.set_grant(peer_a.clone(), srv.clone(), GrantLevel::Operate);
    let policy_source = Arc::new(MutablePolicySource::new(policy));
    let executor = Arc::new(BarrierExecutor::immediate(EffectOutcome::Succeeded));

    let op_config = OperationConfig {
        operation_ttl_ms: 5_000,
        max_retained_operations: 8,
        max_clock_skew_ms: 1_000,
    };
    let coord = make_coordinator(
        dir.path(),
        storage,
        clock.clone(),
        (op_config, AuditConfig::default()),
        policy_source,
        executor.clone(),
        Arc::new(ingot_remote::NoopOperationLifecycleHook),
    );

    // 1. Unused ticket submitted after TTL expires is rejected.
    let unused_ticket = coord
        .issue_operation_ticket(&peer_a)
        .await
        .expect("issue unused ticket");
    clock.set(205_000);
    let err = coord
        .submit_operation(
            SubmitOperationRequest::from_ticket(srv.clone(), MutationAction::Start, unused_ticket),
            None,
        )
        .await
        .expect_err("expired unused ticket must fail");
    assert!(matches!(err, OperationError::Expired));
    assert_eq!(executor.call_count(), 0);

    // 2. Ticket executed within TTL cannot be resubmitted after TTL expires.
    let used_ticket = coord
        .issue_operation_ticket(&peer_a)
        .await
        .expect("issue used ticket");
    let req = SubmitOperationRequest::from_ticket(srv, MutationAction::Start, used_ticket);
    let snap = coord
        .submit_operation(req.clone(), None)
        .await
        .expect("initial execution succeeds");
    assert_eq!(snap.status, OperationStatus::Succeeded);
    assert_eq!(executor.call_count(), 1);

    clock.advance(5_001);
    let replay_err = coord
        .submit_operation(req, None)
        .await
        .expect_err("resubmission after TTL must fail");
    assert!(matches!(replay_err, OperationError::Expired));
    assert_eq!(executor.call_count(), 1);
}

#[tokio::test]
async fn resubmission_after_capacity_eviction_including_same_millisecond_is_rejected() {
    let dir = UniqueTempDir::new("same-ms-eviction");
    let clock = FakeClock::new(300_000);
    let storage = FaultyStorage::default();
    let peer_a = peer("aa");
    let srv = server("srv-1");

    let mut policy = TrustPolicy::new();
    policy.set_grant(peer_a.clone(), srv.clone(), GrantLevel::Operate);
    let policy_source = Arc::new(MutablePolicySource::new(policy));
    let executor = Arc::new(BarrierExecutor::immediate(EffectOutcome::Succeeded));

    let op_config = OperationConfig {
        operation_ttl_ms: 60_000,
        max_retained_operations: 2,
        max_clock_skew_ms: 1_000,
    };
    let coord = make_coordinator(
        dir.path(),
        storage,
        clock.clone(),
        (op_config, AuditConfig::default()),
        policy_source,
        executor.clone(),
        Arc::new(ingot_remote::NoopOperationLifecycleHook),
    );

    // Issue 4 tickets concurrently within the exact same millisecond (t=300_000).
    let t1 = coord.issue_operation_ticket(&peer_a).await.expect("t1");
    let t2 = coord.issue_operation_ticket(&peer_a).await.expect("t2");
    let t3 = coord.issue_operation_ticket(&peer_a).await.expect("t3");
    let t4 = coord.issue_operation_ticket(&peer_a).await.expect("t4");
    assert_eq!(t1.issued_at_unix_ms, 300_000);
    assert_eq!(t4.issued_at_unix_ms, 300_000);
    assert!(
        t1.ticket_seq < t2.ticket_seq
            && t2.ticket_seq < t3.ticket_seq
            && t3.ticket_seq < t4.ticket_seq
    );

    // Execute t1, t2, t3 at the same millisecond -> t3 evicts t1 (watermark_seq = t1.ticket_seq).
    for ticket in [&t1, &t2, &t3] {
        coord
            .submit_operation(
                SubmitOperationRequest::from_ticket(
                    srv.clone(),
                    MutationAction::Start,
                    ticket.clone(),
                ),
                None,
            )
            .await
            .expect("execution succeeds");
    }
    assert_eq!(executor.call_count(), 3);

    // Resubmitting evicted t1 at the same millisecond is rejected as Expired.
    let same_ms_err = coord
        .submit_operation(
            SubmitOperationRequest::from_ticket(srv.clone(), MutationAction::Start, t1.clone()),
            None,
        )
        .await
        .expect_err("evicted same-ms ticket must be rejected");
    assert!(matches!(same_ms_err, OperationError::Expired));

    // Advance the clock (still well within TTL) and resubmit t1 -> STILL rejected as Expired!
    clock.set(305_000);
    let later_err = coord
        .submit_operation(
            SubmitOperationRequest::from_ticket(srv.clone(), MutationAction::Start, t1.clone()),
            None,
        )
        .await
        .expect_err("evicted ticket remains rejected even when clock advances");
    assert!(matches!(later_err, OperationError::Expired));

    // Attempting to spoof issued_at_unix_ms in the request to match the advanced clock fails HMAC/binding check.
    let spoofed_ts_req = SubmitOperationRequest::new(
        peer_a,
        srv.clone(),
        t1.operation_id.clone(),
        MutationAction::Start,
        305_000,
        t1,
    );
    assert!(matches!(
        coord.submit_operation(spoofed_ts_req, None).await,
        Err(OperationError::InvalidInput(_))
    ));

    // Meanwhile, t4 (issued in the same millisecond as t1, but with higher ticket_seq) still succeeds!
    let t4_snap = coord
        .submit_operation(
            SubmitOperationRequest::from_ticket(srv, MutationAction::Start, t4),
            None,
        )
        .await
        .expect("later-seq same-ms ticket must still be accepted");
    assert_eq!(t4_snap.status, OperationStatus::Succeeded);
    assert_eq!(executor.call_count(), 4);
}

#[tokio::test]
async fn resubmission_of_evicted_ticket_after_store_reload_is_rejected() {
    let dir = UniqueTempDir::new("eviction-reload");
    let clock = FakeClock::new(400_000);
    let storage = FaultyStorage::default();
    let peer_a = peer("aa");
    let srv = server("srv-1");

    let mut policy = TrustPolicy::new();
    policy.set_grant(peer_a.clone(), srv.clone(), GrantLevel::Operate);
    let policy_source = Arc::new(MutablePolicySource::new(policy));
    let op_config = OperationConfig {
        operation_ttl_ms: 60_000,
        max_retained_operations: 2,
        max_clock_skew_ms: 1_000,
    };

    let executor1 = Arc::new(BarrierExecutor::immediate(EffectOutcome::Succeeded));
    let coord1 = make_coordinator(
        dir.path(),
        storage.clone(),
        clock.clone(),
        (op_config, AuditConfig::default()),
        policy_source.clone(),
        executor1.clone(),
        Arc::new(ingot_remote::NoopOperationLifecycleHook),
    );

    let t1 = coord1.issue_operation_ticket(&peer_a).await.expect("t1");
    let t2 = coord1.issue_operation_ticket(&peer_a).await.expect("t2");
    let t3 = coord1.issue_operation_ticket(&peer_a).await.expect("t3");
    for ticket in [&t1, &t2, &t3] {
        coord1
            .submit_operation(
                SubmitOperationRequest::from_ticket(
                    srv.clone(),
                    MutationAction::Start,
                    ticket.clone(),
                ),
                None,
            )
            .await
            .expect("succeeds");
    }
    // Issue an unused ticket before restart to confirm next_ticket_seq monotonicity across reload.
    let unsubmitted = coord1
        .issue_operation_ticket(&peer_a)
        .await
        .expect("unsubmitted");
    drop(coord1);

    // Reload brand-new OperationStore & OperationCoordinator from the same directory.
    clock.advance(2_000);
    let executor2 = Arc::new(BarrierExecutor::immediate(EffectOutcome::Succeeded));
    let coord2 = make_coordinator(
        dir.path(),
        storage,
        clock,
        (op_config, AuditConfig::default()),
        policy_source,
        executor2.clone(),
        Arc::new(ingot_remote::NoopOperationLifecycleHook),
    );

    let reload_replay_err = coord2
        .submit_operation(
            SubmitOperationRequest::from_ticket(srv, MutationAction::Start, t1),
            None,
        )
        .await
        .expect_err("evicted ticket must remain rejected across store reload");
    assert!(matches!(reload_replay_err, OperationError::Expired));
    assert_eq!(executor2.call_count(), 0);

    let post_reload_ticket = coord2
        .issue_operation_ticket(&peer_a)
        .await
        .expect("post reload ticket");
    assert!(post_reload_ticket.ticket_seq > unsubmitted.ticket_seq);
}

#[tokio::test]
async fn tampered_operation_ticket_fields_fail_hmac_verification() {
    let dir = UniqueTempDir::new("tampered-ticket");
    let clock = FakeClock::new(500_000);
    let storage = FaultyStorage::default();
    let peer_a = peer("aa");
    let peer_b = peer("bb");
    let srv = server("srv-1");

    let mut policy = TrustPolicy::new();
    policy.set_grant(peer_a.clone(), srv.clone(), GrantLevel::Operate);
    policy.set_grant(peer_b.clone(), srv.clone(), GrantLevel::Operate);
    let policy_source = Arc::new(MutablePolicySource::new(policy));
    let executor = Arc::new(BarrierExecutor::immediate(EffectOutcome::Succeeded));
    let coord = make_coordinator(
        dir.path(),
        storage,
        clock,
        (OperationConfig::default(), AuditConfig::default()),
        policy_source,
        executor.clone(),
        Arc::new(ingot_remote::NoopOperationLifecycleHook),
    );

    let valid: OperationTicket = coord
        .issue_operation_ticket(&peer_a)
        .await
        .expect("issue ticket");

    let mut tampered_issued_at = valid.clone();
    tampered_issued_at.issued_at_unix_ms += 1;
    assert!(matches!(
        coord
            .submit_operation(
                SubmitOperationRequest::from_ticket(
                    srv.clone(),
                    MutationAction::Start,
                    tampered_issued_at
                ),
                None,
            )
            .await,
        Err(OperationError::InvalidInput(_))
    ));

    let mut tampered_seq = valid.clone();
    tampered_seq.ticket_seq += 1;
    assert!(matches!(
        coord
            .submit_operation(
                SubmitOperationRequest::from_ticket(
                    srv.clone(),
                    MutationAction::Start,
                    tampered_seq
                ),
                None,
            )
            .await,
        Err(OperationError::InvalidInput(_))
    ));

    let mut zero_seq = valid.clone();
    zero_seq.ticket_seq = 0;
    assert!(matches!(
        coord
            .submit_operation(
                SubmitOperationRequest::from_ticket(srv.clone(), MutationAction::Start, zero_seq),
                None,
            )
            .await,
        Err(OperationError::InvalidInput(_))
    ));

    let mut tampered_peer = valid.clone();
    tampered_peer.peer_id = peer_b;
    assert!(matches!(
        coord
            .submit_operation(
                SubmitOperationRequest::from_ticket(
                    srv.clone(),
                    MutationAction::Start,
                    tampered_peer
                ),
                None,
            )
            .await,
        Err(OperationError::InvalidInput(_))
    ));

    let mut tampered_op = valid;
    tampered_op.operation_id = op_id("op-forged-id");
    assert!(matches!(
        coord
            .submit_operation(
                SubmitOperationRequest::from_ticket(srv, MutationAction::Start, tampered_op),
                None,
            )
            .await,
        Err(OperationError::InvalidInput(_))
    ));

    assert_eq!(executor.call_count(), 0);
}

#[tokio::test]
async fn retrying_same_valid_ticket_within_retention_deduplicates_cleanly() {
    let dir = UniqueTempDir::new("ticket-retry-dedup");
    let clock = FakeClock::new(600_000);
    let storage = FaultyStorage::default();
    let peer_a = peer("aa");
    let srv = server("srv-1");

    let mut policy = TrustPolicy::new();
    policy.set_grant(peer_a.clone(), srv.clone(), GrantLevel::Operate);
    let policy_source = Arc::new(MutablePolicySource::new(policy));
    let executor = Arc::new(BarrierExecutor::immediate(EffectOutcome::Succeeded));
    let op_config = OperationConfig {
        operation_ttl_ms: 10_000,
        max_retained_operations: 8,
        max_clock_skew_ms: 1_000,
    };
    let coord = make_coordinator(
        dir.path(),
        storage,
        clock.clone(),
        (op_config, AuditConfig::default()),
        policy_source,
        executor.clone(),
        Arc::new(ingot_remote::NoopOperationLifecycleHook),
    );

    let ticket = coord
        .issue_operation_ticket(&peer_a)
        .await
        .expect("issue ticket");
    let req = SubmitOperationRequest::from_ticket(srv, MutationAction::Start, ticket);
    let first = coord
        .submit_operation(req.clone(), None)
        .await
        .expect("first submit succeeds");
    assert_eq!(first.status, OperationStatus::Succeeded);
    assert_eq!(executor.call_count(), 1);

    clock.advance(5_000);
    let retry = coord
        .submit_operation(req, None)
        .await
        .expect("retry within retention deduplicates");
    assert_eq!(retry.status, OperationStatus::Succeeded);
    assert_eq!(retry.operation_id, first.operation_id);
    assert_eq!(executor.call_count(), 1);
}

#[tokio::test]
async fn reconcile_unresolved_operation_transitions_unblocks_and_writes_local_audit_entry() {
    let dir = UniqueTempDir::new("reconcile-audit");
    let clock = FakeClock::new(700_000);
    let storage = FaultyStorage::default();
    let peer_a = peer("aa");
    let srv = server("srv-1");

    let mut policy = TrustPolicy::new();
    policy.set_grant(peer_a.clone(), srv.clone(), GrantLevel::Operate);
    let policy_source = Arc::new(MutablePolicySource::new(policy));

    let executor1 = Arc::new(BarrierExecutor::paused(EffectOutcome::Succeeded));
    let coord1 = make_coordinator(
        dir.path(),
        storage.clone(),
        clock.clone(),
        (OperationConfig::default(), AuditConfig::default()),
        policy_source.clone(),
        executor1.clone(),
        Arc::new(ingot_remote::NoopOperationLifecycleHook),
    );

    let ticket1 = coord1
        .issue_operation_ticket(&peer_a)
        .await
        .expect("issue ticket1");
    let req1 =
        SubmitOperationRequest::from_ticket(srv.clone(), MutationAction::Stop, ticket1.clone());
    let c1 = coord1.clone();
    let _in_flight = tokio::spawn(async move { c1.submit_operation(req1, None).await });
    tokio::time::timeout(TEST_TIMEOUT, executor1.entered.notified())
        .await
        .expect("intent recorded and executor entered");

    // Restart into coord2: op is Uncertain and mutations are blocked.
    let executor2 = Arc::new(BarrierExecutor::immediate(EffectOutcome::Succeeded));
    let coord2 = make_coordinator(
        dir.path(),
        storage,
        clock.clone(),
        (OperationConfig::default(), AuditConfig::default()),
        policy_source,
        executor2.clone(),
        Arc::new(ingot_remote::NoopOperationLifecycleHook),
    );
    let unresolved = coord2
        .list_unresolved_operations()
        .expect("list unresolved after restart");
    assert_eq!(unresolved.len(), 1);
    assert!(coord2.are_mutations_blocked());

    clock.advance(100);
    let reconciled = coord2
        .reconcile_unresolved_operation(
            &peer_a,
            &ticket1.operation_id,
            ReconciliationResolution::ConfirmedSucceeded,
        )
        .expect("reconcile succeeds");
    assert_eq!(reconciled.status, OperationStatus::Succeeded);
    assert!(!coord2.are_mutations_blocked());

    let updated = coord2
        .get_operation(&peer_a, &ticket1.operation_id)
        .expect("reconciled op persisted");
    assert_eq!(updated.status, OperationStatus::Succeeded);

    let audit_page = coord2.audit().list_entries(None, Some(10)).expect("audit");
    assert!(
        audit_page.entries.iter().any(|entry| {
            entry.peer_id == peer_a
                && entry.server_id.as_ref() == Some(&srv)
                && entry.operation_id.as_ref() == Some(&ticket1.operation_id)
                && entry.action_category == ActionCategory::Stop
                && entry.outcome == AuditOutcome::Succeeded
        }),
        "reconcile_unresolved_operation must write a durable local audit entry"
    );

    // Subsequent mutations succeed now that the block is cleared.
    clock.advance(100);
    let ticket2 = coord2
        .issue_operation_ticket(&peer_a)
        .await
        .expect("issue ticket2");
    let ok = coord2
        .submit_operation(
            SubmitOperationRequest::from_ticket(srv, MutationAction::Start, ticket2),
            None,
        )
        .await
        .expect("mutations unblocked after reconciliation");
    assert_eq!(ok.status, OperationStatus::Succeeded);
    assert_eq!(executor2.call_count(), 1);

    executor1.release_all();
}

#[tokio::test]
async fn reconcile_unresolved_operation_propagates_audit_write_failure() {
    let dir = UniqueTempDir::new("reconcile-audit-fail");
    let clock = FakeClock::new(710_000);
    let storage = FaultyStorage::default();
    let peer_a = peer("aa");
    let srv = server("srv-1");

    let mut policy = TrustPolicy::new();
    policy.set_grant(peer_a.clone(), srv.clone(), GrantLevel::Operate);
    let policy_source = Arc::new(MutablePolicySource::new(policy));

    let executor1 = Arc::new(BarrierExecutor::paused(EffectOutcome::Succeeded));
    let coord1 = make_coordinator(
        dir.path(),
        storage.clone(),
        clock.clone(),
        (OperationConfig::default(), AuditConfig::default()),
        policy_source.clone(),
        executor1.clone(),
        Arc::new(ingot_remote::NoopOperationLifecycleHook),
    );

    let ticket = coord1
        .issue_operation_ticket(&peer_a)
        .await
        .expect("issue ticket");
    let req = SubmitOperationRequest::from_ticket(srv, MutationAction::Stop, ticket.clone());
    let c1 = coord1.clone();
    let _in_flight = tokio::spawn(async move { c1.submit_operation(req, None).await });
    tokio::time::timeout(TEST_TIMEOUT, executor1.entered.notified())
        .await
        .expect("intent recorded and executor entered");

    let executor2 = Arc::new(BarrierExecutor::immediate(EffectOutcome::Succeeded));
    let coord2 = make_coordinator(
        dir.path(),
        storage.clone(),
        clock,
        (OperationConfig::default(), AuditConfig::default()),
        policy_source,
        executor2,
        Arc::new(ingot_remote::NoopOperationLifecycleHook),
    );
    let unresolved = coord2
        .list_unresolved_operations()
        .expect("list unresolved after restart");
    assert_eq!(unresolved.len(), 1);
    assert!(coord2.are_mutations_blocked());

    storage.fail_next_replace("audit.json");
    let err = coord2
        .reconcile_unresolved_operation(
            &peer_a,
            &ticket.operation_id,
            ReconciliationResolution::ConfirmedSucceeded,
        )
        .expect_err("audit failure must propagate cleanly");
    assert!(matches!(err, OperationError::Audit(_)));

    executor1.release_all();
}

#[tokio::test]
async fn v1_operations_json_without_ticket_seq_fields_loads_and_issues_tickets() {
    let dir = UniqueTempDir::new("v1-compat");
    let clock = FakeClock::new(800_000);
    let storage = FaultyStorage::default();
    let peer_a = peer("aa");
    let srv = server("srv-1");
    let legacy_op = op_id("legacy-op-1");
    let key_hex = "11".repeat(32);
    let fp_hex = "22".repeat(32);

    let legacy_json = serde_json::json!({
        "schemaVersion": 1,
        "hmacKeyHex": key_hex,
        "evictionWatermarkUnixMs": 790000,
        "peers": {
            peer_a.as_str(): {
                legacy_op.as_str(): {
                    "peerId": peer_a.as_str(),
                    "operationId": legacy_op.as_str(),
                    "serverId": srv.as_str(),
                    "actionCategory": "start",
                    "payloadFingerprint": fp_hex,
                    "issuedAtUnixMs": 795000,
                    "createdAtUnixMs": 795000,
                    "expiresAtUnixMs": 805000,
                    "updatedAtUnixMs": 795000,
                    "state": {
                        "phase": "terminal",
                        "status": {
                            "kind": "succeeded"
                        }
                    }
                }
            }
        }
    });
    fs::write(
        dir.path().join("operations.json"),
        serde_json::to_vec_pretty(&legacy_json).expect("serialize v1 json"),
    )
    .expect("write v1 json");

    let mut policy = TrustPolicy::new();
    policy.set_grant(peer_a.clone(), srv.clone(), GrantLevel::Operate);
    let policy_source = Arc::new(MutablePolicySource::new(policy));
    let executor = Arc::new(BarrierExecutor::immediate(EffectOutcome::Succeeded));
    let coord = make_coordinator(
        dir.path(),
        storage,
        clock,
        (OperationConfig::default(), AuditConfig::default()),
        policy_source,
        executor.clone(),
        Arc::new(ingot_remote::NoopOperationLifecycleHook),
    );

    let loaded = coord.store().load().expect("v1 json loads cleanly");
    assert_eq!(loaded.next_ticket_seq, 0);
    assert_eq!(loaded.eviction_watermark_seq, 0);
    let legacy_rec = loaded
        .get(&peer_a, &legacy_op)
        .expect("legacy record retained");
    assert_eq!(legacy_rec.ticket_seq, 0);

    let ticket = coord
        .issue_operation_ticket(&peer_a)
        .await
        .expect("issues ticket after v1 load");
    assert_eq!(ticket.ticket_seq, 1);
    let snap = coord
        .submit_operation(
            SubmitOperationRequest::from_ticket(srv, MutationAction::Start, ticket),
            None,
        )
        .await
        .expect("new ticket executes cleanly");
    assert_eq!(snap.status, OperationStatus::Succeeded);
    assert_eq!(executor.call_count(), 1);
}
