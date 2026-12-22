use std::collections::HashMap;
use std::net::{Ipv4Addr, SocketAddr};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicU64, AtomicUsize, Ordering};
use std::sync::{Arc, Mutex, Weak};
use std::time::Duration;

use ingot_remote::identity::{
    DeviceSeed, IdentityKeyError, IdentityKeyProvider, IdentitySecretStore, IdentityVaultAdapter,
    IdentityVaultError,
};
use ingot_remote::pairing::{
    compute_hello_transcript, export_pairing_channel_binding, HelloTranscriptInputs, HexBytes16,
    HexBytes32, MAX_INVITATION_ADDRS,
};
use ingot_remote::transport::{
    BoxFuture, IncomingConnection, PeerDialTarget, PendingIncoming, RemoteBiStream,
    RemoteClientEndpoint, RemoteConnection, RemoteHostEndpoint, RemoteSendStream, RemoteTransport,
    TransportError,
};
use ingot_remote::{
    authorize, read_bounded_frame, read_bounded_frame_opt, write_bounded_frame, ActionCategory,
    AuthorizationRequest, ConnectivityMode, ConnectivityPolicy, Decision, DenyReason,
    LocalTrustStorage, PairingAttemptSnapshot, PairingAttemptState, PairingClock, PairingConfig,
    PairingError, PairingInvitation, PairingRateLimitConfig, PairingRng, PairingWireMessage,
    PeerId, RemoteManager, RemoteProtocol, RemoteTrustCoordinator, RemoteTrustPaths, ServerId,
    SupportedActions, TrustStore, WirePairingErrorCode, CLOSE_HOST_DISABLED, MAX_FRAME_BYTES,
    PAIRING_PROTOCOL_VERSION,
};
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::sync::{mpsc, Notify};

static TEST_DIR_SEQ: AtomicU64 = AtomicU64::new(0);
static FAKE_PAIR_SEQ: AtomicU64 = AtomicU64::new(1);

struct UniqueTempDir {
    path: PathBuf,
}

impl UniqueTempDir {
    fn new(label: &str) -> Self {
        let seq = TEST_DIR_SEQ.fetch_add(1, Ordering::Relaxed);
        let path = std::env::temp_dir().join(format!(
            "ingot-remote-b4-{label}-{}-{seq}",
            std::process::id()
        ));
        if path.exists() {
            let _ = std::fs::remove_dir_all(&path);
        }
        std::fs::create_dir_all(&path).expect("create test tempdir");
        Self { path }
    }

    fn path(&self) -> &Path {
        &self.path
    }
}

impl Drop for UniqueTempDir {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.path);
    }
}

#[derive(Clone, Default)]
struct FakeSecretStore {
    entries: Arc<Mutex<HashMap<(String, String), String>>>,
}

impl IdentitySecretStore for FakeSecretStore {
    fn read(&self, service: &str, entry: &str) -> Result<Option<String>, IdentityVaultError> {
        let guard = self.entries.lock().expect("lock store");
        Ok(guard.get(&(service.to_owned(), entry.to_owned())).cloned())
    }

    fn write(&self, service: &str, entry: &str, secret: &str) -> Result<(), IdentityVaultError> {
        let mut guard = self.entries.lock().expect("lock store");
        guard.insert((service.to_owned(), entry.to_owned()), secret.to_owned());
        Ok(())
    }

    fn delete(&self, service: &str, entry: &str) -> Result<(), IdentityVaultError> {
        let mut guard = self.entries.lock().expect("lock store");
        guard.remove(&(service.to_owned(), entry.to_owned()));
        Ok(())
    }
}

#[derive(Clone, Copy)]
struct DeterministicKeyProvider(u8);

impl IdentityKeyProvider for DeterministicKeyProvider {
    fn generate_seed(&self) -> Result<DeviceSeed, IdentityKeyError> {
        Ok(DeviceSeed::from_bytes([self.0; 32]))
    }

    fn derive_peer_id(&self, seed: &DeviceSeed) -> Result<PeerId, IdentityKeyError> {
        let byte = seed.as_bytes()[0];
        let hex = format!("{byte:02x}").repeat(32);
        Ok(PeerId::new(hex).expect("valid peer id"))
    }
}

fn peer_id_for_byte(byte: u8) -> PeerId {
    PeerId::new(format!("{byte:02x}").repeat(32)).expect("valid peer id")
}

#[derive(Clone)]
struct FakePairingClock {
    monotonic_ms: Arc<AtomicU64>,
    unix_ms: Arc<AtomicU64>,
}

impl FakePairingClock {
    fn new() -> Self {
        Self {
            monotonic_ms: Arc::new(AtomicU64::new(1_000_000)),
            unix_ms: Arc::new(AtomicU64::new(1_700_000_000_000)),
        }
    }

    fn advance_ms(&self, delta: u64) {
        self.monotonic_ms.fetch_add(delta, Ordering::SeqCst);
        self.unix_ms.fetch_add(delta, Ordering::SeqCst);
    }
}

impl PairingClock for FakePairingClock {
    fn now_monotonic_ms(&self) -> u64 {
        self.monotonic_ms.load(Ordering::SeqCst)
    }

    fn now_unix_ms(&self) -> u64 {
        self.unix_ms.load(Ordering::SeqCst)
    }
}

#[derive(Clone)]
struct DeterministicPairingRng {
    counter: Arc<AtomicU64>,
}

impl DeterministicPairingRng {
    fn new(seed: u64) -> Self {
        Self {
            counter: Arc::new(AtomicU64::new(seed)),
        }
    }
}

impl PairingRng for DeterministicPairingRng {
    fn fill_bytes(&self, dest: &mut [u8]) -> Result<(), PairingError> {
        let base = self.counter.fetch_add(1, Ordering::SeqCst);
        for (idx, byte) in dest.iter_mut().enumerate() {
            *byte = ((base.wrapping_mul(31).wrapping_add(idx as u64)) & 0xff) as u8;
        }
        Ok(())
    }
}

enum FrameAction {
    Forward,
    DropAndClose,
}

type FrameInspector = Arc<dyn Fn(&PeerId, &PeerId, &[u8]) -> FrameAction + Send + Sync>;

struct FakeSendStream(tokio::io::WriteHalf<tokio::io::DuplexStream>);

impl tokio::io::AsyncWrite for FakeSendStream {
    fn poll_write(
        mut self: std::pin::Pin<&mut Self>,
        cx: &mut std::task::Context<'_>,
        buf: &[u8],
    ) -> std::task::Poll<Result<usize, std::io::Error>> {
        std::pin::Pin::new(&mut self.0).poll_write(cx, buf)
    }

    fn poll_flush(
        mut self: std::pin::Pin<&mut Self>,
        cx: &mut std::task::Context<'_>,
    ) -> std::task::Poll<Result<(), std::io::Error>> {
        std::pin::Pin::new(&mut self.0).poll_flush(cx)
    }

    fn poll_shutdown(
        mut self: std::pin::Pin<&mut Self>,
        cx: &mut std::task::Context<'_>,
    ) -> std::task::Poll<Result<(), std::io::Error>> {
        std::pin::Pin::new(&mut self.0).poll_shutdown(cx)
    }
}

impl RemoteSendStream for FakeSendStream {
    fn finish(&mut self) -> Result<(), TransportError> {
        Ok(())
    }
}

struct FakeConnection {
    local_peer_id: PeerId,
    remote_peer_id: PeerId,
    alpn: Vec<u8>,
    channel_binding_seed: [u8; 32],
    closed: AtomicBool,
    closed_notify: Notify,
    inbound_bi_rx: tokio::sync::Mutex<mpsc::UnboundedReceiver<RemoteBiStream>>,
    outbound_bi_tx: mpsc::UnboundedSender<RemoteBiStream>,
    peer: Mutex<Option<Weak<FakeConnection>>>,
    inspector: Arc<Mutex<Option<FrameInspector>>>,
}

impl FakeConnection {
    fn pair(
        host_local_peer: PeerId,
        host_remote_peer: PeerId,
        client_local_peer: PeerId,
        client_remote_peer: PeerId,
        alpn: Vec<u8>,
        inspector: Arc<Mutex<Option<FrameInspector>>>,
    ) -> (Arc<Self>, Arc<Self>) {
        let (host_in_tx, host_in_rx) = mpsc::unbounded_channel();
        let (client_in_tx, client_in_rx) = mpsc::unbounded_channel();
        let seq = FAKE_PAIR_SEQ.fetch_add(1, Ordering::Relaxed);
        let mut channel_binding_seed = [0u8; 32];
        channel_binding_seed[..8].copy_from_slice(&seq.to_be_bytes());
        channel_binding_seed[8..16].copy_from_slice(&seq.to_le_bytes());

        let host_conn = Arc::new(Self {
            local_peer_id: host_local_peer,
            remote_peer_id: host_remote_peer,
            alpn: alpn.clone(),
            channel_binding_seed,
            closed: AtomicBool::new(false),
            closed_notify: Notify::new(),
            inbound_bi_rx: tokio::sync::Mutex::new(host_in_rx),
            outbound_bi_tx: client_in_tx,
            peer: Mutex::new(None),
            inspector: inspector.clone(),
        });
        let client_conn = Arc::new(Self {
            local_peer_id: client_local_peer,
            remote_peer_id: client_remote_peer,
            alpn,
            channel_binding_seed,
            closed: AtomicBool::new(false),
            closed_notify: Notify::new(),
            inbound_bi_rx: tokio::sync::Mutex::new(client_in_rx),
            outbound_bi_tx: host_in_tx,
            peer: Mutex::new(Some(Arc::downgrade(&host_conn))),
            inspector,
        });
        *host_conn.peer.lock().expect("lock peer") = Some(Arc::downgrade(&client_conn));
        (host_conn, client_conn)
    }

    fn close_local_only(&self) {
        self.closed.store(true, Ordering::SeqCst);
        self.closed_notify.notify_waiters();
    }
}

fn spawn_inspected_pipe(
    from: PeerId,
    to: PeerId,
    inspector: Arc<Mutex<Option<FrameInspector>>>,
    mut src: tokio::io::ReadHalf<tokio::io::DuplexStream>,
    mut dst: tokio::io::WriteHalf<tokio::io::DuplexStream>,
) {
    tokio::spawn(async move {
        loop {
            let mut len_buf = [0u8; 4];
            match src.read_exact(&mut len_buf).await {
                Ok(_) => {
                    let len = u32::from_be_bytes(len_buf) as usize;
                    if len > MAX_FRAME_BYTES {
                        let _ = dst.write_all(&len_buf).await;
                        let _ = dst.flush().await;
                        break;
                    }
                    let mut payload = vec![0u8; len];
                    if src.read_exact(&mut payload).await.is_err() {
                        break;
                    }
                    let action = {
                        let guard = inspector.lock().expect("lock inspector");
                        match guard.as_ref() {
                            Some(hook) => hook(&from, &to, &payload),
                            None => FrameAction::Forward,
                        }
                    };
                    match action {
                        FrameAction::Forward => {
                            if dst.write_all(&len_buf).await.is_err()
                                || dst.write_all(&payload).await.is_err()
                                || dst.flush().await.is_err()
                            {
                                break;
                            }
                        }
                        FrameAction::DropAndClose => {
                            let _ = dst.shutdown().await;
                            break;
                        }
                    }
                }
                Err(_) => {
                    let _ = dst.shutdown().await;
                    break;
                }
            }
        }
    });
}

impl RemoteConnection for FakeConnection {
    fn remote_peer_id(&self) -> &PeerId {
        &self.remote_peer_id
    }

    fn alpn(&self) -> &[u8] {
        &self.alpn
    }

    fn export_keying_material(
        &self,
        label: &[u8],
        context: &[u8],
        out: &mut [u8],
    ) -> Result<(), TransportError> {
        let mut remaining = out;
        let mut counter = 0u32;
        while !remaining.is_empty() {
            let mut ctx = ring::digest::Context::new(&ring::digest::SHA256);
            ctx.update(&self.channel_binding_seed);
            ctx.update(&(label.len() as u32).to_be_bytes());
            ctx.update(label);
            ctx.update(&(context.len() as u32).to_be_bytes());
            ctx.update(context);
            ctx.update(&counter.to_be_bytes());
            let digest = ctx.finish();
            let take = remaining.len().min(digest.as_ref().len());
            remaining[..take].copy_from_slice(&digest.as_ref()[..take]);
            remaining = &mut remaining[take..];
            counter = counter.saturating_add(1);
        }
        Ok(())
    }

    fn open_bi(&self) -> BoxFuture<'_, Result<RemoteBiStream, TransportError>> {
        Box::pin(async move {
            if self.is_closed() {
                return Err(TransportError::StreamClosed);
            }
            if self.inspector.lock().expect("lock").is_some() {
                let (local_sock, local_pipe) = tokio::io::duplex(128 * 1024);
                let (remote_pipe, remote_sock) = tokio::io::duplex(128 * 1024);
                let (local_r, local_w) = tokio::io::split(local_sock);
                let (lp_r, lp_w) = tokio::io::split(local_pipe);
                let (rp_r, rp_w) = tokio::io::split(remote_pipe);
                let (remote_r, remote_w) = tokio::io::split(remote_sock);

                spawn_inspected_pipe(
                    self.local_peer_id.clone(),
                    self.remote_peer_id.clone(),
                    self.inspector.clone(),
                    lp_r,
                    rp_w,
                );
                spawn_inspected_pipe(
                    self.remote_peer_id.clone(),
                    self.local_peer_id.clone(),
                    self.inspector.clone(),
                    rp_r,
                    lp_w,
                );

                self.outbound_bi_tx
                    .send(RemoteBiStream {
                        send: Box::new(FakeSendStream(remote_w)),
                        recv: Box::new(remote_r),
                    })
                    .map_err(|_| TransportError::StreamClosed)?;
                return Ok(RemoteBiStream {
                    send: Box::new(FakeSendStream(local_w)),
                    recv: Box::new(local_r),
                });
            }

            let (a, b) = tokio::io::duplex(128 * 1024);
            let (a_read, a_write) = tokio::io::split(a);
            let (b_read, b_write) = tokio::io::split(b);
            self.outbound_bi_tx
                .send(RemoteBiStream {
                    send: Box::new(FakeSendStream(b_write)),
                    recv: Box::new(b_read),
                })
                .map_err(|_| TransportError::StreamClosed)?;
            Ok(RemoteBiStream {
                send: Box::new(FakeSendStream(a_write)),
                recv: Box::new(a_read),
            })
        })
    }

    fn accept_bi(&self) -> BoxFuture<'_, Result<RemoteBiStream, TransportError>> {
        Box::pin(async move {
            let mut rx = self.inbound_bi_rx.lock().await;
            rx.recv().await.ok_or(TransportError::StreamClosed)
        })
    }

    fn close(&self, _code: u32, _reason: &[u8]) {
        self.close_local_only();
        if let Some(peer_weak) = self.peer.lock().expect("lock peer").as_ref() {
            if let Some(peer) = peer_weak.upgrade() {
                peer.close_local_only();
            }
        }
    }

    fn closed(&self) -> BoxFuture<'_, ()> {
        Box::pin(async move {
            if self.is_closed() {
                return;
            }
            self.closed_notify.notified().await;
        })
    }

    fn is_closed(&self) -> bool {
        self.closed.load(Ordering::SeqCst)
    }
}

struct FakePendingIncoming {
    remote_peer_id: PeerId,
    alpn: Vec<u8>,
    connection: Arc<FakeConnection>,
}

impl PendingIncoming for FakePendingIncoming {
    fn finish_handshake(
        self: Box<Self>,
    ) -> BoxFuture<'static, Result<IncomingConnection, TransportError>> {
        Box::pin(async move {
            Ok(IncomingConnection {
                remote_peer_id: self.remote_peer_id,
                alpn: self.alpn,
                connection: self.connection,
            })
        })
    }

    fn refuse(self: Box<Self>) {
        self.connection.close(CLOSE_HOST_DISABLED, b"refused");
    }
}

type PendingIncomingTx = mpsc::UnboundedSender<Box<dyn PendingIncoming>>;

#[derive(Clone, Default)]
struct FakeNetwork {
    hosts: Arc<Mutex<HashMap<SocketAddr, (PeerId, PendingIncomingTx)>>>,
    next_port: Arc<AtomicUsize>,
    inspector: Arc<Mutex<Option<FrameInspector>>>,
}

impl FakeNetwork {
    fn new() -> Self {
        Self {
            hosts: Arc::new(Mutex::new(HashMap::new())),
            next_port: Arc::new(AtomicUsize::new(45_000)),
            inspector: Arc::new(Mutex::new(None)),
        }
    }

    fn alloc_addr(&self) -> SocketAddr {
        let port = self.next_port.fetch_add(1, Ordering::SeqCst) as u16;
        SocketAddr::from((Ipv4Addr::LOCALHOST, port))
    }

    fn set_inspector(&self, hook: Option<FrameInspector>) {
        *self.inspector.lock().expect("lock inspector") = hook;
    }
}

#[derive(Clone)]
struct FakeTransport {
    network: FakeNetwork,
    local_peer_id: PeerId,
    skip_target_peer_check: bool,
}

impl FakeTransport {
    fn new(network: FakeNetwork, local_peer_id: PeerId) -> Self {
        Self {
            network,
            local_peer_id,
            skip_target_peer_check: false,
        }
    }
}

struct FakeHostEndpoint {
    local_peer_id: PeerId,
    addr: SocketAddr,
    rx: tokio::sync::Mutex<mpsc::UnboundedReceiver<Box<dyn PendingIncoming>>>,
    network: FakeNetwork,
}

impl RemoteHostEndpoint for FakeHostEndpoint {
    fn local_peer_id(&self) -> &PeerId {
        &self.local_peer_id
    }

    fn direct_addrs(&self) -> Vec<SocketAddr> {
        vec![self.addr]
    }

    fn set_alpns(&self, _alpns: Vec<Vec<u8>>) {}

    fn accept(&self) -> BoxFuture<'_, Option<Box<dyn PendingIncoming>>> {
        Box::pin(async move {
            let mut rx = self.rx.lock().await;
            rx.recv().await
        })
    }

    fn close(&self, _timeout: Duration) -> BoxFuture<'_, ()> {
        Box::pin(async move {
            self.network
                .hosts
                .lock()
                .expect("lock hosts")
                .remove(&self.addr);
        })
    }
}

struct FakeClientEndpoint {
    local_peer_id: PeerId,
    network: FakeNetwork,
    skip_target_peer_check: bool,
}

impl RemoteClientEndpoint for FakeClientEndpoint {
    fn local_peer_id(&self) -> &PeerId {
        &self.local_peer_id
    }

    fn direct_addrs(&self) -> Vec<SocketAddr> {
        Vec::new()
    }

    fn connect(
        &self,
        target: PeerDialTarget,
        alpn: Vec<u8>,
        _timeout: Duration,
    ) -> BoxFuture<'_, Result<Arc<dyn RemoteConnection>, TransportError>> {
        Box::pin(async move {
            let Some(&addr) = target.direct_addrs.first() else {
                return Err(TransportError::ConnectFailed(
                    "no target address".to_string(),
                ));
            };
            let (host_peer_id, sender) = self
                .network
                .hosts
                .lock()
                .expect("lock hosts")
                .get(&addr)
                .cloned()
                .ok_or_else(|| {
                    TransportError::ConnectFailed("host listener not active".to_string())
                })?;

            if !self.skip_target_peer_check && host_peer_id != target.peer_id {
                return Err(TransportError::PeerIdentityMismatch {
                    expected: target.peer_id,
                    actual: host_peer_id,
                });
            }

            let (host_conn, client_conn) = FakeConnection::pair(
                host_peer_id.clone(),
                self.local_peer_id.clone(),
                self.local_peer_id.clone(),
                host_peer_id,
                alpn.clone(),
                self.network.inspector.clone(),
            );
            sender
                .send(Box::new(FakePendingIncoming {
                    remote_peer_id: self.local_peer_id.clone(),
                    alpn,
                    connection: host_conn,
                }))
                .map_err(|_| TransportError::ConnectFailed("host closed".to_string()))?;
            Ok(client_conn as Arc<dyn RemoteConnection>)
        })
    }

    fn close(&self, _timeout: Duration) -> BoxFuture<'_, ()> {
        Box::pin(async move {})
    }
}

impl RemoteTransport for FakeTransport {
    type Host = FakeHostEndpoint;
    type Client = FakeClientEndpoint;

    fn bind_host(
        &self,
        _seed: &DeviceSeed,
        _mode: ConnectivityMode,
        _alpns: Vec<Vec<u8>>,
    ) -> BoxFuture<'_, Result<Self::Host, TransportError>> {
        let this = self.clone();
        Box::pin(async move {
            let addr = this.network.alloc_addr();
            let (tx, rx) = mpsc::unbounded_channel();
            this.network
                .hosts
                .lock()
                .expect("lock hosts")
                .insert(addr, (this.local_peer_id.clone(), tx));
            Ok(FakeHostEndpoint {
                local_peer_id: this.local_peer_id.clone(),
                addr,
                rx: tokio::sync::Mutex::new(rx),
                network: this.network.clone(),
            })
        })
    }

    fn bind_client(
        &self,
        _seed: &DeviceSeed,
        _mode: ConnectivityMode,
    ) -> BoxFuture<'_, Result<Self::Client, TransportError>> {
        let this = self.clone();
        Box::pin(async move {
            Ok(FakeClientEndpoint {
                local_peer_id: this.local_peer_id.clone(),
                network: this.network.clone(),
                skip_target_peer_check: this.skip_target_peer_check,
            })
        })
    }
}

type TestManager =
    RemoteManager<FakeSecretStore, DeterministicKeyProvider, LocalTrustStorage, FakeTransport>;

struct TestNode {
    _dir: UniqueTempDir,
    manager: TestManager,
    peer_id: PeerId,
}

struct NodeConfig {
    dir: UniqueTempDir,
    network: FakeNetwork,
    id_byte: u8,
    clock: FakePairingClock,
    rng_seed: u64,
    pairing_config: PairingConfig,
    skip_target_peer_check: bool,
}

fn build_node_with_config(cfg: NodeConfig) -> TestNode {
    let trust_paths = RemoteTrustPaths::from_data_dir(cfg.dir.path());
    let trust_store = TrustStore::new(trust_paths);
    let vault = IdentityVaultAdapter::new_remote_default(FakeSecretStore::default());
    let coordinator = Arc::new(RemoteTrustCoordinator::new(
        vault,
        DeterministicKeyProvider(cfg.id_byte),
        trust_store,
    ));
    let peer_id = peer_id_for_byte(cfg.id_byte);
    let mut transport_val = FakeTransport::new(cfg.network, peer_id.clone());
    transport_val.skip_target_peer_check = cfg.skip_target_peer_check;
    let transport = Arc::new(transport_val);
    let manager = RemoteManager::new(
        coordinator,
        transport.clone(),
        ConnectivityPolicy::loopback_only(),
    )
    .with_pairing_dependencies(
        Arc::new(cfg.clock),
        Arc::new(DeterministicPairingRng::new(cfg.rng_seed)),
        cfg.pairing_config,
    );
    TestNode {
        _dir: cfg.dir,
        manager,
        peer_id,
    }
}

fn build_node(
    network: FakeNetwork,
    id_byte: u8,
    clock: FakePairingClock,
    rng_seed: u64,
) -> TestNode {
    build_node_with_config(NodeConfig {
        dir: UniqueTempDir::new(&format!("node-{id_byte}")),
        network,
        id_byte,
        clock,
        rng_seed,
        pairing_config: PairingConfig::default(),
        skip_target_peer_check: false,
    })
}

async fn wait_for_attempt_state(
    manager: &TestManager,
    attempt_id: &str,
    predicate: impl Fn(&PairingAttemptSnapshot) -> bool,
) -> PairingAttemptSnapshot {
    let mut rx = manager.subscribe_pairing();
    tokio::time::timeout(Duration::from_secs(3), async {
        loop {
            if let Ok(snap) = manager.pairing_attempt(attempt_id) {
                if predicate(&snap) {
                    return snap;
                }
            }
            if rx.changed().await.is_err() {
                panic!("pairing updates channel closed");
            }
        }
    })
    .await
    .expect("timed out waiting for pairing state")
}

fn assert_zero_server_visibility(manager: &TestManager, peer_id: &PeerId) {
    let policy = manager
        .coordinator()
        .trust_store()
        .load_policy()
        .expect("load policy");
    assert!(policy.has_peer(peer_id));
    let server = ServerId::new("srv-1").unwrap();
    let decision = authorize(AuthorizationRequest {
        host_enabled: true,
        peer_id,
        server_id: &server,
        action: ActionCategory::List,
        policy: &policy,
        supported: &SupportedActions::all(),
    });
    assert_eq!(decision, Decision::Denied(DenyReason::Unavailable));
}

#[tokio::test]
async fn pairing_succeeds_both_directions_with_zero_server_visibility() {
    let net = FakeNetwork::new();
    let clock = FakePairingClock::new();
    let node_a = build_node(net.clone(), 0x11, clock.clone(), 100);
    let node_b = build_node(net.clone(), 0x22, clock.clone(), 200);

    // Direction 1: A invites B
    let started_ab = node_a.manager.begin_pairing().await.expect("A begins");
    let attempt_ab = started_ab.snapshot.attempt_id.clone();

    let joiner_snap = node_b
        .manager
        .join_pairing(&started_ab.qr_payload)
        .await
        .expect("B joins A");
    let inviter_snap = wait_for_attempt_state(&node_a.manager, &attempt_ab, |s| {
        matches!(s.state, PairingAttemptState::Comparing { .. })
    })
    .await;

    assert_eq!(joiner_snap.sas_code(), inviter_snap.sas_code());
    assert!(joiner_snap.sas_code().is_some());

    node_a.manager.confirm_pairing(&attempt_ab).await.unwrap();
    node_b.manager.confirm_pairing(&attempt_ab).await.unwrap();

    wait_for_attempt_state(&node_a.manager, &attempt_ab, |s| {
        matches!(s.state, PairingAttemptState::Paired { .. })
    })
    .await;
    wait_for_attempt_state(&node_b.manager, &attempt_ab, |s| {
        matches!(s.state, PairingAttemptState::Paired { .. })
    })
    .await;

    assert_zero_server_visibility(&node_a.manager, &node_b.peer_id);
    assert_zero_server_visibility(&node_b.manager, &node_a.peer_id);

    // Direction 2: B invites A (also verifying repeated pairing updates cleanly without grants)
    let started_ba = node_b.manager.begin_pairing().await.expect("B begins");
    let attempt_ba = started_ba.snapshot.attempt_id.clone();
    let a_join = node_a
        .manager
        .join_pairing(&started_ba.qr_payload)
        .await
        .expect("A joins B");
    let b_inv = wait_for_attempt_state(&node_b.manager, &attempt_ba, |s| {
        matches!(s.state, PairingAttemptState::Comparing { .. })
    })
    .await;
    assert_eq!(a_join.sas_code(), b_inv.sas_code());

    node_b.manager.confirm_pairing(&attempt_ba).await.unwrap();
    node_a.manager.confirm_pairing(&attempt_ba).await.unwrap();

    wait_for_attempt_state(&node_a.manager, &attempt_ba, |s| {
        matches!(s.state, PairingAttemptState::Paired { .. })
    })
    .await;
    wait_for_attempt_state(&node_b.manager, &attempt_ba, |s| {
        matches!(s.state, PairingAttemptState::Paired { .. })
    })
    .await;

    assert_zero_server_visibility(&node_a.manager, &node_b.peer_id);
    assert_zero_server_visibility(&node_b.manager, &node_a.peer_id);

    node_a.manager.shutdown().await.unwrap();
    node_b.manager.shutdown().await.unwrap();
}

#[tokio::test]
async fn wrong_inviter_peer_id_mismatch_after_pinning_is_rejected() {
    let net = FakeNetwork::new();
    let clock = FakePairingClock::new();
    let inviter_a = build_node(net.clone(), 0x31, clock.clone(), 1);
    let rogue_c = build_node(net.clone(), 0x33, clock.clone(), 3);
    // Joiner transport skips transport-level peer check so pairing protocol pinning check is exercised too.
    let joiner_b = build_node_with_config(NodeConfig {
        dir: UniqueTempDir::new("joiner-wrong-inviter"),
        network: net.clone(),
        id_byte: 0x32,
        clock,
        rng_seed: 2,
        pairing_config: PairingConfig::default(),
        skip_target_peer_check: true,
    });

    let started = inviter_a.manager.begin_pairing().await.unwrap();
    let rogue_snap = rogue_c.manager.set_pairing_admission(true).await.unwrap();

    // Tamper only the direct_addrs to point at Rogue C while invitation pins Inviter A's PeerId.
    let mut parsed =
        PairingInvitation::parse(&started.qr_payload, Some(&joiner_b.peer_id)).unwrap();
    parsed.direct_addrs = rogue_snap.host_direct_addrs;
    let tampered_qr = parsed.to_qr_string();

    let err = joiner_b
        .manager
        .join_pairing(&tampered_qr)
        .await
        .expect_err("wrong inviter PeerId must fail after pinning");
    assert!(matches!(
        err,
        PairingError::WrongPeer { expected, actual }
            if expected == inviter_a.peer_id && actual == rogue_c.peer_id
    ));

    inviter_a.manager.shutdown().await.unwrap();
    rogue_c.manager.shutdown().await.unwrap();
    joiner_b.manager.shutdown().await.unwrap();
}

#[tokio::test]
async fn second_claimant_is_rejected_after_atomic_reservation_while_first_completes() {
    let net = FakeNetwork::new();
    let clock = FakePairingClock::new();
    let inviter_a = build_node(net.clone(), 0x41, clock.clone(), 10);
    let joiner_b = build_node(net.clone(), 0x42, clock.clone(), 20);
    let claimant_c = build_node(net.clone(), 0x43, clock.clone(), 30);

    let started = inviter_a.manager.begin_pairing().await.unwrap();
    let attempt_id = started.snapshot.attempt_id.clone();

    // First claimant B joins and atomically reserves the invitation.
    let b_snap = joiner_b
        .manager
        .join_pairing(&started.qr_payload)
        .await
        .expect("B reserves");
    let a_snap = wait_for_attempt_state(&inviter_a.manager, &attempt_id, |s| {
        matches!(s.state, PairingAttemptState::Comparing { .. })
    })
    .await;
    assert_eq!(a_snap.peer_id(), Some(&joiner_b.peer_id));
    assert_eq!(b_snap.sas_code(), a_snap.sas_code());

    // Second claimant C with the same valid invitation is rejected without breaking B.
    let c_err = claimant_c
        .manager
        .join_pairing(&started.qr_payload)
        .await
        .expect_err("second claimant must be rejected");
    assert!(matches!(c_err, PairingError::AlreadyReserved));

    // B and A finish pairing cleanly.
    inviter_a
        .manager
        .confirm_pairing(&attempt_id)
        .await
        .unwrap();
    joiner_b.manager.confirm_pairing(&attempt_id).await.unwrap();
    wait_for_attempt_state(&inviter_a.manager, &attempt_id, |s| {
        matches!(s.state, PairingAttemptState::Paired { .. })
    })
    .await;
    wait_for_attempt_state(&joiner_b.manager, &attempt_id, |s| {
        matches!(s.state, PairingAttemptState::Paired { .. })
    })
    .await;

    let a_policy = inviter_a
        .manager
        .coordinator()
        .trust_store()
        .load_policy()
        .unwrap();
    assert!(a_policy.has_peer(&joiner_b.peer_id));
    assert!(!a_policy.has_peer(&claimant_c.peer_id));

    inviter_a.manager.shutdown().await.unwrap();
    joiner_b.manager.shutdown().await.unwrap();
    claimant_c.manager.shutdown().await.unwrap();
}

#[tokio::test]
async fn swapped_roles_reflection_and_replay_are_rejected() {
    let net = FakeNetwork::new();
    let clock = FakePairingClock::new();
    let inviter_a = build_node(net.clone(), 0x51, clock.clone(), 11);
    let joiner_b = build_node(net.clone(), 0x52, clock.clone(), 22);

    let captured_hello: Arc<Mutex<Option<Vec<u8>>>> = Arc::new(Mutex::new(None));
    let cap_clone = captured_hello.clone();
    let b_id = joiner_b.peer_id.clone();
    net.set_inspector(Some(Arc::new(move |from, _to, payload| {
        if from == &b_id && payload.windows(b"hello".len()).any(|w| w == b"hello") {
            let mut slot = cap_clone.lock().unwrap();
            if slot.is_none() {
                *slot = Some(payload.to_vec());
            }
        }
        FrameAction::Forward
    })));

    let started = inviter_a.manager.begin_pairing().await.unwrap();
    let attempt_id = started.snapshot.attempt_id.clone();
    let parsed = PairingInvitation::parse(&started.qr_payload, Some(&joiner_b.peer_id)).unwrap();

    // 1. Swapped roles in PairHello transcript (joiner & inviter reversed in T_hello):
    {
        let target = PeerDialTarget::new(inviter_a.peer_id.clone(), parsed.direct_addrs.clone());
        let handle = joiner_b
            .manager
            .connect_peer(target.clone(), RemoteProtocol::Pairing)
            .await
            .unwrap();
        let tls_binding = export_pairing_channel_binding(handle.connection.as_ref()).unwrap();
        let swapped_t_hello = compute_hello_transcript(&HelloTranscriptInputs {
            version: PAIRING_PROTOCOL_VERSION,
            invitation_id: &parsed.invitation_id,
            inviter_peer_id: &joiner_b.peer_id,
            joiner_peer_id: &inviter_a.peer_id,
            tls_binding: &tls_binding,
            joiner_nonce: &[0x99; 32],
        })
        .unwrap();
        let swapped_mac = ingot_remote::pairing::compute_joiner_hello_mac(
            parsed.secret.as_bytes(),
            &parsed.invitation_id,
            &tls_binding,
            &swapped_t_hello,
        )
        .unwrap();
        let mut bi = handle.connection.open_bi().await.unwrap();
        let bad_hello = PairingWireMessage::Hello {
            version: PAIRING_PROTOCOL_VERSION,
            invitation_id: HexBytes16(parsed.invitation_id),
            joiner_nonce: HexBytes32([0x99; 32]),
            joiner_mac: HexBytes32(swapped_mac),
        };
        write_bounded_frame(&mut bi.send, &bad_hello.encode().unwrap(), MAX_FRAME_BYTES)
            .await
            .unwrap();
        let reply = PairingWireMessage::decode(
            &read_bounded_frame(&mut bi.recv, MAX_FRAME_BYTES)
                .await
                .unwrap(),
        )
        .unwrap();
        assert_eq!(
            reply,
            PairingWireMessage::Error {
                version: PAIRING_PROTOCOL_VERSION,
                code: WirePairingErrorCode::AuthenticationFailed,
            }
        );
        joiner_b
            .manager
            .disconnect_outbound_session(handle.session_id)
            .unwrap();
    }

    // Invalid MAC above must NOT have consumed the invitation: legitimate B joins!
    joiner_b
        .manager
        .join_pairing(&started.qr_payload)
        .await
        .expect("legitimate join succeeds after failed spoof");
    wait_for_attempt_state(&inviter_a.manager, &attempt_id, |s| {
        matches!(s.state, PairingAttemptState::Comparing { .. })
    })
    .await;

    // 2. Replay captured PairHello on a new connection (fails due to AlreadyReserved AND new TLS binding).
    let raw_hello = captured_hello
        .lock()
        .unwrap()
        .clone()
        .expect("captured PairHello");
    {
        let target = PeerDialTarget::new(inviter_a.peer_id.clone(), parsed.direct_addrs.clone());
        let handle = joiner_b
            .manager
            .connect_peer(target, RemoteProtocol::Pairing)
            .await
            .unwrap();
        let mut bi = handle.connection.open_bi().await.unwrap();
        write_bounded_frame(&mut bi.send, &raw_hello, MAX_FRAME_BYTES)
            .await
            .unwrap();
        let reply = PairingWireMessage::decode(
            &read_bounded_frame(&mut bi.recv, MAX_FRAME_BYTES)
                .await
                .unwrap(),
        )
        .unwrap();
        assert!(matches!(
            reply,
            PairingWireMessage::Error {
                code: WirePairingErrorCode::AlreadyReserved
                    | WirePairingErrorCode::AuthenticationFailed,
                ..
            }
        ));
        joiner_b
            .manager
            .disconnect_outbound_session(handle.session_id)
            .unwrap();
    }

    // 3. Replay captured PairHello against a NEW invitation (different invitation_id + TLS binding).
    let started2 = inviter_a.manager.begin_pairing().await.unwrap();
    let parsed2 = PairingInvitation::parse(&started2.qr_payload, Some(&joiner_b.peer_id)).unwrap();
    {
        let target = PeerDialTarget::new(inviter_a.peer_id.clone(), parsed2.direct_addrs.clone());
        let handle = joiner_b
            .manager
            .connect_peer(target, RemoteProtocol::Pairing)
            .await
            .unwrap();
        let mut bi = handle.connection.open_bi().await.unwrap();
        write_bounded_frame(&mut bi.send, &raw_hello, MAX_FRAME_BYTES)
            .await
            .unwrap();
        let reply = PairingWireMessage::decode(
            &read_bounded_frame(&mut bi.recv, MAX_FRAME_BYTES)
                .await
                .unwrap(),
        )
        .unwrap();
        assert_eq!(
            reply,
            PairingWireMessage::Error {
                version: PAIRING_PROTOCOL_VERSION,
                code: WirePairingErrorCode::Expired,
            }
        );
        joiner_b
            .manager
            .disconnect_outbound_session(handle.session_id)
            .unwrap();
    }

    // 4. Unsupported wire version frame is rejected cleanly.
    {
        let target = PeerDialTarget::new(inviter_a.peer_id.clone(), parsed2.direct_addrs);
        let handle = joiner_b
            .manager
            .connect_peer(target, RemoteProtocol::Pairing)
            .await
            .unwrap();
        let mut bi = handle.connection.open_bi().await.unwrap();
        let bad_ver = br#"{"type":"hello","version":9,"invitation_id":"11111111111111111111111111111111","joiner_nonce":"2222222222222222222222222222222222222222222222222222222222222222","joiner_mac":"3333333333333333333333333333333333333333333333333333333333333333"}"#;
        write_bounded_frame(&mut bi.send, bad_ver, MAX_FRAME_BYTES)
            .await
            .unwrap();
        let reply = PairingWireMessage::decode(
            &read_bounded_frame(&mut bi.recv, MAX_FRAME_BYTES)
                .await
                .unwrap(),
        )
        .unwrap();
        assert_eq!(
            reply,
            PairingWireMessage::Error {
                version: PAIRING_PROTOCOL_VERSION,
                code: WirePairingErrorCode::UnsupportedVersion,
            }
        );
        joiner_b
            .manager
            .disconnect_outbound_session(handle.session_id)
            .unwrap();
    }

    net.set_inspector(None);
    inviter_a.manager.shutdown().await.unwrap();
    joiner_b.manager.shutdown().await.unwrap();
}

#[tokio::test]
async fn expiry_past_two_minute_deadline_and_late_confirmations_cannot_revive() {
    let net = FakeNetwork::new();
    let clock = FakePairingClock::new();
    let inviter_a = build_node(net.clone(), 0x61, clock.clone(), 1);
    let joiner_b = build_node(net.clone(), 0x62, clock.clone(), 2);

    // Case 1: Expiry before join.
    let expired_start = inviter_a.manager.begin_pairing().await.unwrap();
    clock.advance_ms(120_000);
    let err = joiner_b
        .manager
        .join_pairing(&expired_start.qr_payload)
        .await
        .expect_err("expired invitation must fail");
    assert!(matches!(err, PairingError::Expired));

    // Case 2: Join within window, then advance past 2 minutes before confirm.
    let started = inviter_a.manager.begin_pairing().await.unwrap();
    let attempt_id = started.snapshot.attempt_id.clone();
    joiner_b
        .manager
        .join_pairing(&started.qr_payload)
        .await
        .expect("join within window");
    wait_for_attempt_state(&inviter_a.manager, &attempt_id, |s| {
        matches!(s.state, PairingAttemptState::Comparing { .. })
    })
    .await;

    // Advance past deadline (120,000 ms).
    clock.advance_ms(120_001);

    let confirm_err = inviter_a
        .manager
        .confirm_pairing(&attempt_id)
        .await
        .expect_err("late confirm cannot revive expired attempt");
    assert!(matches!(confirm_err, PairingError::Expired));
    let joiner_confirm_err = joiner_b
        .manager
        .confirm_pairing(&attempt_id)
        .await
        .expect_err("late joiner confirm cannot revive expired attempt");
    assert!(matches!(joiner_confirm_err, PairingError::Expired));

    assert!(inviter_a
        .manager
        .coordinator()
        .trust_store()
        .load()
        .unwrap()
        .state
        .peers
        .is_empty());
    assert!(joiner_b
        .manager
        .coordinator()
        .trust_store()
        .load()
        .unwrap()
        .state
        .pending_pairing
        .is_none());

    inviter_a.manager.shutdown().await.unwrap();
    joiner_b.manager.shutdown().await.unwrap();
}

#[tokio::test]
async fn sas_mismatch_and_local_cancel_clear_pending_state_with_zero_peers() {
    let net = FakeNetwork::new();
    let clock = FakePairingClock::new();
    let inviter_a = build_node(net.clone(), 0x71, clock.clone(), 1);
    let joiner_b = build_node(net.clone(), 0x72, clock.clone(), 2);

    // 1. Inviter confirms (persisting PendingPairingRecord), then Joiner rejects SAS mismatch.
    let started = inviter_a.manager.begin_pairing().await.unwrap();
    let attempt_id = started.snapshot.attempt_id.clone();
    joiner_b
        .manager
        .join_pairing(&started.qr_payload)
        .await
        .unwrap();
    wait_for_attempt_state(&inviter_a.manager, &attempt_id, |s| {
        matches!(s.state, PairingAttemptState::Comparing { .. })
    })
    .await;

    inviter_a
        .manager
        .confirm_pairing(&attempt_id)
        .await
        .unwrap();
    assert!(inviter_a
        .manager
        .coordinator()
        .trust_store()
        .load()
        .unwrap()
        .state
        .pending_pairing
        .is_some());

    joiner_b
        .manager
        .reject_pairing_mismatch(&attempt_id)
        .await
        .unwrap();
    wait_for_attempt_state(&inviter_a.manager, &attempt_id, |s| s.is_terminal()).await;

    let inviter_trust = inviter_a
        .manager
        .coordinator()
        .trust_store()
        .load()
        .unwrap()
        .state;
    assert!(inviter_trust.pending_pairing.is_none());
    assert!(inviter_trust.peers.is_empty());

    // 2. Local cancellation before confirmation.
    let started2 = inviter_a.manager.begin_pairing().await.unwrap();
    let attempt_id2 = started2.snapshot.attempt_id.clone();
    joiner_b
        .manager
        .join_pairing(&started2.qr_payload)
        .await
        .unwrap();
    wait_for_attempt_state(&inviter_a.manager, &attempt_id2, |s| {
        matches!(s.state, PairingAttemptState::Comparing { .. })
    })
    .await;

    inviter_a
        .manager
        .cancel_pairing(&attempt_id2)
        .await
        .unwrap();
    let b_snap = wait_for_attempt_state(&joiner_b.manager, &attempt_id2, |s| s.is_terminal()).await;
    assert_eq!(b_snap.state, PairingAttemptState::Cancelled);
    assert!(inviter_a
        .manager
        .coordinator()
        .trust_store()
        .load()
        .unwrap()
        .state
        .peers
        .is_empty());

    inviter_a.manager.shutdown().await.unwrap();
    joiner_b.manager.shutdown().await.unwrap();
}

#[tokio::test]
async fn rate_limiting_blocks_before_mac_work_and_recovers_after_cooldown() {
    let net = FakeNetwork::new();
    let clock = FakePairingClock::new();
    let strict_config = PairingConfig {
        ttl_ms: 120_000,
        rate_limit: PairingRateLimitConfig {
            window_ms: 10_000,
            max_attempts_per_window: 5,
            cooldown_after_failures: 2,
            cooldown_ms: 5_000,
        },
    };
    let inviter_a = build_node_with_config(NodeConfig {
        dir: UniqueTempDir::new("ratelimit-a"),
        network: net.clone(),
        id_byte: 0x81,
        clock: clock.clone(),
        rng_seed: 1,
        pairing_config: strict_config,
        skip_target_peer_check: false,
    });
    let joiner_b = build_node(net.clone(), 0x82, clock.clone(), 2);

    let started = inviter_a.manager.begin_pairing().await.unwrap();
    let mut forged =
        PairingInvitation::parse(&started.qr_payload, Some(&joiner_b.peer_id)).unwrap();
    forged.secret = ingot_remote::InvitationSecret::new(vec![0xff; 32]).expect("forged secret");
    let forged_qr = forged.to_qr_string();

    // Two bad-MAC attempts trigger cooldown.
    let e1 = joiner_b.manager.join_pairing(&forged_qr).await.unwrap_err();
    assert!(matches!(e1, PairingError::AuthenticationFailed));
    let e2 = joiner_b.manager.join_pairing(&forged_qr).await.unwrap_err();
    assert!(matches!(e2, PairingError::AuthenticationFailed));

    // Even a VALID invitation is immediately rate-limited BEFORE MAC verification (and does not consume it).
    let e3 = joiner_b
        .manager
        .join_pairing(&started.qr_payload)
        .await
        .expect_err("rate limit must apply before MAC verification");
    assert!(matches!(e3, PairingError::RateLimited { .. }));

    // Advance past cooldown + window.
    clock.advance_ms(11_000);
    let attempt_id = started.snapshot.attempt_id.clone();
    joiner_b
        .manager
        .join_pairing(&started.qr_payload)
        .await
        .expect("valid join succeeds after rate-limit cooldown");
    wait_for_attempt_state(&inviter_a.manager, &attempt_id, |s| {
        matches!(s.state, PairingAttemptState::Comparing { .. })
    })
    .await;

    inviter_a.manager.shutdown().await.unwrap();
    joiner_b.manager.shutdown().await.unwrap();
}

#[tokio::test]
async fn dropped_final_ack_persists_pending_with_zero_rights_and_completes_or_expires() {
    // Subcase A: Dropped final Ack from Inviter -> Joiner, then idempotent completion within 2 minutes.
    {
        let net = FakeNetwork::new();
        let clock = FakePairingClock::new();
        let inviter_a = build_node(net.clone(), 0x91, clock.clone(), 1);
        let joiner_b = build_node(net.clone(), 0x92, clock.clone(), 2);

        let a_id = inviter_a.peer_id.clone();
        let dropped_once = Arc::new(AtomicBool::new(false));
        let drop_flag = dropped_once.clone();
        net.set_inspector(Some(Arc::new(move |from, _to, payload| {
            if from == &a_id
                && payload
                    .windows(br#""type":"ack""#.len())
                    .any(|w| w == br#""type":"ack""#)
                && !drop_flag.swap(true, Ordering::SeqCst)
            {
                return FrameAction::DropAndClose;
            }
            FrameAction::Forward
        })));

        let started = inviter_a.manager.begin_pairing().await.unwrap();
        let attempt_id = started.snapshot.attempt_id.clone();
        joiner_b
            .manager
            .join_pairing(&started.qr_payload)
            .await
            .unwrap();
        wait_for_attempt_state(&inviter_a.manager, &attempt_id, |s| {
            matches!(s.state, PairingAttemptState::Comparing { .. })
        })
        .await;

        // Joiner confirms first, then Inviter confirms -> Joiner sends Ack -> Inviter sends Ack (dropped!).
        joiner_b.manager.confirm_pairing(&attempt_id).await.unwrap();
        inviter_a
            .manager
            .confirm_pairing(&attempt_id)
            .await
            .unwrap();

        wait_for_attempt_state(&inviter_a.manager, &attempt_id, |s| {
            matches!(s.state, PairingAttemptState::Paired { .. })
        })
        .await;
        let b_pending = wait_for_attempt_state(&joiner_b.manager, &attempt_id, |s| {
            matches!(s.state, PairingAttemptState::PendingAck { .. })
        })
        .await;
        assert!(matches!(
            b_pending.state,
            PairingAttemptState::PendingAck { .. }
        ));

        // Verify Joiner's TrustStore has PendingPairingRecord and ZERO rights (UnknownPeer).
        let b_trust = joiner_b
            .manager
            .coordinator()
            .trust_store()
            .load()
            .unwrap()
            .state;
        assert!(b_trust.pending_pairing.is_some());
        assert!(!b_trust.peers.contains_key(&inviter_a.peer_id));
        let b_decision = joiner_b
            .manager
            .coordinator()
            .trust_store()
            .authorize_request(
                true,
                &inviter_a.peer_id,
                &ServerId::new("srv-1").unwrap(),
                ActionCategory::List,
                &SupportedActions::all(),
            )
            .unwrap();
        assert_eq!(b_decision, Decision::Denied(DenyReason::UnknownPeer));

        // Clear drop hook and complete idempotently within the 2-minute deadline.
        net.set_inspector(None);
        clock.advance_ms(30_000);
        let completed = joiner_b
            .manager
            .complete_pending_pairing(&attempt_id)
            .await
            .expect("idempotent completion within 2m deadline succeeds");
        assert_eq!(
            completed.state,
            PairingAttemptState::Paired {
                peer_id: inviter_a.peer_id.clone()
            }
        );
        assert_zero_server_visibility(&joiner_b.manager, &inviter_a.peer_id);
        assert!(joiner_b
            .manager
            .coordinator()
            .trust_store()
            .load()
            .unwrap()
            .state
            .pending_pairing
            .is_none());

        inviter_a.manager.shutdown().await.unwrap();
        joiner_b.manager.shutdown().await.unwrap();
    }

    // Subcase B: Dropped final Ack expires past 2 minutes -> discard pending state.
    {
        let net = FakeNetwork::new();
        let clock = FakePairingClock::new();
        let inviter_a = build_node(net.clone(), 0x93, clock.clone(), 3);
        let joiner_b = build_node(net.clone(), 0x94, clock.clone(), 4);

        let a_id = inviter_a.peer_id.clone();
        let dropped_once = Arc::new(AtomicBool::new(false));
        let drop_flag = dropped_once.clone();
        net.set_inspector(Some(Arc::new(move |from, _to, payload| {
            if from == &a_id
                && payload
                    .windows(br#""type":"ack""#.len())
                    .any(|w| w == br#""type":"ack""#)
                && !drop_flag.swap(true, Ordering::SeqCst)
            {
                return FrameAction::DropAndClose;
            }
            FrameAction::Forward
        })));

        let started = inviter_a.manager.begin_pairing().await.unwrap();
        let attempt_id = started.snapshot.attempt_id.clone();
        joiner_b
            .manager
            .join_pairing(&started.qr_payload)
            .await
            .unwrap();
        wait_for_attempt_state(&inviter_a.manager, &attempt_id, |s| {
            matches!(s.state, PairingAttemptState::Comparing { .. })
        })
        .await;

        joiner_b.manager.confirm_pairing(&attempt_id).await.unwrap();
        inviter_a
            .manager
            .confirm_pairing(&attempt_id)
            .await
            .unwrap();

        wait_for_attempt_state(&joiner_b.manager, &attempt_id, |s| {
            matches!(s.state, PairingAttemptState::PendingAck { .. })
        })
        .await;

        net.set_inspector(None);
        clock.advance_ms(120_001);
        let err = joiner_b
            .manager
            .complete_pending_pairing(&attempt_id)
            .await
            .expect_err("completion past 2m deadline must expire");
        assert!(matches!(err, PairingError::Expired));
        assert!(joiner_b
            .manager
            .coordinator()
            .trust_store()
            .load()
            .unwrap()
            .state
            .pending_pairing
            .is_none());

        inviter_a.manager.shutdown().await.unwrap();
        joiner_b.manager.shutdown().await.unwrap();
    }
}

#[tokio::test]
async fn simulated_restart_during_pending_pairing_grants_zero_access_then_allows_fresh_pairing() {
    let net = FakeNetwork::new();
    let clock = FakePairingClock::new();
    let dir_a = UniqueTempDir::new("restart-a");
    let dir_b = UniqueTempDir::new("restart-b");
    let vault_a = FakeSecretStore::default();
    let vault_b = FakeSecretStore::default();
    let path_a = dir_a.path().to_path_buf();
    let path_b = dir_b.path().to_path_buf();
    let _keep_a = dir_a;
    let _keep_b = dir_b;

    let build_mgr = |path: &PathBuf, vault: FakeSecretStore, byte: u8, seed: u64| {
        RemoteManager::new(
            Arc::new(RemoteTrustCoordinator::new(
                IdentityVaultAdapter::new_remote_default(vault),
                DeterministicKeyProvider(byte),
                TrustStore::new(RemoteTrustPaths::from_data_dir(path)),
            )),
            Arc::new(FakeTransport::new(net.clone(), peer_id_for_byte(byte))),
            ConnectivityPolicy::loopback_only(),
        )
        .with_pairing_dependencies(
            Arc::new(clock.clone()),
            Arc::new(DeterministicPairingRng::new(seed)),
            PairingConfig::default(),
        )
    };

    let mgr_a = build_mgr(&path_a, vault_a.clone(), 0xa1, 10);
    let mgr_b = build_mgr(&path_b, vault_b.clone(), 0xa2, 20);

    let started = mgr_a.begin_pairing().await.unwrap();
    let attempt_id = started.snapshot.attempt_id.clone();
    mgr_b.join_pairing(&started.qr_payload).await.unwrap();
    wait_for_attempt_state(&mgr_a, &attempt_id, |s| {
        matches!(s.state, PairingAttemptState::Comparing { .. })
    })
    .await;

    // Persist PendingPairingRecord on B, then drop both managers to simulate crash/restart.
    mgr_b.confirm_pairing(&attempt_id).await.unwrap();
    assert!(mgr_b
        .coordinator()
        .trust_store()
        .load()
        .unwrap()
        .state
        .pending_pairing
        .is_some());

    mgr_a.shutdown().await.unwrap();
    mgr_b.shutdown().await.unwrap();
    drop(mgr_a);
    drop(mgr_b);

    // Reconstruct new managers pointing at the persisted directories and vaults.
    let restarted_a = build_mgr(&path_a, vault_a, 0xa1, 30);
    let restarted_b = build_mgr(&path_b, vault_b, 0xa2, 40);

    assert!(restarted_b
        .coordinator()
        .trust_store()
        .load()
        .unwrap()
        .state
        .pending_pairing
        .is_some());

    // PendingPairingRecord yields ZERO grants (UnknownPeer) and cannot enter control channel!
    let b_decision = restarted_b
        .coordinator()
        .trust_store()
        .authorize_request(
            true,
            &peer_id_for_byte(0xa1),
            &ServerId::new("srv-1").unwrap(),
            ActionCategory::List,
            &SupportedActions::all(),
        )
        .unwrap();
    assert_eq!(b_decision, Decision::Denied(DenyReason::UnknownPeer));

    let b_snap = restarted_b.enable_host().await.unwrap();
    let ctrl = restarted_a
        .connect_peer(
            PeerDialTarget::new(peer_id_for_byte(0xa2), b_snap.host_direct_addrs.clone()),
            RemoteProtocol::Control,
        )
        .await
        .unwrap();
    tokio::time::timeout(Duration::from_secs(2), ctrl.connection.closed())
        .await
        .expect("unpaired peer after pending restart is closed on control channel");

    // Discard expired pending pairing and perform fresh pairing cleanly.
    clock.advance_ms(120_001);
    assert!(restarted_b.discard_expired_pending_pairing().await.unwrap());
    assert!(restarted_b
        .coordinator()
        .trust_store()
        .load()
        .unwrap()
        .state
        .pending_pairing
        .is_none());

    let fresh = restarted_a.begin_pairing().await.unwrap();
    let fresh_id = fresh.snapshot.attempt_id.clone();
    restarted_b.join_pairing(&fresh.qr_payload).await.unwrap();
    wait_for_attempt_state(&restarted_a, &fresh_id, |s| {
        matches!(s.state, PairingAttemptState::Comparing { .. })
    })
    .await;
    restarted_a.confirm_pairing(&fresh_id).await.unwrap();
    restarted_b.confirm_pairing(&fresh_id).await.unwrap();
    wait_for_attempt_state(&restarted_a, &fresh_id, |s| {
        matches!(s.state, PairingAttemptState::Paired { .. })
    })
    .await;
    wait_for_attempt_state(&restarted_b, &fresh_id, |s| {
        matches!(s.state, PairingAttemptState::Paired { .. })
    })
    .await;

    // Now paired with GrantLevel::None (authorize returns Unavailable, NOT Allowed).
    let post_decision = restarted_b
        .coordinator()
        .trust_store()
        .authorize_request(
            true,
            &peer_id_for_byte(0xa1),
            &ServerId::new("srv-1").unwrap(),
            ActionCategory::List,
            &SupportedActions::all(),
        )
        .unwrap();
    assert_eq!(post_decision, Decision::Denied(DenyReason::Unavailable));

    restarted_a.shutdown().await.unwrap();
    restarted_b.shutdown().await.unwrap();
}

#[tokio::test]
async fn replay_confirm_and_ack_from_another_session_fail_verification() {
    let net = FakeNetwork::new();
    let clock = FakePairingClock::new();
    let inviter_a = build_node(net.clone(), 0xb1, clock.clone(), 1);
    let joiner_b = build_node(net.clone(), 0xb2, clock.clone(), 2);

    // Capture Confirm frame from session 1.
    let captured_confirm: Arc<Mutex<Option<Vec<u8>>>> = Arc::new(Mutex::new(None));
    let cap = captured_confirm.clone();
    let b_id = joiner_b.peer_id.clone();
    net.set_inspector(Some(Arc::new(move |from, _to, payload| {
        if from == &b_id
            && payload
                .windows(br#""type":"confirm""#.len())
                .any(|w| w == br#""type":"confirm""#)
        {
            let mut slot = cap.lock().unwrap();
            if slot.is_none() {
                *slot = Some(payload.to_vec());
            }
        }
        FrameAction::Forward
    })));

    let s1 = inviter_a.manager.begin_pairing().await.unwrap();
    let id1 = s1.snapshot.attempt_id.clone();
    joiner_b.manager.join_pairing(&s1.qr_payload).await.unwrap();
    wait_for_attempt_state(&inviter_a.manager, &id1, |s| {
        matches!(s.state, PairingAttemptState::Comparing { .. })
    })
    .await;
    inviter_a.manager.confirm_pairing(&id1).await.unwrap();
    joiner_b.manager.confirm_pairing(&id1).await.unwrap();
    wait_for_attempt_state(&inviter_a.manager, &id1, |s| {
        matches!(s.state, PairingAttemptState::Paired { .. })
    })
    .await;
    wait_for_attempt_state(&joiner_b.manager, &id1, |s| {
        matches!(s.state, PairingAttemptState::Paired { .. })
    })
    .await;

    let raw_confirm_from_s1 = captured_confirm
        .lock()
        .unwrap()
        .clone()
        .expect("captured Confirm");
    let parsed_confirm = PairingWireMessage::decode(&raw_confirm_from_s1).unwrap();

    // Start session 2 and inject the captured Confirm directly into session 2's state machine.
    net.set_inspector(None);
    let s2 = inviter_a.manager.begin_pairing().await.unwrap();
    let id2 = s2.snapshot.attempt_id.clone();
    joiner_b.manager.join_pairing(&s2.qr_payload).await.unwrap();
    wait_for_attempt_state(&inviter_a.manager, &id2, |s| {
        matches!(s.state, PairingAttemptState::Comparing { .. })
    })
    .await;

    // Directly test injecting session 1's Confirm into session 2 via a new connection is rejected.
    // Since session 2 uses a different invitation_id, nonces, and TLS binding, session 1's confirm
    // cannot verify against session 2.
    let s2_parsed = PairingInvitation::parse(&s2.qr_payload, Some(&joiner_b.peer_id)).unwrap();
    let s2_handle = joiner_b
        .manager
        .connect_peer(
            PeerDialTarget::new(inviter_a.peer_id.clone(), s2_parsed.direct_addrs),
            RemoteProtocol::Pairing,
        )
        .await
        .unwrap();
    let mut bi = s2_handle.connection.open_bi().await.unwrap();
    write_bounded_frame(
        &mut bi.send,
        &parsed_confirm.encode().unwrap(),
        MAX_FRAME_BYTES,
    )
    .await
    .unwrap();
    let reply = PairingWireMessage::decode(
        &read_bounded_frame_opt(&mut bi.recv, MAX_FRAME_BYTES)
            .await
            .unwrap()
            .expect("error frame"),
    )
    .unwrap();
    assert_eq!(
        reply,
        PairingWireMessage::Error {
            version: PAIRING_PROTOCOL_VERSION,
            code: WirePairingErrorCode::InvalidState,
        }
    );

    inviter_a.manager.shutdown().await.unwrap();
    joiner_b.manager.shutdown().await.unwrap();
}

#[tokio::test]
async fn startup_cleanup_clears_unowned_or_expired_pending_pairing_while_keeping_live_attempts() {
    let net = FakeNetwork::new();
    let clock = FakePairingClock::new();
    let dir_a = UniqueTempDir::new("startup-cleanup-a");
    let dir_b = UniqueTempDir::new("startup-cleanup-b");
    let vault_a = FakeSecretStore::default();
    let vault_b = FakeSecretStore::default();

    let build_mgr = |path: &PathBuf, vault: FakeSecretStore, byte: u8, seed: u64| {
        RemoteManager::new(
            Arc::new(RemoteTrustCoordinator::new(
                IdentityVaultAdapter::new_remote_default(vault),
                DeterministicKeyProvider(byte),
                TrustStore::new(RemoteTrustPaths::from_data_dir(path)),
            )),
            Arc::new(FakeTransport::new(net.clone(), peer_id_for_byte(byte))),
            ConnectivityPolicy::loopback_only(),
        )
        .with_pairing_dependencies(
            Arc::new(clock.clone()),
            Arc::new(DeterministicPairingRng::new(seed)),
            PairingConfig::default(),
        )
    };

    let path_a = dir_a.path().to_path_buf();
    let path_b = dir_b.path().to_path_buf();
    let mgr_a = build_mgr(&path_a, vault_a.clone(), 0xc1, 1);
    let mgr_b = build_mgr(&path_b, vault_b.clone(), 0xc2, 2);

    let started = mgr_a.begin_pairing().await.unwrap();
    let attempt_id = started.snapshot.attempt_id.clone();
    mgr_b.join_pairing(&started.qr_payload).await.unwrap();
    wait_for_attempt_state(&mgr_a, &attempt_id, |s| {
        matches!(s.state, PairingAttemptState::Comparing { .. })
    })
    .await;

    mgr_b.confirm_pairing(&attempt_id).await.unwrap();
    // Live non-expired in-memory attempt on B must NOT be cleared by startup cleanup.
    assert!(!mgr_b
        .cleanup_stale_pending_pairing_on_startup()
        .await
        .unwrap());
    assert!(mgr_b
        .coordinator()
        .trust_store()
        .load()
        .unwrap()
        .state
        .pending_pairing
        .is_some());

    mgr_a.shutdown().await.unwrap();
    mgr_b.shutdown().await.unwrap();
    drop(mgr_a);
    drop(mgr_b);

    // Restart B BEFORE the 2-minute TTL expires: session keys are gone, so startup cleanup clears it.
    let restarted_b = build_mgr(&path_b, vault_b, 0xc2, 3);
    assert!(restarted_b
        .cleanup_stale_pending_pairing_on_startup()
        .await
        .unwrap());
    assert!(restarted_b
        .coordinator()
        .trust_store()
        .load()
        .unwrap()
        .state
        .pending_pairing
        .is_none());
    // Subsequent call is a clean no-op.
    assert!(!restarted_b
        .cleanup_stale_pending_pairing_on_startup()
        .await
        .unwrap());

    restarted_b.shutdown().await.unwrap();
}

#[tokio::test]
async fn inviter_keeps_pairing_admission_open_during_completed_resume_and_joiner_resolves_fallback_addrs(
) {
    let net = FakeNetwork::new();
    let clock = FakePairingClock::new();
    let inviter_a = build_node(net.clone(), 0xd1, clock.clone(), 1);
    let joiner_b = build_node(net.clone(), 0xd2, clock.clone(), 2);

    let a_id = inviter_a.peer_id.clone();
    let dropped_once = Arc::new(AtomicBool::new(false));
    let drop_flag = dropped_once.clone();
    net.set_inspector(Some(Arc::new(move |from, _to, payload| {
        if from == &a_id
            && payload
                .windows(br#""type":"ack""#.len())
                .any(|w| w == br#""type":"ack""#)
            && !drop_flag.swap(true, Ordering::SeqCst)
        {
            return FrameAction::DropAndClose;
        }
        FrameAction::Forward
    })));

    let started = inviter_a.manager.begin_pairing().await.unwrap();
    let attempt_id = started.snapshot.attempt_id.clone();
    let inviter_addrs = started.invitation.direct_addrs.clone();

    // Strip direct_addrs from QR payload and supply via in-memory dial hints instead so
    // `join_pairing` passes empty `inviter_addrs` into `JoinerAttempt`, forcing
    // `complete_pending_pairing` to fall back to `discover_and_resolve_peer_addrs`.
    let mut parsed_no_addrs =
        PairingInvitation::parse(&started.qr_payload, Some(&joiner_b.peer_id)).unwrap();
    parsed_no_addrs.direct_addrs.clear();
    let qr_no_addrs = parsed_no_addrs.to_qr_string();

    joiner_b
        .manager
        .set_peer_dial_hints(inviter_a.peer_id.clone(), inviter_addrs.clone())
        .unwrap();
    joiner_b.manager.join_pairing(&qr_no_addrs).await.unwrap();
    wait_for_attempt_state(&inviter_a.manager, &attempt_id, |s| {
        matches!(s.state, PairingAttemptState::Comparing { .. })
    })
    .await;

    joiner_b.manager.confirm_pairing(&attempt_id).await.unwrap();
    inviter_a
        .manager
        .confirm_pairing(&attempt_id)
        .await
        .unwrap();

    wait_for_attempt_state(&inviter_a.manager, &attempt_id, |s| {
        matches!(s.state, PairingAttemptState::Paired { .. })
    })
    .await;
    wait_for_attempt_state(&joiner_b.manager, &attempt_id, |s| {
        matches!(s.state, PairingAttemptState::PendingAck { .. })
    })
    .await;

    // Inviter has a non-expired `completed_resume` entry: pairing admission MUST stay open
    // even if `set_pairing_admission(false)` is requested.
    assert!(inviter_a.manager.pairing().has_active_attempts().unwrap());
    let snap_keep_open = inviter_a
        .manager
        .set_pairing_admission(false)
        .await
        .unwrap();
    assert!(
        snap_keep_open.pairing_active,
        "inviter must keep pairing admission open during non-expired completed_resume window"
    );

    // Joiner completes via `complete_pending_pairing` (using inviter's address).
    net.set_inspector(None);
    joiner_b
        .manager
        .set_peer_dial_hints(inviter_a.peer_id.clone(), inviter_addrs.clone())
        .unwrap();
    let completed = joiner_b
        .manager
        .complete_pending_pairing(&attempt_id)
        .await
        .expect("complete_pending_pairing succeeds while inviter admission remained open");
    assert_eq!(
        completed.state,
        PairingAttemptState::Paired {
            peer_id: inviter_a.peer_id.clone()
        }
    );

    // Once the 2-minute TTL expires, `has_active_attempts()` becomes false and
    // `set_pairing_admission(false)` closes pairing admission cleanly.
    clock.advance_ms(120_001);
    assert!(!inviter_a.manager.pairing().has_active_attempts().unwrap());
    let snap_closed = inviter_a
        .manager
        .set_pairing_admission(false)
        .await
        .unwrap();
    assert!(!snap_closed.pairing_active);

    inviter_a.manager.shutdown().await.unwrap();
    joiner_b.manager.shutdown().await.unwrap();
}

#[test]
fn open_invitation_filters_invalid_addrs_and_caps_at_max() {
    let net = FakeNetwork::new();
    let clock = FakePairingClock::new();
    let node = build_node(net, 0x55, clock, 42);

    let mut addrs: Vec<SocketAddr> = vec![
        "0.0.0.0:5000".parse().unwrap(),
        "224.0.0.1:5000".parse().unwrap(),
        "192.168.1.10:0".parse().unwrap(),
    ];
    for octet in 1..=12u8 {
        addrs.push(format!("192.168.1.{octet}:5000").parse().unwrap());
    }

    let started = node
        .manager
        .pairing()
        .open_invitation(node.peer_id.clone(), addrs)
        .expect("open_invitation should cap and sanitize direct addresses");
    let parsed = PairingInvitation::parse(&started.qr_payload, None)
        .expect("generated invitation must remain parseable");
    assert_eq!(parsed.direct_addrs.len(), MAX_INVITATION_ADDRS);
    assert_eq!(
        parsed.direct_addrs[0],
        "192.168.1.1:5000".parse::<SocketAddr>().unwrap()
    );
}
