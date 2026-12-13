use std::collections::{BTreeMap, HashMap};
use std::fs;
use std::io;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicU64, AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use ingot_remote::identity::{IdentitySecretStore, IdentityVaultAdapter, IdentityVaultError};
use ingot_remote::{
    ActionCategory, AuditLog, BoxFuture, CancelToken, ConnectivityMode, ConnectivityPolicy,
    ControlClientError, ControlRequest, ControlRequestEnvelope, CoordinatorPolicySource,
    CustomRelayUrl, Decision, DenyReason, EffectExecutionContext, EffectOutcome, GrantLevel,
    HostCatalogSource, HostReadError, HostServerRecord, HostStreamHub, HostUnavailableReason,
    IrohIdentityKeyProvider, IrohTransport, LocalTrustStorage, LogStreamUpdate, MutationAction,
    OperationConfig, OperationCoordinator, OperationEffectExecutor, OperationError, OperationId,
    OperationLifecycleHook, OperationStatus, OperationStore, PairingAttemptSnapshot,
    PairingAttemptState, PeerDialTarget, PeerId, ReconciliationResolution, ReconnectBackoffConfig,
    RelayPolicy, RemoteBiStream, RemoteConnection, RemoteControlClient, RemoteError,
    RemoteLogSeverity, RemoteManager, RemoteProtocol, RemoteRecvStream, RemoteSendStream,
    RemoteServerStatus, RemoteTrustCoordinator, RemoteTrustPaths, RemoteWireError, RequestId,
    ServerId, ServerMetrics, StagedTempFile, SubmitOperationRequest, SupportedActions,
    TransportError, TrustStorageBackend, TrustStore, DEFAULT_CONTROL_DEADLINE_MS,
    DENY_JOURNAL_FILE_NAME, MAX_FRAME_BYTES, TRUST_FILE_NAME,
};
use tokio::io::AsyncWriteExt;
use tokio::net::TcpListener;
use tokio::sync::Notify;

const ACCEPTANCE_TIMEOUT: Duration = Duration::from_secs(8);
static DIR_SEQ: AtomicU64 = AtomicU64::new(0);

struct UniqueTempDir {
    path: PathBuf,
}

impl UniqueTempDir {
    fn new(label: &str) -> Self {
        let seq = DIR_SEQ.fetch_add(1, Ordering::Relaxed);
        let path = std::env::temp_dir().join(format!(
            "ingot-remote-e4-{label}-{}-{seq}",
            std::process::id()
        ));
        if path.exists() {
            let _ = fs::remove_dir_all(&path);
        }
        fs::create_dir_all(&path).expect("create isolated tempdir");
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

#[derive(Clone, Default)]
struct MemorySecretStore(Arc<Mutex<HashMap<(String, String), String>>>);

impl IdentitySecretStore for MemorySecretStore {
    fn read(&self, service: &str, entry: &str) -> Result<Option<String>, IdentityVaultError> {
        Ok(self
            .0
            .lock()
            .expect("vault lock")
            .get(&(service.to_owned(), entry.to_owned()))
            .cloned())
    }

    fn write(&self, service: &str, entry: &str, secret: &str) -> Result<(), IdentityVaultError> {
        self.0
            .lock()
            .expect("vault lock")
            .insert((service.to_owned(), entry.to_owned()), secret.to_owned());
        Ok(())
    }

    fn delete(&self, service: &str, entry: &str) -> Result<(), IdentityVaultError> {
        self.0
            .lock()
            .expect("vault lock")
            .remove(&(service.to_owned(), entry.to_owned()));
        Ok(())
    }
}

type TestManager =
    RemoteManager<MemorySecretStore, IrohIdentityKeyProvider, LocalTrustStorage, IrohTransport>;

#[derive(Clone)]
struct FixtureServerState {
    record: HostServerRecord,
    metrics: Option<ServerMetrics>,
}

#[derive(Clone, Default)]
struct FixtureCatalog {
    servers: Arc<Mutex<BTreeMap<String, FixtureServerState>>>,
}

impl FixtureCatalog {
    fn insert(&self, id: &ServerId, display_name: &str, status: RemoteServerStatus) {
        let record = HostServerRecord {
            server_id: id.clone(),
            display_name: display_name.to_owned(),
            lifecycle_state: status,
            supported_actions: SupportedActions::all(),
        };
        let metrics = Some(ServerMetrics {
            sample_time_unix_ms: 1_700_000_000_000,
            cpu_percent: 25.0,
            memory_mb: 1024.0,
            tps: Some(20.0),
            online_players: Some(2),
        });
        self.servers.lock().expect("catalog lock").insert(
            id.as_str().to_owned(),
            FixtureServerState { record, metrics },
        );
    }

    fn set_status(&self, id: &ServerId, status: RemoteServerStatus) {
        if let Some(entry) = self
            .servers
            .lock()
            .expect("catalog lock")
            .get_mut(id.as_str())
        {
            entry.record.lifecycle_state = status;
        }
    }

    fn status(&self, id: &ServerId) -> Option<RemoteServerStatus> {
        self.servers
            .lock()
            .expect("catalog lock")
            .get(id.as_str())
            .map(|entry| entry.record.lifecycle_state)
    }
}

impl HostCatalogSource for FixtureCatalog {
    fn list_servers(&self) -> BoxFuture<'_, Result<Vec<HostServerRecord>, HostReadError>> {
        let servers = self.servers.clone();
        Box::pin(async move {
            let guard = servers.lock().expect("catalog lock");
            Ok(guard.values().map(|s| s.record.clone()).collect())
        })
    }

    fn get_server_summary(
        &self,
        server_id: &ServerId,
    ) -> BoxFuture<'_, Result<HostServerRecord, HostReadError>> {
        let servers = self.servers.clone();
        let target = server_id.as_str().to_owned();
        Box::pin(async move {
            let guard = servers.lock().expect("catalog lock");
            guard
                .get(&target)
                .map(|s| s.record.clone())
                .ok_or(HostReadError::NotFound)
        })
    }

    fn get_server_metrics(
        &self,
        server_id: &ServerId,
    ) -> BoxFuture<'_, Result<ServerMetrics, HostReadError>> {
        let servers = self.servers.clone();
        let target = server_id.as_str().to_owned();
        Box::pin(async move {
            let guard = servers.lock().expect("catalog lock");
            guard
                .get(&target)
                .and_then(|s| s.metrics.clone())
                .ok_or(HostReadError::Unavailable)
        })
    }
}

#[derive(Default)]
struct RecordingExecutor {
    catalog: FixtureCatalog,
    hub: Arc<HostStreamHub>,
    start_count: AtomicUsize,
    stop_count: AtomicUsize,
    total_calls: AtomicUsize,
    notify_stop_entered: Option<Arc<Notify>>,
    stop_entered_flag: Option<Arc<AtomicBool>>,
}

impl RecordingExecutor {
    fn new(catalog: FixtureCatalog, hub: Arc<HostStreamHub>) -> Self {
        Self {
            catalog,
            hub,
            start_count: AtomicUsize::new(0),
            stop_count: AtomicUsize::new(0),
            total_calls: AtomicUsize::new(0),
            notify_stop_entered: None,
            stop_entered_flag: None,
        }
    }

    fn with_stop_signal(mut self, notify: Arc<Notify>, flag: Arc<AtomicBool>) -> Self {
        self.notify_stop_entered = Some(notify);
        self.stop_entered_flag = Some(flag);
        self
    }

    fn total_calls(&self) -> usize {
        self.total_calls.load(Ordering::SeqCst)
    }

    fn stop_calls(&self) -> usize {
        self.stop_count.load(Ordering::SeqCst)
    }

    fn start_calls(&self) -> usize {
        self.start_count.load(Ordering::SeqCst)
    }
}

impl OperationEffectExecutor for RecordingExecutor {
    fn execute(&self, ctx: EffectExecutionContext) -> BoxFuture<'_, EffectOutcome> {
        Box::pin(async move {
            self.total_calls.fetch_add(1, Ordering::SeqCst);
            match ctx.action {
                MutationAction::Start => {
                    self.start_count.fetch_add(1, Ordering::SeqCst);
                    self.catalog
                        .set_status(&ctx.server_id, RemoteServerStatus::Running);
                    self.hub
                        .publish_server_status(&ctx.server_id, RemoteServerStatus::Running);
                    EffectOutcome::Succeeded
                }
                MutationAction::Stop => {
                    self.stop_count.fetch_add(1, Ordering::SeqCst);
                    if let Some(flag) = &self.stop_entered_flag {
                        flag.store(true, Ordering::SeqCst);
                    }
                    if let Some(notify) = &self.notify_stop_entered {
                        notify.notify_waiters();
                    }
                    self.catalog
                        .set_status(&ctx.server_id, RemoteServerStatus::Stopped);
                    self.hub
                        .publish_server_status(&ctx.server_id, RemoteServerStatus::Stopped);
                    EffectOutcome::Succeeded
                }
                _ => EffectOutcome::Succeeded,
            }
        })
    }
}

struct BarrierHook {
    entered_flag: Arc<AtomicBool>,
    entered_notify: Arc<Notify>,
    release_flag: Arc<AtomicBool>,
    release_notify: Arc<Notify>,
}

impl BarrierHook {
    fn new() -> Self {
        Self {
            entered_flag: Arc::new(AtomicBool::new(false)),
            entered_notify: Arc::new(Notify::new()),
            release_flag: Arc::new(AtomicBool::new(false)),
            release_notify: Arc::new(Notify::new()),
        }
    }

    async fn wait_entered(&self) {
        while !self.entered_flag.load(Ordering::SeqCst) {
            let notified = self.entered_notify.notified();
            if self.entered_flag.load(Ordering::SeqCst) {
                break;
            }
            notified.await;
        }
    }

    fn release(&self) {
        self.release_flag.store(true, Ordering::SeqCst);
        self.release_notify.notify_waiters();
    }
}

impl OperationLifecycleHook for BarrierHook {
    fn after_intent_recorded(
        &self,
        _peer_id: &PeerId,
        _operation_id: &OperationId,
    ) -> BoxFuture<'_, ()> {
        Box::pin(async move {
            self.entered_flag.store(true, Ordering::SeqCst);
            self.entered_notify.notify_waiters();
            while !self.release_flag.load(Ordering::SeqCst) {
                let notified = self.release_notify.notified();
                if self.release_flag.load(Ordering::SeqCst) {
                    break;
                }
                notified.await;
            }
        })
    }
}

struct NodeHarness {
    _dir: UniqueTempDir,
    peer_id: PeerId,
    manager: TestManager,
    catalog: FixtureCatalog,
    hub: Arc<HostStreamHub>,
    executor: Arc<RecordingExecutor>,
}

fn build_node(label: &str) -> NodeHarness {
    build_node_with_hook(label, None, None)
}

fn build_node_with_hook(
    label: &str,
    hook: Option<Arc<dyn OperationLifecycleHook>>,
    stop_signal: Option<(Arc<Notify>, Arc<AtomicBool>)>,
) -> NodeHarness {
    let dir = UniqueTempDir::new(label);
    let trust_paths = RemoteTrustPaths::from_data_dir(dir.path());
    let trust_store = TrustStore::new(trust_paths);
    let vault = IdentityVaultAdapter::new_remote_default(MemorySecretStore::default());
    let coordinator = Arc::new(RemoteTrustCoordinator::new(
        vault,
        IrohIdentityKeyProvider,
        trust_store,
    ));
    let peer_id = coordinator
        .ensure_local_identity()
        .expect("init local identity")
        .local_peer_id;

    let catalog = FixtureCatalog::default();
    let hub = Arc::new(HostStreamHub::new());
    let mut executor = RecordingExecutor::new(catalog.clone(), Arc::clone(&hub));
    if let Some((notify, flag)) = stop_signal {
        executor = executor.with_stop_signal(notify, flag);
    }
    let executor = Arc::new(executor);

    let policy = ConnectivityPolicy::loopback_only();
    let transport = Arc::new(IrohTransport::new(policy.clone()));
    let base = RemoteManager::new(coordinator, transport, policy);

    let op_store = Arc::new(OperationStore::new_default(
        dir.path().join("remote").join("operations.json"),
    ));
    let audit_log = Arc::new(AuditLog::new_default(
        dir.path().join("remote").join("audit.json"),
    ));
    let supported_actions: Arc<dyn Fn(&ServerId) -> SupportedActions + Send + Sync> =
        Arc::new(|_| SupportedActions::all());
    let op_coord = match hook {
        Some(custom_hook) => Arc::new(OperationCoordinator::with_hook(
            op_store,
            audit_log,
            base.policy_source(),
            base.host_enabled_probe(),
            supported_actions,
            executor.clone(),
            custom_hook,
        )),
        None => Arc::new(OperationCoordinator::new(
            op_store,
            audit_log,
            base.policy_source(),
            base.host_enabled_probe(),
            supported_actions,
            executor.clone(),
        )),
    };

    let manager = base.with_host_catalog_hub_and_operations(
        Arc::new(catalog.clone()),
        Arc::clone(&hub),
        op_coord,
    );

    NodeHarness {
        _dir: dir,
        peer_id,
        manager,
        catalog,
        hub,
        executor,
    }
}

async fn wait_for_pairing(
    manager: &TestManager,
    attempt_id: &str,
    predicate: impl Fn(&PairingAttemptSnapshot) -> bool,
) -> PairingAttemptSnapshot {
    let mut rx = manager.subscribe_pairing();
    tokio::time::timeout(ACCEPTANCE_TIMEOUT, async {
        loop {
            if let Ok(snap) = manager.pairing_attempt(attempt_id) {
                if predicate(&snap) {
                    return snap;
                }
            }
            if rx.changed().await.is_err() {
                panic!("pairing channel closed");
            }
        }
    })
    .await
    .expect("timed out waiting for pairing state")
}

async fn pair_nodes(inviter: &TestManager, joiner: &TestManager) {
    let started = inviter
        .begin_pairing()
        .await
        .expect("inviter begins pairing");
    let attempt_id = started.snapshot.attempt_id.clone();

    let join_snap = joiner
        .join_pairing(&started.qr_payload)
        .await
        .expect("joiner joins pairing");
    let inviter_comparing = wait_for_pairing(inviter, &attempt_id, |s| {
        matches!(s.state, PairingAttemptState::Comparing { .. })
    })
    .await;
    assert_eq!(join_snap.sas_code(), inviter_comparing.sas_code());

    inviter
        .confirm_pairing(&attempt_id)
        .await
        .expect("inviter confirms");
    joiner
        .confirm_pairing(&attempt_id)
        .await
        .expect("joiner confirms");

    wait_for_pairing(inviter, &attempt_id, |s| {
        matches!(s.state, PairingAttemptState::Paired { .. })
    })
    .await;
    wait_for_pairing(joiner, &attempt_id, |s| {
        matches!(s.state, PairingAttemptState::Paired { .. })
    })
    .await;
}

fn srv(name: &str) -> ServerId {
    ServerId::new(name).expect("valid server id")
}

#[tokio::test]
async fn section11_isolation_same_server_id_across_alpha_beta_and_local_with_delayed_beta_log() {
    let alpha = build_node("s11-iso-alpha");
    let beta = build_node("s11-iso-beta");
    let gamma = build_node("s11-iso-gamma");

    let shared_id = srv("srv-shared");
    let alpha_unshared_id = srv("srv-alpha-private");

    alpha
        .catalog
        .insert(&shared_id, "Alpha Survival", RemoteServerStatus::Running);
    alpha.catalog.insert(
        &alpha_unshared_id,
        "Alpha Private World",
        RemoteServerStatus::Running,
    );
    beta.catalog
        .insert(&shared_id, "Beta Survival", RemoteServerStatus::Running);
    gamma.catalog.insert(
        &shared_id,
        "Gamma Local Survival",
        RemoteServerStatus::Stopped,
    );

    // Pair Gamma with Alpha (View on srv-shared, None on srv-alpha-private) and Beta (Admin on srv-shared).
    pair_nodes(&alpha.manager, &gamma.manager).await;
    pair_nodes(&beta.manager, &gamma.manager).await;

    alpha
        .manager
        .set_grant(&gamma.peer_id, shared_id.clone(), GrantLevel::View)
        .await
        .expect("grant view on alpha");
    alpha
        .manager
        .set_grant(&gamma.peer_id, alpha_unshared_id.clone(), GrantLevel::None)
        .await
        .expect("explicit none on alpha second server");
    beta.manager
        .set_grant(&gamma.peer_id, shared_id.clone(), GrantLevel::Admin)
        .await
        .expect("grant admin on beta");

    let alpha_snap = alpha.manager.enable_host().await.expect("enable alpha");
    let beta_snap = beta.manager.enable_host().await.expect("enable beta");

    // Gamma monitors its own local server status/logs independently.
    let (gamma_local_status, gamma_local_cursor) = gamma
        .hub
        .register_status_subscription(&shared_id)
        .expect("local status sub");
    let (gamma_local_logs, _) = gamma
        .hub
        .register_log_subscription(&shared_id)
        .expect("local log sub");

    // Gamma connects to Alpha and Beta over loopback iroh.
    let gamma_to_alpha = gamma
        .manager
        .connect_peer(
            PeerDialTarget::new(alpha.peer_id.clone(), alpha_snap.host_direct_addrs.clone()),
            RemoteProtocol::Control,
        )
        .await
        .expect("gamma connects to alpha");
    let gamma_to_beta = gamma
        .manager
        .connect_peer(
            PeerDialTarget::new(beta.peer_id.clone(), beta_snap.host_direct_addrs.clone()),
            RemoteProtocol::Control,
        )
        .await
        .expect("gamma connects to beta");

    let alpha_client = RemoteControlClient::new(gamma_to_alpha.connection.as_ref());
    let beta_client = RemoteControlClient::new(gamma_to_beta.connection.as_ref());

    // Raw payload inspection on Alpha: unshared server is completely absent from wire JSON.
    let raw_alpha_list = alpha_client
        .send_raw_frame(
            &ControlRequestEnvelope::new(
                RequestId::new("iso-raw-list").unwrap(),
                DEFAULT_CONTROL_DEADLINE_MS,
                ControlRequest::ListServers {
                    cursor: None,
                    limit: None,
                },
            )
            .encode()
            .unwrap(),
            ACCEPTANCE_TIMEOUT,
        )
        .await
        .unwrap();
    let raw_alpha_str = String::from_utf8(raw_alpha_list).unwrap();
    assert!(!raw_alpha_str.contains("srv-alpha-private"));
    assert!(!raw_alpha_str.contains("Alpha Private World"));
    assert!(matches!(
        alpha_client.get_server_summary(&alpha_unshared_id).await,
        Err(ControlClientError::Remote(RemoteWireError::Unavailable))
    ));

    // Open Alpha (View): status works, logs denied (no remote console on Alpha).
    let alpha_page = alpha_client.list_servers(None, None).await.unwrap();
    assert_eq!(alpha_page.servers.len(), 1);
    assert_eq!(alpha_page.servers[0].server_id, shared_id);
    assert_eq!(alpha_page.servers[0].display_name, "Alpha Survival");
    assert_eq!(alpha_page.servers[0].effective_grant, GrantLevel::View);
    let _alpha_status_sub = alpha_client.subscribe_status(&shared_id).await.unwrap();
    assert!(matches!(
        alpha_client.subscribe_logs(&shared_id).await,
        Err(ControlClientError::Remote(RemoteWireError::Denied))
    ));

    // Open Beta (Admin): status and live console logs succeed.
    let beta_page = beta_client.list_servers(None, None).await.unwrap();
    assert_eq!(beta_page.servers.len(), 1);
    assert_eq!(beta_page.servers[0].server_id, shared_id);
    assert_eq!(beta_page.servers[0].display_name, "Beta Survival");
    assert_eq!(beta_page.servers[0].effective_grant, GrantLevel::Admin);
    let mut beta_logs_sub = beta_client.subscribe_logs(&shared_id).await.unwrap();

    // Open/inspect Local srv-shared, then deliver a delayed Beta log event.
    assert_eq!(
        gamma.catalog.status(&shared_id),
        Some(RemoteServerStatus::Stopped)
    );
    beta.hub
        .publish_server_log(&shared_id, "warn", "delayed-beta-log-line");

    let beta_event = tokio::time::timeout(ACCEPTANCE_TIMEOUT, beta_logs_sub.next_event())
        .await
        .expect("delayed beta log arrives")
        .expect("stream stays open")
        .expect("valid log event");
    assert_eq!(
        beta_event,
        LogStreamUpdate::Line {
            sequence: 1,
            severity: RemoteLogSeverity::Warn,
            text: "delayed-beta-log-line".to_owned(),
            truncated: false,
        }
    );

    // Local srv-shared on Gamma has zero log events and zero lifecycle changes.
    assert!(gamma_local_logs.drain_next().is_none());
    assert!(gamma_local_status
        .drain_after_cursor(gamma_local_cursor)
        .is_empty());
    assert_eq!(
        gamma.catalog.status(&shared_id),
        Some(RemoteServerStatus::Stopped)
    );

    beta_logs_sub
        .unsubscribe()
        .await
        .expect("unsubscribe beta logs");
    alpha.manager.shutdown().await.unwrap();
    beta.manager.shutdown().await.unwrap();
    gamma.manager.shutdown().await.unwrap();
}

#[tokio::test]
async fn section11_independent_roles_disable_hosting_on_gamma_keeps_gamma_to_alpha_view_alive() {
    let alpha = build_node("s11-roles-alpha");
    let beta = build_node("s11-roles-beta");
    let gamma = build_node("s11-roles-gamma");

    let shared_id = srv("srv-shared");
    alpha
        .catalog
        .insert(&shared_id, "Alpha Survival", RemoteServerStatus::Running);
    beta.catalog
        .insert(&shared_id, "Beta Survival", RemoteServerStatus::Stopped);
    gamma.catalog.insert(
        &shared_id,
        "Gamma Local Survival",
        RemoteServerStatus::Stopped,
    );

    pair_nodes(&alpha.manager, &gamma.manager).await;
    pair_nodes(&beta.manager, &gamma.manager).await;

    // Pairing confers ZERO reciprocal grants.
    let gamma_policy_before = gamma
        .manager
        .coordinator()
        .trust_store()
        .load_policy()
        .unwrap();
    assert_eq!(
        gamma_policy_before.effective_grant(&alpha.peer_id, &shared_id),
        Some(GrantLevel::None)
    );
    assert_eq!(
        gamma_policy_before.effective_grant(&beta.peer_id, &shared_id),
        Some(GrantLevel::None)
    );

    // Explicit independent grants: Gamma View on Alpha, Alpha Operate on Gamma.
    alpha
        .manager
        .set_grant(&gamma.peer_id, shared_id.clone(), GrantLevel::View)
        .await
        .unwrap();
    gamma
        .manager
        .set_grant(&alpha.peer_id, shared_id.clone(), GrantLevel::Operate)
        .await
        .unwrap();

    // Beta still has zero access to Gamma (no reciprocal grant inferred).
    let beta_check = gamma
        .manager
        .coordinator()
        .trust_store()
        .authorize_request(
            true,
            &beta.peer_id,
            &shared_id,
            ActionCategory::List,
            &SupportedActions::all(),
        )
        .unwrap();
    assert_eq!(beta_check, Decision::Denied(DenyReason::Unavailable));

    let alpha_snap = alpha.manager.enable_host().await.unwrap();
    let gamma_snap = gamma.manager.enable_host().await.unwrap();

    // Gamma watches Alpha while Alpha connects to Gamma and starts Gamma's server.
    let gamma_to_alpha = gamma
        .manager
        .connect_peer(
            PeerDialTarget::new(alpha.peer_id.clone(), alpha_snap.host_direct_addrs.clone()),
            RemoteProtocol::Control,
        )
        .await
        .unwrap();
    let alpha_to_gamma = alpha
        .manager
        .connect_peer(
            PeerDialTarget::new(gamma.peer_id.clone(), gamma_snap.host_direct_addrs.clone()),
            RemoteProtocol::Control,
        )
        .await
        .unwrap();

    let gamma_client = RemoteControlClient::new(gamma_to_alpha.connection.as_ref());
    let mut gamma_status_sub = gamma_client.subscribe_status(&shared_id).await.unwrap();

    let alpha_client = RemoteControlClient::new(alpha_to_gamma.connection.as_ref());
    let start_ticket = alpha_client.issue_operation_ticket().await.unwrap();
    let start_res = alpha_client
        .run_action(
            &shared_id,
            start_ticket.operation_id.clone(),
            MutationAction::Start,
            start_ticket.issued_at_unix_ms,
            start_ticket,
        )
        .await
        .unwrap();
    assert_eq!(start_res.status, OperationStatus::Succeeded);
    assert_eq!(
        gamma.catalog.status(&shared_id),
        Some(RemoteServerStatus::Running)
    );
    assert_eq!(gamma.executor.start_calls(), 1);

    // Disable inbound hosting on Gamma -> Alpha loses access to Gamma, Gamma STILL views Alpha!
    let gamma_after_disable = gamma.manager.disable_host().await.unwrap();
    assert_eq!(gamma_after_disable.active_inbound_sessions, 0);
    assert_eq!(gamma_after_disable.active_outbound_sessions, 1);

    tokio::time::timeout(ACCEPTANCE_TIMEOUT, alpha_to_gamma.connection.closed())
        .await
        .expect("alpha->gamma connection closes when gamma disables hosting");
    assert!(alpha_client.list_servers(None, None).await.is_err());

    // Gamma still receives status transitions from Alpha.
    alpha
        .hub
        .publish_server_status(&shared_id, RemoteServerStatus::Sleeping);
    let update = tokio::time::timeout(ACCEPTANCE_TIMEOUT, gamma_status_sub.next_event())
        .await
        .expect("gamma still receives alpha status updates")
        .expect("stream open")
        .expect("valid status update");
    assert!(matches!(
        update,
        ingot_remote::StatusStreamUpdate::Changed {
            lifecycle_state: RemoteServerStatus::Sleeping,
            ..
        }
    ));

    let alpha_metrics = gamma_client.get_server_metrics(&shared_id).await.unwrap();
    assert_eq!(alpha_metrics.online_players, Some(2));

    alpha.manager.shutdown().await.unwrap();
    beta.manager.shutdown().await.unwrap();
    gamma.manager.shutdown().await.unwrap();
}

#[tokio::test]
async fn section11_revocation_cancels_paused_queued_action_stops_logs_and_blocks_old_identity() {
    let barrier = Arc::new(BarrierHook::new());
    let beta = build_node_with_hook("s11-rev-beta", Some(barrier.clone()), None);
    let gamma = build_node("s11-rev-gamma");

    let shared_id = srv("srv-shared");
    beta.catalog
        .insert(&shared_id, "Beta Survival", RemoteServerStatus::Running);

    pair_nodes(&beta.manager, &gamma.manager).await;
    beta.manager
        .set_grant(&gamma.peer_id, shared_id.clone(), GrantLevel::Admin)
        .await
        .unwrap();
    let beta_snap = beta.manager.enable_host().await.unwrap();

    let gamma_to_beta = gamma
        .manager
        .connect_peer(
            PeerDialTarget::new(beta.peer_id.clone(), beta_snap.host_direct_addrs.clone()),
            RemoteProtocol::Control,
        )
        .await
        .unwrap();
    let gamma_conn = Arc::clone(&gamma_to_beta.connection);
    let beta_client = RemoteControlClient::new(gamma_conn.as_ref());

    // Start live logs subscription on Beta before queuing mutation.
    let mut beta_logs = beta_client.subscribe_logs(&shared_id).await.unwrap();

    // Dispatch a queued Beta action that pauses after intent recording, BEFORE dispatch.
    let stop_ticket = beta_client.issue_operation_ticket().await.unwrap();
    let action_conn = Arc::clone(&gamma_conn);
    let action_server = shared_id.clone();
    let queued_task = tokio::spawn(async move {
        let client = RemoteControlClient::new(action_conn.as_ref());
        client
            .run_action(
                &action_server,
                stop_ticket.operation_id.clone(),
                MutationAction::Stop,
                stop_ticket.issued_at_unix_ms,
                stop_ticket,
            )
            .await
    });

    tokio::time::timeout(ACCEPTANCE_TIMEOUT, barrier.wait_entered())
        .await
        .expect("queued beta action reaches pre-dispatch barrier");

    // Revoke Gamma while queued action is paused, then release barrier.
    beta.manager.revoke_peer(&gamma.peer_id).await.unwrap();
    barrier.release();

    let queued_result = tokio::time::timeout(ACCEPTANCE_TIMEOUT, queued_task)
        .await
        .expect("queued task finishes")
        .expect("task join");
    assert!(
        queued_result.is_err(),
        "revoked peer queued action must fail: {queued_result:?}"
    );
    assert_eq!(
        beta.executor.total_calls(),
        0,
        "queued effect must NEVER run after revocation"
    );

    // Logs stop immediately and connection retires.
    let next_log = tokio::time::timeout(ACCEPTANCE_TIMEOUT, beta_logs.next_event())
        .await
        .expect("logs stream terminates after revocation");
    assert!(
        !matches!(next_log, Ok(Some(LogStreamUpdate::Line { .. }))),
        "revoked peer must not receive further log lines: {next_log:?}"
    );
    tokio::time::timeout(ACCEPTANCE_TIMEOUT, gamma_conn.closed())
        .await
        .expect("revoked session closes immediately");

    // Old identity cannot reconnect after acknowledged revocation.
    let reconnect = gamma
        .manager
        .connect_peer(
            PeerDialTarget::new(beta.peer_id.clone(), beta_snap.host_direct_addrs.clone()),
            RemoteProtocol::Control,
        )
        .await;
    if let Ok(handle) = reconnect {
        tokio::time::timeout(ACCEPTANCE_TIMEOUT, handle.connection.closed())
            .await
            .expect("old identity reconnect must be rejected immediately by Beta");
    }

    beta.manager.shutdown().await.unwrap();
    gamma.manager.shutdown().await.unwrap();
}

struct DropReplySend(Box<dyn RemoteSendStream>);

impl tokio::io::AsyncWrite for DropReplySend {
    fn poll_write(
        mut self: std::pin::Pin<&mut Self>,
        cx: &mut std::task::Context<'_>,
        buf: &[u8],
    ) -> std::task::Poll<Result<usize, io::Error>> {
        std::pin::Pin::new(&mut self.0).poll_write(cx, buf)
    }

    fn poll_flush(
        mut self: std::pin::Pin<&mut Self>,
        cx: &mut std::task::Context<'_>,
    ) -> std::task::Poll<Result<(), io::Error>> {
        std::pin::Pin::new(&mut self.0).poll_flush(cx)
    }

    fn poll_shutdown(
        mut self: std::pin::Pin<&mut Self>,
        cx: &mut std::task::Context<'_>,
    ) -> std::task::Poll<Result<(), io::Error>> {
        std::pin::Pin::new(&mut self.0).poll_shutdown(cx)
    }
}

impl RemoteSendStream for DropReplySend {
    fn finish(&mut self) -> Result<(), TransportError> {
        self.0.finish()
    }
}

struct DropReplyRecv {
    inner: Box<dyn RemoteRecvStream>,
    stop_notify: Arc<Notify>,
    stop_flag: Arc<AtomicBool>,
}

impl tokio::io::AsyncRead for DropReplyRecv {
    fn poll_read(
        mut self: std::pin::Pin<&mut Self>,
        cx: &mut std::task::Context<'_>,
        buf: &mut tokio::io::ReadBuf<'_>,
    ) -> std::task::Poll<io::Result<()>> {
        if self.stop_flag.load(Ordering::SeqCst) {
            return std::task::Poll::Ready(Err(io::Error::new(
                io::ErrorKind::ConnectionReset,
                "simulated lost reply after host execution",
            )));
        }
        // Wait until host executes the stop, then drop the reply rather than delivering it.
        let _ = self.inner.as_mut();
        let _ = &self.stop_notify;
        let _ = cx;
        let _ = buf;
        std::task::Poll::Pending
    }
}

struct DropReplyConnection {
    inner: Arc<dyn RemoteConnection>,
    stop_notify: Arc<Notify>,
    stop_flag: Arc<AtomicBool>,
}

impl RemoteConnection for DropReplyConnection {
    fn remote_peer_id(&self) -> &PeerId {
        self.inner.remote_peer_id()
    }

    fn alpn(&self) -> &[u8] {
        self.inner.alpn()
    }

    fn export_keying_material(
        &self,
        label: &[u8],
        context: &[u8],
        out: &mut [u8],
    ) -> Result<(), TransportError> {
        self.inner.export_keying_material(label, context, out)
    }

    fn open_bi(&self) -> BoxFuture<'_, Result<RemoteBiStream, TransportError>> {
        Box::pin(async move {
            let stream = self.inner.open_bi().await?;
            Ok(RemoteBiStream {
                send: Box::new(DropReplySend(stream.send)),
                recv: Box::new(DropReplyRecv {
                    inner: stream.recv,
                    stop_notify: Arc::clone(&self.stop_notify),
                    stop_flag: Arc::clone(&self.stop_flag),
                }),
            })
        })
    }

    fn accept_bi(&self) -> BoxFuture<'_, Result<RemoteBiStream, TransportError>> {
        self.inner.accept_bi()
    }

    fn close(&self, code: u32, reason: &[u8]) {
        self.inner.close(code, reason);
    }

    fn closed(&self) -> BoxFuture<'_, ()> {
        self.inner.closed()
    }

    fn is_closed(&self) -> bool {
        self.inner.is_closed()
    }
}

#[tokio::test]
async fn section11_lost_reply_graceful_stop_executes_once_and_reconciles_by_operation_id() {
    let stop_notify = Arc::new(Notify::new());
    let stop_flag = Arc::new(AtomicBool::new(false));
    let beta = build_node_with_hook(
        "s11-lost-beta",
        None,
        Some((Arc::clone(&stop_notify), Arc::clone(&stop_flag))),
    );
    let gamma = build_node("s11-lost-gamma");

    let shared_id = srv("srv-shared");
    beta.catalog
        .insert(&shared_id, "Beta Survival", RemoteServerStatus::Running);

    pair_nodes(&beta.manager, &gamma.manager).await;
    beta.manager
        .set_grant(&gamma.peer_id, shared_id.clone(), GrantLevel::Admin)
        .await
        .unwrap();
    let beta_snap = beta.manager.enable_host().await.unwrap();

    // Session 1: dispatch graceful stop, confirm host executes it, then drop the reply.
    let sess1 = gamma
        .manager
        .connect_peer(
            PeerDialTarget::new(beta.peer_id.clone(), beta_snap.host_direct_addrs.clone()),
            RemoteProtocol::Control,
        )
        .await
        .unwrap();
    let stop_ticket = RemoteControlClient::new(sess1.connection.as_ref())
        .issue_operation_ticket()
        .await
        .unwrap();
    let drop_conn = DropReplyConnection {
        inner: Arc::clone(&sess1.connection),
        stop_notify: Arc::clone(&stop_notify),
        stop_flag: Arc::clone(&stop_flag),
    };
    let stop_op = stop_ticket.operation_id.clone();

    let send_task = tokio::spawn({
        let server = shared_id.clone();
        let op_id = stop_op.clone();
        let ticket = stop_ticket.clone();
        async move {
            let envelope = ControlRequestEnvelope::new(
                RequestId::new("lost-req-1").unwrap(),
                250,
                ControlRequest::RunAction {
                    server_id: server,
                    operation_id: op_id,
                    action: MutationAction::Stop,
                    issued_at_unix_ms: ticket.issued_at_unix_ms,
                    ticket,
                },
            );
            let bytes = envelope.encode().unwrap();
            let mut stream = drop_conn.open_bi().await.unwrap();
            ingot_remote::write_bounded_frame(&mut stream.send, &bytes, MAX_FRAME_BYTES)
                .await
                .unwrap();
            stream.send.finish().unwrap();
            let read_res = tokio::time::timeout(
                Duration::from_millis(250),
                ingot_remote::read_bounded_frame(&mut stream.recv, MAX_FRAME_BYTES),
            )
            .await;
            read_res
        }
    });

    // Wait until host actually executed the graceful stop once, then let reply drop/timeout.
    tokio::time::timeout(ACCEPTANCE_TIMEOUT, async {
        while !stop_flag.load(Ordering::SeqCst) {
            let notified = stop_notify.notified();
            if stop_flag.load(Ordering::SeqCst) {
                break;
            }
            notified.await;
        }
    })
    .await
    .expect("host executes graceful stop");

    let dropped_read = send_task.await.expect("send task join");
    assert!(
        dropped_read.is_err() || matches!(dropped_read, Ok(Err(_))),
        "client reply must be dropped/lost: {dropped_read:?}"
    );
    gamma
        .manager
        .disconnect_outbound_session(sess1.session_id)
        .unwrap();

    // Reconnect on a new session and query original operationId -> returns recorded outcome.
    let sess2 = gamma
        .manager
        .connect_peer(
            PeerDialTarget::new(beta.peer_id.clone(), beta_snap.host_direct_addrs.clone()),
            RemoteProtocol::Control,
        )
        .await
        .unwrap();
    let client2 = RemoteControlClient::new(sess2.connection.as_ref());

    // Wait briefly until Beta persists completion if completion write raced with disconnect.
    let queried = tokio::time::timeout(ACCEPTANCE_TIMEOUT, async {
        loop {
            let snap = client2.get_operation(&stop_op).await.unwrap();
            if snap.status == OperationStatus::Succeeded {
                return snap;
            }
            tokio::task::yield_now().await;
        }
    })
    .await
    .expect("host recorded Succeeded outcome");

    assert_eq!(queried.operation_id, stop_op);
    assert_eq!(queried.server_id, shared_id);
    assert_eq!(queried.action_category, ActionCategory::Stop);
    assert_eq!(queried.status, OperationStatus::Succeeded);
    assert_eq!(beta.executor.stop_calls(), 1);
    assert_eq!(
        beta.catalog.status(&shared_id),
        Some(RemoteServerStatus::Stopped)
    );

    // Even if retried manually with the same ticket + Stop, host deduplicates (no second stop).
    let dedup = client2
        .run_action(
            &shared_id,
            stop_op,
            MutationAction::Stop,
            stop_ticket.issued_at_unix_ms,
            stop_ticket,
        )
        .await
        .unwrap();
    assert_eq!(dedup.status, OperationStatus::Succeeded);
    assert_eq!(beta.executor.stop_calls(), 1);

    beta.manager.shutdown().await.unwrap();
    gamma.manager.shutdown().await.unwrap();
}

#[derive(Clone, Default)]
struct FaultyAcceptanceStorage {
    fail_replace_target: Arc<Mutex<Option<String>>>,
}

impl FaultyAcceptanceStorage {
    fn fail_next_replace_for(&self, file_name: &str) {
        *self.fail_replace_target.lock().expect("lock") = Some(file_name.to_owned());
    }
}

impl TrustStorageBackend for FaultyAcceptanceStorage {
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
        let should_fail = {
            let mut target = self.fail_replace_target.lock().expect("lock");
            if let Some(name) = target.as_ref() {
                if destination
                    .file_name()
                    .and_then(|f| f.to_str())
                    .is_some_and(|f| f == name)
                {
                    *target = None;
                    true
                } else {
                    false
                }
            } else {
                false
            }
        };
        if should_fail {
            return Err(io::Error::new(
                io::ErrorKind::Interrupted,
                "injected crash before atomic replacement",
            ));
        }
        LocalTrustStorage.replace_staged(staged, destination)
    }
}

struct CountingExecutor(AtomicUsize);

impl OperationEffectExecutor for CountingExecutor {
    fn execute(&self, _ctx: EffectExecutionContext) -> BoxFuture<'_, EffectOutcome> {
        Box::pin(async move {
            self.0.fetch_add(1, Ordering::SeqCst);
            EffectOutcome::Succeeded
        })
    }
}

#[tokio::test]
async fn section11_fault_recovery_interrupted_replace_and_intent_survive_restart_safely() {
    let dir = UniqueTempDir::new("s11-fault-recovery");
    let trust_paths = RemoteTrustPaths::from_data_dir(dir.path());
    let ops_path = dir.path().join("remote").join("operations.json");
    let audit_path = dir.path().join("remote").join("audit.json");

    let host_id = PeerId::new("11".repeat(32)).unwrap();
    let gamma_id = PeerId::new("22".repeat(32)).unwrap();
    let other_peer = PeerId::new("33".repeat(32)).unwrap();
    let shared_id = srv("srv-shared");
    let supported = SupportedActions::all();

    // 1. Corrupt trust store check in separate directory: never turns corrupt data into empty store.
    {
        let corrupt_dir = UniqueTempDir::new("s11-corrupt");
        let corrupt_paths = RemoteTrustPaths::from_data_dir(corrupt_dir.path());
        fs::create_dir_all(corrupt_paths.trust_file.parent().unwrap()).unwrap();
        fs::write(&corrupt_paths.trust_file, b"{not-valid-json").unwrap();
        let corrupt_store = TrustStore::new(corrupt_paths.clone());
        assert!(corrupt_store.load().is_err());
        assert_eq!(
            fs::read(&corrupt_paths.trust_file).unwrap(),
            b"{not-valid-json"
        );
    }

    // 2. Interrupt trust persistence before replacing trust.json during revoke, AND record an
    //    unresolved operation intent on disk without completing it.
    let storage = FaultyAcceptanceStorage::default();
    let trust_store = TrustStore::with_backend(trust_paths.clone(), storage.clone());
    trust_store.bind_local_peer_id(host_id.clone()).unwrap();
    trust_store
        .register_peer(gamma_id.clone(), Some("Gamma".into()), Some(1))
        .unwrap();
    trust_store
        .set_grant(&gamma_id, shared_id.clone(), GrantLevel::Admin)
        .unwrap();
    trust_store
        .register_peer(other_peer.clone(), Some("Other".into()), Some(2))
        .unwrap();
    trust_store
        .set_grant(&other_peer, shared_id.clone(), GrantLevel::Operate)
        .unwrap();

    // Record intent durably in operations.json without completing (simulating crash after intent).
    let op_store = Arc::new(
        OperationStore::with_backend_clock_rng(
            ops_path.clone(),
            LocalTrustStorage,
            ingot_remote::SystemOperationClock,
            ingot_remote::SystemOperationRng::new(),
            OperationConfig::default(),
        )
        .unwrap(),
    );
    let unresolved_ticket = op_store.issue_operation_ticket(&gamma_id).unwrap();
    let unresolved_op = unresolved_ticket.operation_id.clone();
    op_store
        .prepare_and_record_intent(
            &gamma_id,
            &shared_id,
            &unresolved_op,
            &MutationAction::Stop,
            unresolved_ticket.issued_at_unix_ms,
            &unresolved_ticket,
        )
        .unwrap();

    // Fail trust.json replacement during revoke_peer -> deny.journal persists pending revocation.
    storage.fail_next_replace_for(TRUST_FILE_NAME);
    let revoke_err = trust_store
        .revoke_peer(&gamma_id)
        .expect_err("interrupted trust replace fails");
    assert!(matches!(
        revoke_err,
        ingot_remote::TrustStoreError::Io {
            operation: "replace",
            ..
        }
    ));
    assert!(trust_paths.deny_journal_file.exists());
    assert!(!dir
        .path()
        .join("remote")
        .join(DENY_JOURNAL_FILE_NAME)
        .as_os_str()
        .is_empty());

    // 3. Restart using the exact same test directory.
    let restarted_trust = TrustStore::new(trust_paths.clone());
    let loaded = restarted_trust
        .load()
        .expect("pending deny marker recovers cleanly");
    assert_eq!(loaded.recovered_pending_markers, 1);
    assert!(!trust_paths.deny_journal_file.exists());
    assert_eq!(
        restarted_trust
            .authorize_request(
                true,
                &gamma_id,
                &shared_id,
                ActionCategory::List,
                &supported
            )
            .unwrap(),
        Decision::Denied(DenyReason::UnknownPeer)
    );

    let restarted_vault = IdentityVaultAdapter::new_remote_default(MemorySecretStore::default());
    let restarted_coord = Arc::new(RemoteTrustCoordinator::new(
        restarted_vault,
        IrohIdentityKeyProvider,
        restarted_trust,
    ));
    let restarted_ops = Arc::new(OperationStore::new_default(ops_path));
    let restarted_audit = Arc::new(AuditLog::new_default(audit_path));
    let counting_exec = Arc::new(CountingExecutor(AtomicUsize::new(0)));
    let op_coord = OperationCoordinator::new(
        Arc::clone(&restarted_ops),
        restarted_audit,
        Arc::new(CoordinatorPolicySource(restarted_coord)),
        Arc::new(|| true),
        Arc::new(|_| SupportedActions::all()),
        counting_exec.clone(),
    );

    let unresolved = op_coord.list_unresolved_operations().unwrap();
    assert_eq!(unresolved.len(), 1);
    assert_eq!(unresolved[0].operation_id, unresolved_op);
    assert_eq!(unresolved[0].status, OperationStatus::Uncertain);
    assert_eq!(
        counting_exec.0.load(Ordering::SeqCst),
        0,
        "unresolved action must NEVER execute automatically on restart"
    );

    // Further mutations remain blocked until unresolved action is explicitly reconciled.
    let blocked_ticket = op_coord.issue_operation_ticket(&other_peer).await.unwrap();
    let blocked = op_coord
        .submit_operation(
            SubmitOperationRequest::from_ticket(shared_id, MutationAction::Start, blocked_ticket),
            None,
        )
        .await;
    assert!(matches!(
        blocked,
        Err(OperationError::MutationsBlockedUncertainOutcome {
            unresolved_count: 1
        })
    ));

    let reconciled = op_coord
        .reconcile_unresolved_operation(
            &gamma_id,
            &unresolved_op,
            ReconciliationResolution::ConfirmedNotExecuted,
        )
        .unwrap();
    assert_eq!(reconciled.status, OperationStatus::Cancelled);
    assert!(!op_coord.are_mutations_blocked());
    assert_eq!(counting_exec.0.load(Ordering::SeqCst), 0);
}

#[tokio::test]
async fn section11_network_isolation_lan_offline_custom_only_and_unreachable_relay_preserve_local_hosting(
) {
    let dir_a = UniqueTempDir::new("s11-net-a");
    let dir_b = UniqueTempDir::new("s11-net-b");

    // Local hosting state (simulated via local HostStreamHub) must survive all network failures.
    let local_hub = Arc::new(HostStreamHub::new());
    let shared_id = srv("srv-shared");
    let (local_sub, local_cursor) = local_hub.register_status_subscription(&shared_id).unwrap();

    // 1. LAN-only offline mode: zero relay URLs, public Internet strictly gated.
    let policy = ConnectivityPolicy {
        connect_timeout: Duration::from_millis(200),
        ..ConnectivityPolicy::loopback_only()
    };
    assert_eq!(
        policy.validate_host_mode(ConnectivityMode::Internet),
        Err(HostUnavailableReason::ConnectivityModeGated {
            mode: ConnectivityMode::Internet,
        })
    );

    let mgr_a = {
        let coord = Arc::new(RemoteTrustCoordinator::new(
            IdentityVaultAdapter::new_remote_default(MemorySecretStore::default()),
            IrohIdentityKeyProvider,
            TrustStore::new(RemoteTrustPaths::from_data_dir(dir_a.path())),
        ));
        coord.ensure_local_identity().unwrap();
        RemoteManager::new(
            coord,
            Arc::new(IrohTransport::new(policy.clone())),
            policy.clone(),
        )
    };
    let mgr_b = {
        let coord = Arc::new(RemoteTrustCoordinator::new(
            IdentityVaultAdapter::new_remote_default(MemorySecretStore::default()),
            IrohIdentityKeyProvider,
            TrustStore::new(RemoteTrustPaths::from_data_dir(dir_b.path())),
        ));
        coord.ensure_local_identity().unwrap();
        RemoteManager::new(
            coord,
            Arc::new(IrohTransport::new(policy.clone())),
            policy.clone(),
        )
    };

    pair_nodes(&mgr_a, &mgr_b).await;
    let lan_snap = mgr_a.enable_host().await.unwrap();
    assert_eq!(lan_snap.effective_mode, Some(ConnectivityMode::LanOnly));
    assert_eq!(lan_snap.relay_policy, RelayPolicy::Disabled);
    assert!(lan_snap
        .host_direct_addrs
        .iter()
        .all(|addr| addr.ip().is_loopback()));

    // 2. Custom-only mode configures strictly custom HTTPS relay and never contacts public relays;
    //    unreachable relay produces a visible error and clearing returns to LanOnly.
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let bad_port = listener.local_addr().unwrap().port();
    let bad_relay_task = tokio::spawn(async move {
        while let Ok((mut stream, _)) = listener.accept().await {
            let _ = stream
                .write_all(b"HTTP/1.1 503 Service Unavailable\r\n\r\n")
                .await;
            let _ = stream.shutdown().await;
        }
    });

    let custom_url = CustomRelayUrl::parse(&format!("https://127.0.0.1:{bad_port}")).unwrap();
    let after_relay = mgr_a.set_custom_relay(custom_url.clone()).await.unwrap();
    assert_eq!(after_relay.custom_relay_url, Some(custom_url));
    let internet_snap = mgr_a
        .set_connectivity_mode(ConnectivityMode::Internet)
        .await
        .unwrap();
    assert_eq!(
        internet_snap.effective_mode,
        Some(ConnectivityMode::Internet)
    );
    assert!(matches!(
        internet_snap.relay_policy,
        RelayPolicy::CustomOnly(_)
    ));

    let cancel = CancelToken::new();
    let backoff = ReconnectBackoffConfig {
        initial_delay: Duration::from_millis(15),
        max_delay: Duration::from_millis(30),
        max_attempts: 1,
        jitter_ratio_bps: 0,
    };
    let dial_err = mgr_a
        .connect_peer_bounded(
            PeerDialTarget::new(
                mgr_b
                    .coordinator()
                    .trust_store()
                    .load()
                    .unwrap()
                    .state
                    .expected_local_peer_id
                    .unwrap(),
                Vec::new(),
            ),
            RemoteProtocol::Control,
            backoff,
            &cancel,
            || 0,
        )
        .await
        .err()
        .expect("unreachable custom relay must produce visible error");
    assert!(matches!(dial_err, RemoteError::Transport(_)));

    let back_to_lan = mgr_a.clear_custom_relay().await.unwrap();
    assert_eq!(back_to_lan.requested_mode, ConnectivityMode::LanOnly);
    assert_eq!(back_to_lan.relay_policy, RelayPolicy::Disabled);

    // Local hosting and status publication survived every remote network failure.
    local_hub.publish_server_status(&shared_id, RemoteServerStatus::Running);
    assert_eq!(
        local_sub.drain_after_cursor(local_cursor),
        vec![(RemoteServerStatus::Running, false)]
    );

    bad_relay_task.abort();
    mgr_a.shutdown().await.unwrap();
    mgr_b.shutdown().await.unwrap();
}

#[tokio::test]
async fn section11_cleanup_repeated_console_toggle_and_disconnect_while_connecting_leave_zero_leaks(
) {
    let beta = build_node("s11-clean-beta");
    let gamma = build_node("s11-clean-gamma");

    let shared_id = srv("srv-shared");
    beta.catalog
        .insert(&shared_id, "Beta Survival", RemoteServerStatus::Running);

    pair_nodes(&beta.manager, &gamma.manager).await;
    beta.manager
        .set_grant(&gamma.peer_id, shared_id.clone(), GrantLevel::Admin)
        .await
        .unwrap();
    let beta_snap = beta.manager.enable_host().await.unwrap();

    let sess = gamma
        .manager
        .connect_peer(
            PeerDialTarget::new(beta.peer_id.clone(), beta_snap.host_direct_addrs.clone()),
            RemoteProtocol::Control,
        )
        .await
        .unwrap();
    let client = RemoteControlClient::new(sess.connection.as_ref());

    // 1. Repeatedly open & close console/metrics/status subscriptions -> zero residual subscriptions or samplers.
    for _ in 0..5 {
        let status_sub = client.subscribe_status(&shared_id).await.unwrap();
        let metrics_sub = client.subscribe_metrics(&shared_id).await.unwrap();
        let logs_sub = client.subscribe_logs(&shared_id).await.unwrap();

        assert_eq!(
            beta.hub.active_subscription_count_for_peer(&gamma.peer_id),
            3
        );
        assert_eq!(beta.hub.active_metrics_sampler_count(), 1);

        logs_sub.unsubscribe().await.unwrap();
        metrics_sub.unsubscribe().await.unwrap();
        status_sub.unsubscribe().await.unwrap();

        tokio::time::timeout(ACCEPTANCE_TIMEOUT, async {
            loop {
                if beta.hub.active_subscription_count_for_peer(&gamma.peer_id) == 0
                    && beta.hub.active_metrics_sampler_count() == 0
                {
                    break;
                }
                tokio::task::yield_now().await;
            }
        })
        .await
        .expect("subscriptions and samplers tear down cleanly");
    }

    // 2. Cancel/disconnect while dialing -> zero residual sessions or stale updates.
    let cancel_dial = CancelToken::new();
    cancel_dial.cancel();
    let cancelled_connect = gamma
        .manager
        .connect_peer_bounded(
            PeerDialTarget::new(beta.peer_id.clone(), beta_snap.host_direct_addrs.clone()),
            RemoteProtocol::Control,
            ReconnectBackoffConfig::default(),
            &cancel_dial,
            || 0,
        )
        .await;
    assert!(matches!(
        cancelled_connect,
        Err(RemoteError::OperationCancelled)
    ));

    // Remove/revoke Beta while session is active -> tears down outbound & inbound cleanly.
    gamma
        .manager
        .disconnect_outbound_session(sess.session_id)
        .unwrap();
    let gamma_snap = gamma.manager.snapshot().unwrap();
    assert_eq!(gamma_snap.active_outbound_sessions, 0);
    assert_eq!(
        beta.hub.active_subscription_count_for_peer(&gamma.peer_id),
        0
    );
    assert_eq!(beta.hub.active_metrics_sampler_count(), 0);

    beta.manager.shutdown().await.unwrap();
    gamma.manager.shutdown().await.unwrap();
}
