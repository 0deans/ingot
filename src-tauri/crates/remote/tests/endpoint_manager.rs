use std::collections::{HashMap, HashSet};
use std::net::{Ipv4Addr, SocketAddr};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicU64, AtomicUsize, Ordering};
use std::sync::{Arc, Mutex, Weak};
use std::time::Duration;

use ingot_remote::identity::{
    DeviceSeed, IdentityKeyError, IdentityKeyProvider, IdentitySecretStore, IdentityVaultAdapter,
    IdentityVaultError,
};
use ingot_remote::transport::{
    BoxFuture, IncomingConnection, PeerDialTarget, PendingIncoming, RemoteBiStream,
    RemoteClientEndpoint, RemoteConnection, RemoteHostEndpoint, RemoteSendStream, RemoteTransport,
    TransportError,
};
use ingot_remote::{
    read_bounded_frame, write_bounded_frame, CancelToken, ConnectivityMode, ConnectivityPolicy,
    ControlChannelHandler, CustomRelayUrl, HostState, HostUnavailableReason, LocalTrustStorage,
    PairingChannelHandler, PeerId, ReconnectBackoffConfig, RelayPolicy, RemoteError, RemoteManager,
    RemoteProtocol, RemoteTrustCoordinator, RemoteTrustPaths, SessionContext, TrustStore,
    CLOSE_HOST_DISABLED, CLOSE_INVALID_FRAMING, CLOSE_PAIRING_INACTIVE, CLOSE_SESSION_RETIRED,
    CLOSE_UNKNOWN_PEER, CLOSE_UNSUPPORTED_ALPN, CONTROL_ALPN, MAX_FRAME_BYTES, PAIRING_ALPN,
};
use tokio::sync::{mpsc, Notify};

static TEST_DIR_SEQ: AtomicU64 = AtomicU64::new(0);

struct UniqueTempDir {
    path: PathBuf,
}

impl UniqueTempDir {
    fn new(label: &str) -> Self {
        let seq = TEST_DIR_SEQ.fetch_add(1, Ordering::Relaxed);
        let path = std::env::temp_dir().join(format!(
            "ingot-remote-b3-{label}-{}-{seq}",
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
    reads: Arc<AtomicUsize>,
    writes: Arc<AtomicUsize>,
}

impl FakeSecretStore {
    fn touch_count(&self) -> usize {
        self.reads.load(Ordering::SeqCst) + self.writes.load(Ordering::SeqCst)
    }
}

impl IdentitySecretStore for FakeSecretStore {
    fn read(&self, service: &str, entry: &str) -> Result<Option<String>, IdentityVaultError> {
        self.reads.fetch_add(1, Ordering::SeqCst);
        let guard = self.entries.lock().expect("lock store");
        Ok(guard.get(&(service.to_owned(), entry.to_owned())).cloned())
    }

    fn write(&self, service: &str, entry: &str, secret: &str) -> Result<(), IdentityVaultError> {
        self.writes.fetch_add(1, Ordering::SeqCst);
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
    remote_peer_id: PeerId,
    alpn: Vec<u8>,
    channel_binding_seed: [u8; 32],
    closed: AtomicBool,
    close_code: Mutex<Option<u32>>,
    closed_notify: Notify,
    inbound_bi_rx: tokio::sync::Mutex<mpsc::UnboundedReceiver<RemoteBiStream>>,
    outbound_bi_tx: mpsc::UnboundedSender<RemoteBiStream>,
    peer: Mutex<Option<Weak<FakeConnection>>>,
}

static FAKE_PAIR_SEQ: AtomicU64 = AtomicU64::new(1);

impl FakeConnection {
    fn pair(
        remote_for_host: PeerId,
        remote_for_client: PeerId,
        alpn: Vec<u8>,
    ) -> (Arc<Self>, Arc<Self>) {
        let (host_in_tx, host_in_rx) = mpsc::unbounded_channel();
        let (client_in_tx, client_in_rx) = mpsc::unbounded_channel();
        let seq = FAKE_PAIR_SEQ.fetch_add(1, Ordering::Relaxed);
        let mut channel_binding_seed = [0u8; 32];
        channel_binding_seed[..8].copy_from_slice(&seq.to_be_bytes());
        channel_binding_seed[8..16].copy_from_slice(&seq.to_le_bytes());

        let host_conn = Arc::new(Self {
            remote_peer_id: remote_for_host,
            alpn: alpn.clone(),
            channel_binding_seed,
            closed: AtomicBool::new(false),
            close_code: Mutex::new(None),
            closed_notify: Notify::new(),
            inbound_bi_rx: tokio::sync::Mutex::new(host_in_rx),
            outbound_bi_tx: client_in_tx,
            peer: Mutex::new(None),
        });
        let client_conn = Arc::new(Self {
            remote_peer_id: remote_for_client,
            alpn,
            channel_binding_seed,
            closed: AtomicBool::new(false),
            close_code: Mutex::new(None),
            closed_notify: Notify::new(),
            inbound_bi_rx: tokio::sync::Mutex::new(client_in_rx),
            outbound_bi_tx: host_in_tx,
            peer: Mutex::new(Some(Arc::downgrade(&host_conn))),
        });
        *host_conn.peer.lock().expect("lock peer") = Some(Arc::downgrade(&client_conn));
        (host_conn, client_conn)
    }

    fn close_local_only(&self, code: u32) {
        self.closed.store(true, Ordering::SeqCst);
        *self.close_code.lock().expect("lock close code") = Some(code);
        self.closed_notify.notify_waiters();
    }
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

    fn close(&self, code: u32, _reason: &[u8]) {
        self.close_local_only(code);
        if let Some(peer_weak) = self.peer.lock().expect("lock peer").as_ref() {
            if let Some(peer) = peer_weak.upgrade() {
                peer.close_local_only(code);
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

struct FakeBindBarrier {
    entered: Notify,
    release: Notify,
    cancelled_by_drop: AtomicBool,
}

impl FakeBindBarrier {
    fn new() -> Arc<Self> {
        Arc::new(Self {
            entered: Notify::new(),
            release: Notify::new(),
            cancelled_by_drop: AtomicBool::new(false),
        })
    }
}

type PendingIncomingTx = mpsc::UnboundedSender<Box<dyn PendingIncoming>>;
type HostRegistry = Arc<Mutex<HashMap<SocketAddr, PendingIncomingTx>>>;

#[derive(Clone, Default)]
struct FakeNetwork {
    hosts: HostRegistry,
    client_addrs: Arc<Mutex<HashSet<SocketAddr>>>,
    next_port: Arc<AtomicUsize>,
}

impl FakeNetwork {
    fn new() -> Self {
        Self {
            hosts: Arc::new(Mutex::new(HashMap::new())),
            client_addrs: Arc::new(Mutex::new(HashSet::new())),
            next_port: Arc::new(AtomicUsize::new(40_000)),
        }
    }

    fn alloc_addr(&self) -> SocketAddr {
        let port = self.next_port.fetch_add(1, Ordering::SeqCst) as u16;
        SocketAddr::from((Ipv4Addr::LOCALHOST, port))
    }
}

#[derive(Clone)]
struct FakeTransport {
    network: FakeNetwork,
    local_peer_id: PeerId,
    bind_host_count: Arc<AtomicUsize>,
    bind_client_count: Arc<AtomicUsize>,
    close_host_count: Arc<AtomicUsize>,
    close_client_count: Arc<AtomicUsize>,
    bind_barrier: Arc<Mutex<Option<Arc<FakeBindBarrier>>>>,
    close_barrier: Arc<Mutex<Option<Arc<FakeBindBarrier>>>>,
    client_rejected_inbound: Arc<AtomicUsize>,
    bound_host_policies: Arc<Mutex<Vec<RelayPolicy>>>,
    listener_alpns: Arc<Mutex<Vec<Vec<u8>>>>,
    bound_client_policies: Arc<Mutex<Vec<RelayPolicy>>>,
    fail_next_connects: Arc<AtomicUsize>,
}

impl FakeTransport {
    fn new(network: FakeNetwork, local_peer_id: PeerId) -> Self {
        Self {
            network,
            local_peer_id,
            bind_host_count: Arc::new(AtomicUsize::new(0)),
            bind_client_count: Arc::new(AtomicUsize::new(0)),
            close_host_count: Arc::new(AtomicUsize::new(0)),
            close_client_count: Arc::new(AtomicUsize::new(0)),
            bind_barrier: Arc::new(Mutex::new(None)),
            close_barrier: Arc::new(Mutex::new(None)),
            client_rejected_inbound: Arc::new(AtomicUsize::new(0)),
            bound_host_policies: Arc::new(Mutex::new(Vec::new())),
            listener_alpns: Arc::default(),
            bound_client_policies: Arc::new(Mutex::new(Vec::new())),
            fail_next_connects: Arc::new(AtomicUsize::new(0)),
        }
    }

    fn set_bind_barrier(&self, barrier: Option<Arc<FakeBindBarrier>>) {
        *self.bind_barrier.lock().expect("lock barrier") = barrier;
    }
}

struct FakeHostEndpoint {
    close_barrier: Arc<Mutex<Option<Arc<FakeBindBarrier>>>>,
    local_peer_id: PeerId,
    addr: SocketAddr,
    alpns: Arc<Mutex<Vec<Vec<u8>>>>,
    rx: tokio::sync::Mutex<mpsc::UnboundedReceiver<Box<dyn PendingIncoming>>>,
    network: FakeNetwork,
    close_count: Arc<AtomicUsize>,
}

impl RemoteHostEndpoint for FakeHostEndpoint {
    fn local_peer_id(&self) -> &PeerId {
        &self.local_peer_id
    }

    fn direct_addrs(&self) -> Vec<SocketAddr> {
        vec![self.addr]
    }

    fn set_alpns(&self, alpns: Vec<Vec<u8>>) {
        *self.alpns.lock().expect("lock alpns") = alpns;
    }

    fn accept(&self) -> BoxFuture<'_, Option<Box<dyn PendingIncoming>>> {
        Box::pin(async move {
            let mut rx = self.rx.lock().await;
            rx.recv().await
        })
    }

    fn close(&self, _timeout: Duration) -> BoxFuture<'_, ()> {
        Box::pin(async move {
            let barrier = self.close_barrier.lock().unwrap().take();
            if let Some(barrier) = barrier {
                barrier.entered.notify_one();
                barrier.release.notified().await;
            }
            self.close_count.fetch_add(1, Ordering::SeqCst);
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
    addr: SocketAddr,
    network: FakeNetwork,
    close_count: Arc<AtomicUsize>,
    client_rejected_inbound: Arc<AtomicUsize>,
    fail_next_connects: Arc<AtomicUsize>,
}

impl RemoteClientEndpoint for FakeClientEndpoint {
    fn local_peer_id(&self) -> &PeerId {
        &self.local_peer_id
    }

    fn direct_addrs(&self) -> Vec<SocketAddr> {
        vec![self.addr]
    }

    fn connect(
        &self,
        target: PeerDialTarget,
        alpn: Vec<u8>,
        _timeout: Duration,
    ) -> BoxFuture<'_, Result<Arc<dyn RemoteConnection>, TransportError>> {
        Box::pin(async move {
            let remaining = self.fail_next_connects.load(Ordering::SeqCst);
            if remaining > 0 {
                self.fail_next_connects.fetch_sub(1, Ordering::SeqCst);
                return Err(TransportError::ConnectFailed(
                    "injected relay or TLS failure".to_string(),
                ));
            }
            let Some(&addr) = target.direct_addrs.first() else {
                return Err(TransportError::ConnectFailed(
                    "no target address".to_string(),
                ));
            };
            if self
                .network
                .client_addrs
                .lock()
                .expect("lock client addrs")
                .contains(&addr)
            {
                self.client_rejected_inbound.fetch_add(1, Ordering::SeqCst);
                return Err(TransportError::ConnectFailed(
                    "client-only endpoint rejected incoming connection".to_string(),
                ));
            }
            let sender = self
                .network
                .hosts
                .lock()
                .expect("lock hosts")
                .get(&addr)
                .cloned()
                .ok_or_else(|| {
                    TransportError::ConnectFailed("host listener not active".to_string())
                })?;

            let (host_conn, client_conn) =
                FakeConnection::pair(self.local_peer_id.clone(), target.peer_id, alpn.clone());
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
        Box::pin(async move {
            self.close_count.fetch_add(1, Ordering::SeqCst);
            self.network
                .client_addrs
                .lock()
                .expect("lock client addrs")
                .remove(&self.addr);
        })
    }
}

impl RemoteTransport for FakeTransport {
    type Host = FakeHostEndpoint;
    type Client = FakeClientEndpoint;

    fn bind_host(
        &self,
        _seed: &DeviceSeed,
        _mode: ConnectivityMode,
        alpns: Vec<Vec<u8>>,
    ) -> BoxFuture<'_, Result<Self::Host, TransportError>> {
        let this = self.clone();
        Box::pin(async move {
            this.bind_host_count.fetch_add(1, Ordering::SeqCst);
            let barrier = this.bind_barrier.lock().expect("lock barrier").clone();
            if let Some(barrier) = barrier {
                struct DropCancelGuard(Arc<FakeBindBarrier>, bool);
                impl Drop for DropCancelGuard {
                    fn drop(&mut self) {
                        if !self.1 {
                            self.0.cancelled_by_drop.store(true, Ordering::SeqCst);
                        }
                    }
                }
                let mut guard = DropCancelGuard(barrier.clone(), false);
                barrier.entered.notify_waiters();
                barrier.release.notified().await;
                guard.1 = true;
            }

            let addr = this.network.alloc_addr();
            let (tx, rx) = mpsc::unbounded_channel();
            this.network
                .hosts
                .lock()
                .expect("lock hosts")
                .insert(addr, tx);

            *this.listener_alpns.lock().unwrap() = alpns;
            Ok(FakeHostEndpoint {
                close_barrier: this.close_barrier.clone(),
                local_peer_id: this.local_peer_id.clone(),
                addr,
                alpns: this.listener_alpns.clone(),
                rx: tokio::sync::Mutex::new(rx),
                network: this.network.clone(),
                close_count: this.close_host_count.clone(),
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
            this.bind_client_count.fetch_add(1, Ordering::SeqCst);
            let addr = this.network.alloc_addr();
            this.network
                .client_addrs
                .lock()
                .expect("lock client addrs")
                .insert(addr);
            Ok(FakeClientEndpoint {
                local_peer_id: this.local_peer_id.clone(),
                addr,
                network: this.network.clone(),
                close_count: this.close_client_count.clone(),
                client_rejected_inbound: this.client_rejected_inbound.clone(),
                fail_next_connects: this.fail_next_connects.clone(),
            })
        })
    }

    fn bind_host_with_relay(
        &self,
        seed: &DeviceSeed,
        mode: ConnectivityMode,
        relay_policy: &RelayPolicy,
        alpns: Vec<Vec<u8>>,
    ) -> BoxFuture<'_, Result<Self::Host, TransportError>> {
        self.bound_host_policies
            .lock()
            .expect("lock host policies")
            .push(relay_policy.clone());
        self.bind_host(seed, mode, alpns)
    }

    fn bind_client_with_relay(
        &self,
        seed: &DeviceSeed,
        mode: ConnectivityMode,
        relay_policy: &RelayPolicy,
    ) -> BoxFuture<'_, Result<Self::Client, TransportError>> {
        self.bound_client_policies
            .lock()
            .expect("lock client policies")
            .push(relay_policy.clone());
        self.bind_client(seed, mode)
    }
}

#[derive(Default)]
struct RecordingControlHandler {
    invocations: AtomicUsize,
    entered_peers: Mutex<Vec<PeerId>>,
    entered_notify: Notify,
}

impl RecordingControlHandler {
    async fn wait_entered(&self) {
        loop {
            let notified = self.entered_notify.notified();
            if self.invocations.load(Ordering::SeqCst) > 0 {
                return;
            }
            notified.await;
        }
    }
}

impl ControlChannelHandler for RecordingControlHandler {
    fn handle_connection(
        &self,
        ctx: SessionContext,
        connection: Arc<dyn RemoteConnection>,
    ) -> BoxFuture<'static, ()> {
        self.invocations.fetch_add(1, Ordering::SeqCst);
        self.entered_peers
            .lock()
            .expect("lock peers")
            .push(ctx.peer_id.clone());
        self.entered_notify.notify_waiters();

        Box::pin(async move {
            tokio::select! {
                biased;
                _ = ctx.cancel.cancelled() => {
                    connection.close(CLOSE_SESSION_RETIRED, b"retired");
                }
                _ = connection.closed() => {}
            }
        })
    }
}

#[derive(Default)]
struct RecordingPairingHandler {
    invocations: AtomicUsize,
    entered_notify: Notify,
}

impl RecordingPairingHandler {
    async fn wait_entered(&self) {
        loop {
            let notified = self.entered_notify.notified();
            if self.invocations.load(Ordering::SeqCst) > 0 {
                return;
            }
            notified.await;
        }
    }
}

impl PairingChannelHandler for RecordingPairingHandler {
    fn handle_connection(
        &self,
        ctx: SessionContext,
        connection: Arc<dyn RemoteConnection>,
    ) -> BoxFuture<'static, ()> {
        self.invocations.fetch_add(1, Ordering::SeqCst);
        self.entered_notify.notify_waiters();
        Box::pin(async move {
            tokio::select! {
                biased;
                _ = ctx.cancel.cancelled() => {
                    connection.close(CLOSE_PAIRING_INACTIVE, b"pairing-closed");
                }
                _ = connection.closed() => {}
            }
        })
    }
}

struct TestNode {
    _dir: UniqueTempDir,
    vault_store: FakeSecretStore,
    transport: Arc<FakeTransport>,
    manager:
        RemoteManager<FakeSecretStore, DeterministicKeyProvider, LocalTrustStorage, FakeTransport>,
    peer_id: PeerId,
}

fn build_node(network: FakeNetwork, id_byte: u8, policy: ConnectivityPolicy) -> TestNode {
    let dir = UniqueTempDir::new(&format!("node-{id_byte}"));
    let trust_paths = RemoteTrustPaths::from_data_dir(dir.path());
    let trust_store = TrustStore::new(trust_paths);
    let vault_store = FakeSecretStore::default();
    let vault = IdentityVaultAdapter::new_remote_default(vault_store.clone());
    let coordinator = Arc::new(RemoteTrustCoordinator::new(
        vault,
        DeterministicKeyProvider(id_byte),
        trust_store,
    ));
    let peer_id = peer_id_for_byte(id_byte);
    let transport = Arc::new(FakeTransport::new(network, peer_id.clone()));
    let manager = RemoteManager::new(coordinator, transport.clone(), policy);
    TestNode {
        _dir: dir,
        vault_store,
        transport,
        manager,
        peer_id,
    }
}

#[tokio::test]
async fn disabled_host_does_not_touch_vault_or_bind_listener_and_gates_internet() {
    let net = FakeNetwork::new();
    let node = build_node(net, 0x11, ConnectivityPolicy::loopback_only());

    let snap = node.manager.snapshot().expect("snapshot");
    assert_eq!(snap.host_state, HostState::Disabled);
    assert_eq!(snap.requested_mode, ConnectivityMode::LanOnly);
    assert_eq!(snap.effective_mode, None);
    assert!(!snap.has_host_listener);
    assert!(!snap.has_client_endpoint);
    assert_eq!(node.vault_store.touch_count(), 0);
    assert_eq!(node.transport.bind_host_count.load(Ordering::SeqCst), 0);
    assert_eq!(node.transport.bind_client_count.load(Ordering::SeqCst), 0);

    let err = node
        .manager
        .enable_host_with_mode(ConnectivityMode::Internet)
        .await
        .expect_err("Internet mode must be gated by default in B3");
    assert!(matches!(
        err,
        RemoteError::HostUnavailable(HostUnavailableReason::ConnectivityModeGated {
            mode: ConnectivityMode::Internet
        })
    ));
    assert_eq!(node.transport.bind_host_count.load(Ordering::SeqCst), 0);
}

#[tokio::test]
async fn unknown_peers_and_unsupported_alpns_are_rejected_before_control_dispatch() {
    let net = FakeNetwork::new();
    let mut host = build_node(net.clone(), 0x21, ConnectivityPolicy::loopback_only());
    let control_recorder = Arc::new(RecordingControlHandler::default());
    host.manager = host.manager.with_control_handler(control_recorder.clone());

    let unknown_peer = build_node(net.clone(), 0x22, ConnectivityPolicy::loopback_only());

    let host_snap = host.manager.enable_host().await.expect("enable host");
    assert_eq!(host_snap.host_state, HostState::Listening);

    let dial_target =
        PeerDialTarget::new(host.peer_id.clone(), host_snap.host_direct_addrs.clone());
    let handle = unknown_peer
        .manager
        .connect_peer(dial_target.clone(), RemoteProtocol::Control)
        .await
        .expect("transport connect");

    // Host rejects unknown peer before ControlChannelHandler is ever invoked.
    tokio::time::timeout(Duration::from_secs(2), async {
        while host
            .transport
            .network
            .hosts
            .lock()
            .expect("lock")
            .is_empty()
        {
            tokio::task::yield_now().await;
        }
    })
    .await
    .expect("host active");
    tokio::time::sleep(Duration::from_millis(40)).await;
    assert_eq!(control_recorder.invocations.load(Ordering::SeqCst), 0);
    assert_eq!(host.manager.snapshot().unwrap().active_inbound_sessions, 0);

    // Unsupported ALPN also never enters control or pairing.
    let (_ep, _) = (handle.session_id, ());
    let bogus_conn = {
        let seed = unknown_peer
            .manager
            .coordinator()
            .ensure_local_identity()
            .unwrap()
            .seed;
        let client_ep = unknown_peer
            .transport
            .bind_client(&seed, ConnectivityMode::LanOnly)
            .await
            .unwrap();
        client_ep
            .connect(
                dial_target,
                b"ingot/bogus/99".to_vec(),
                Duration::from_secs(2),
            )
            .await
            .unwrap()
    };
    tokio::time::sleep(Duration::from_millis(40)).await;
    assert_eq!(control_recorder.invocations.load(Ordering::SeqCst), 0);
    drop(bogus_conn);

    // Explicitly pairing peer allows control entry.
    host.manager
        .coordinator()
        .trust_store()
        .register_peer(unknown_peer.peer_id.clone(), Some("Peer B".into()), Some(1))
        .expect("register peer");
    let paired_handle = unknown_peer
        .manager
        .connect_peer(
            PeerDialTarget::new(host.peer_id.clone(), host_snap.host_direct_addrs),
            RemoteProtocol::Control,
        )
        .await
        .expect("paired connect");

    tokio::time::timeout(Duration::from_secs(2), control_recorder.wait_entered())
        .await
        .expect("paired peer enters control channel");
    assert_eq!(control_recorder.invocations.load(Ordering::SeqCst), 1);
    assert_eq!(host.manager.snapshot().unwrap().active_inbound_sessions, 1);

    unknown_peer
        .manager
        .disconnect_outbound_session(paired_handle.session_id)
        .expect("disconnect outbound");
    host.manager.shutdown().await.unwrap();
    unknown_peer.manager.shutdown().await.unwrap();
}

#[tokio::test]
async fn client_only_outbound_endpoint_does_not_enable_hosting_and_rejects_control() {
    let net = FakeNetwork::new();
    let host_a = build_node(net.clone(), 0x31, ConnectivityPolicy::loopback_only());
    let client_b = build_node(net.clone(), 0x32, ConnectivityPolicy::loopback_only());

    let host_snap = host_a.manager.enable_host().await.unwrap();
    host_a
        .manager
        .coordinator()
        .trust_store()
        .register_peer(client_b.peer_id.clone(), None, None)
        .unwrap();

    // Client B dials Host A without enabling inbound hosting on B.
    let _session = client_b
        .manager
        .connect_peer(
            PeerDialTarget::new(host_a.peer_id.clone(), host_snap.host_direct_addrs),
            RemoteProtocol::Control,
        )
        .await
        .expect("client B dials host A");

    let b_snap = client_b.manager.snapshot().unwrap();
    assert_eq!(b_snap.host_state, HostState::Disabled);
    assert!(!b_snap.has_host_listener);
    assert!(b_snap.has_client_endpoint);
    assert_eq!(client_b.transport.bind_host_count.load(Ordering::SeqCst), 0);

    // Host A cannot dial Client B's client-only address on ingot/remote/1.
    let err = host_a
        .manager
        .connect_peer(
            PeerDialTarget::new(client_b.peer_id.clone(), b_snap.client_direct_addrs),
            RemoteProtocol::Control,
        )
        .await
        .err()
        .expect("client-only endpoint must reject incoming control");
    assert!(matches!(err, RemoteError::Transport(_)));
    assert_eq!(
        host_a
            .transport
            .client_rejected_inbound
            .load(Ordering::SeqCst),
        1
    );

    host_a.manager.shutdown().await.unwrap();
    client_b.manager.shutdown().await.unwrap();
}

#[tokio::test]
async fn simultaneous_roles_and_independent_teardown_do_not_cross_contaminate() {
    let net = FakeNetwork::new();
    let mut node_a = build_node(net.clone(), 0x41, ConnectivityPolicy::loopback_only());
    let mut node_b = build_node(net.clone(), 0x42, ConnectivityPolicy::loopback_only());

    let rec_a = Arc::new(RecordingControlHandler::default());
    let rec_b = Arc::new(RecordingControlHandler::default());
    node_a.manager = node_a.manager.with_control_handler(rec_a.clone());
    node_b.manager = node_b.manager.with_control_handler(rec_b.clone());

    let snap_a = node_a.manager.enable_host().await.unwrap();
    let snap_b = node_b.manager.enable_host().await.unwrap();

    node_a
        .manager
        .coordinator()
        .trust_store()
        .register_peer(node_b.peer_id.clone(), None, None)
        .unwrap();
    node_b
        .manager
        .coordinator()
        .trust_store()
        .register_peer(node_a.peer_id.clone(), None, None)
        .unwrap();

    // A dials B while B simultaneously dials A.
    let a_to_b = node_a
        .manager
        .connect_peer(
            PeerDialTarget::new(node_b.peer_id.clone(), snap_b.host_direct_addrs.clone()),
            RemoteProtocol::Control,
        )
        .await
        .unwrap();
    let _b_to_a = node_b
        .manager
        .connect_peer(
            PeerDialTarget::new(node_a.peer_id.clone(), snap_a.host_direct_addrs.clone()),
            RemoteProtocol::Control,
        )
        .await
        .unwrap();

    tokio::time::timeout(Duration::from_secs(2), async {
        while rec_a.invocations.load(Ordering::SeqCst) < 1
            || rec_b.invocations.load(Ordering::SeqCst) < 1
        {
            tokio::task::yield_now().await;
        }
    })
    .await
    .expect("both inbound handlers entered");

    // Disable hosting on A: retires B->A inbound session on A, but keeps A->B outbound alive!
    let a_after_disable = node_a.manager.disable_host().await.unwrap();
    assert_eq!(a_after_disable.host_state, HostState::Disabled);
    assert!(!a_after_disable.has_host_listener);
    assert_eq!(a_after_disable.active_inbound_sessions, 0);
    assert_eq!(a_after_disable.active_outbound_sessions, 1);
    assert!(!a_to_b.cancel.is_cancelled());
    assert!(!a_to_b.connection.is_closed());

    // B's host listener and inbound session from A remain healthy.
    let b_snap = node_b.manager.snapshot().unwrap();
    assert_eq!(b_snap.host_state, HostState::Listening);
    assert_eq!(b_snap.active_inbound_sessions, 1);

    node_a.manager.shutdown().await.unwrap();
    node_b.manager.shutdown().await.unwrap();
}

#[tokio::test]
async fn ended_accept_loop_is_detected_and_replaced_once() {
    let network = FakeNetwork::new();
    let node = build_node(network.clone(), 0x51, ConnectivityPolicy::loopback_only());
    let initial = node.manager.enable_host().await.unwrap();
    network.hosts.lock().unwrap().clear();
    tokio::time::timeout(Duration::from_secs(2), async {
        while node.manager.snapshot().unwrap().has_host_listener {
            tokio::task::yield_now().await;
        }
    })
    .await
    .expect("closed transport must stop reporting a live listener");

    let (first, second) = tokio::join!(node.manager.enable_host(), node.manager.enable_host());
    let recovered = first.unwrap();
    assert!(recovered.has_host_listener);
    assert!(recovered.host_generation > initial.host_generation);
    assert_eq!(recovered.host_generation, second.unwrap().host_generation);
    assert_eq!(node.transport.bind_host_count.load(Ordering::SeqCst), 2);
    assert_eq!(node.transport.close_host_count.load(Ordering::SeqCst), 1);
    node.manager.shutdown().await.unwrap();
}

#[tokio::test]
async fn double_enable_host_is_idempotent_sequentially_and_concurrently() {
    let net = FakeNetwork::new();
    let node = Arc::new(build_node(net, 0x51, ConnectivityPolicy::loopback_only()));
    let barrier = FakeBindBarrier::new();
    node.transport.set_bind_barrier(Some(barrier.clone()));

    let first_fut = tokio::spawn({
        let n = node.clone();
        async move { n.manager.enable_host().await }
    });
    tokio::time::timeout(Duration::from_secs(2), barrier.entered.notified())
        .await
        .expect("first bind entered");
    assert_eq!(
        node.manager.snapshot().unwrap().host_state,
        HostState::Starting
    );

    // Second enable_host while Starting shares the single in-flight bind.
    let second_fut = tokio::spawn({
        let n = node.clone();
        async move { n.manager.enable_host().await }
    });
    tokio::task::yield_now().await;
    assert_eq!(node.transport.bind_host_count.load(Ordering::SeqCst), 1);

    barrier.release.notify_waiters();
    let first_snap = first_fut.await.unwrap().expect("first enable");
    let second_snap = second_fut.await.unwrap().expect("second enable");
    assert_eq!(first_snap.host_state, HostState::Listening);
    assert_eq!(second_snap.host_state, HostState::Listening);
    assert_eq!(first_snap.host_generation, second_snap.host_generation);
    assert_eq!(node.transport.bind_host_count.load(Ordering::SeqCst), 1);

    // Third sequential enable_host while already Listening is also a no-op.
    let third_snap = node.manager.enable_host().await.expect("third enable");
    assert_eq!(third_snap.host_generation, first_snap.host_generation);
    assert_eq!(node.transport.bind_host_count.load(Ordering::SeqCst), 1);

    node.manager.shutdown().await.unwrap();
}

#[tokio::test]
async fn disable_host_during_pending_bind_cancels_and_settles_to_disabled() {
    let net = FakeNetwork::new();
    let node = Arc::new(build_node(net, 0x61, ConnectivityPolicy::loopback_only()));
    let barrier = FakeBindBarrier::new();
    node.transport.set_bind_barrier(Some(barrier.clone()));

    let enable_task = tokio::spawn({
        let n = node.clone();
        async move { n.manager.enable_host().await }
    });

    tokio::time::timeout(Duration::from_secs(2), barrier.entered.notified())
        .await
        .expect("bind reached barrier");
    assert_eq!(
        node.manager.snapshot().unwrap().host_state,
        HostState::Starting
    );

    let disabled_snap = node.manager.disable_host().await.expect("disable host");
    assert_eq!(disabled_snap.host_state, HostState::Disabled);
    assert!(!disabled_snap.has_host_listener);
    assert!(
        barrier.cancelled_by_drop.load(Ordering::SeqCst),
        "pending bind future must be cancelled when disable_host wins"
    );

    let enable_err = enable_task
        .await
        .unwrap()
        .expect_err("cancelled enable_host must fail with OperationCancelled");
    assert!(matches!(enable_err, RemoteError::OperationCancelled));
    assert_eq!(
        node.manager.snapshot().unwrap().host_state,
        HostState::Disabled
    );
}

struct PendingHandshake(Arc<Notify>);

impl PendingIncoming for PendingHandshake {
    fn finish_handshake(
        self: Box<Self>,
    ) -> BoxFuture<'static, Result<IncomingConnection, TransportError>> {
        Box::pin(async move {
            self.0.notify_one();
            std::future::pending().await
        })
    }

    fn refuse(self: Box<Self>) {
        panic!("expected handshake admission");
    }
}

#[tokio::test]
async fn idle_refresh_does_not_cancel_the_first_handshake() {
    let net = FakeNetwork::new();
    let host = build_node(net.clone(), 0x62, ConnectivityPolicy::default());
    let listening = host
        .manager
        .enable_host_with_mode(ConnectivityMode::Internet)
        .await
        .unwrap();
    let entered = Arc::new(Notify::new());
    let tx = net.hosts.lock().unwrap()[&listening.host_direct_addrs[0]].clone();
    tx.send(Box::new(PendingHandshake(entered.clone())))
        .unwrap();
    tokio::time::timeout(Duration::from_secs(2), entered.notified())
        .await
        .unwrap();

    let refreshed = host
        .manager
        .refresh_idle_internet_host(listening.host_generation)
        .await
        .unwrap();
    assert_eq!(refreshed, listening);
    host.manager.shutdown().await.unwrap();
}

#[tokio::test]
async fn saved_custom_relay_does_not_cancel_first_lan_dial() {
    let net = FakeNetwork::new();
    let host = build_node(net.clone(), 0x63, ConnectivityPolicy::loopback_only());
    let client = build_node(net, 0x64, ConnectivityPolicy::loopback_only());
    let listening = host.manager.enable_host().await.unwrap();
    host.manager
        .coordinator()
        .trust_store()
        .register_peer(client.peer_id.clone(), None, None)
        .unwrap();
    let relay = CustomRelayUrl::parse("https://relay.example.com").unwrap();
    client.manager.set_custom_relay(relay).await.unwrap();
    let target = PeerDialTarget::new(host.peer_id.clone(), listening.host_direct_addrs);
    client
        .manager
        .connect_peer(target, RemoteProtocol::Control)
        .await
        .unwrap();
    assert_eq!(
        *client.transport.bound_client_policies.lock().unwrap(),
        [RelayPolicy::Disabled]
    );
    client.manager.shutdown().await.unwrap();
    host.manager.shutdown().await.unwrap();
}

#[tokio::test]
async fn pairing_started_during_refresh_is_admitted_on_the_new_listener() {
    let host = Arc::new(build_node(
        FakeNetwork::new(),
        0x67,
        ConnectivityPolicy::default(),
    ));
    let listening = host
        .manager
        .enable_host_with_mode(ConnectivityMode::Internet)
        .await
        .unwrap();
    let barrier = FakeBindBarrier::new();
    host.transport.set_bind_barrier(Some(barrier.clone()));
    let refresh = tokio::spawn({
        let host = host.clone();
        async move {
            host.manager
                .refresh_idle_internet_host(listening.host_generation)
                .await
        }
    });
    tokio::time::timeout(Duration::from_secs(2), barrier.entered.notified())
        .await
        .unwrap();
    host.manager.set_pairing_admission(true).await.unwrap();
    barrier.release.notify_one();
    assert!(refresh.await.unwrap().unwrap().pairing_active);
    assert!(host
        .transport
        .listener_alpns
        .lock()
        .unwrap()
        .contains(&PAIRING_ALPN.to_vec()));
    host.manager.shutdown().await.unwrap();
}

#[tokio::test]
async fn unavailable_custom_relay_on_restore_does_not_select_the_default_relay() {
    let policy = ConnectivityPolicy {
        custom_relay_enabled: false,
        ..ConnectivityPolicy::default()
    };
    let host = build_node(FakeNetwork::new(), 0x68, policy);
    let relay = CustomRelayUrl::parse("https://relay.example.com").unwrap();
    let manager = host
        .manager
        .with_initial_connectivity(ConnectivityMode::Internet, Some(relay));
    let restored = manager.enable_host().await.unwrap();
    assert_eq!(restored.effective_mode, Some(ConnectivityMode::LanOnly));
    assert_eq!(
        *host.transport.bound_host_policies.lock().unwrap(),
        [RelayPolicy::Disabled]
    );
    manager.shutdown().await.unwrap();
}

#[tokio::test]
async fn dropping_refresh_during_teardown_does_not_strand_host_in_starting() {
    let host = build_node(FakeNetwork::new(), 0x65, ConnectivityPolicy::default());
    let listening = host
        .manager
        .enable_host_with_mode(ConnectivityMode::Internet)
        .await
        .unwrap();
    let barrier = FakeBindBarrier::new();
    *host.transport.close_barrier.lock().unwrap() = Some(barrier.clone());
    let mut refresh = Box::pin(
        host.manager
            .refresh_idle_internet_host(listening.host_generation),
    );
    tokio::select! {
        result = &mut refresh => panic!("unexpected completion: {result:?}"),
        _ = barrier.entered.notified() => {}
    }
    drop(refresh);
    barrier.release.notify_one();
    let resumed = tokio::time::timeout(Duration::from_secs(3), host.manager.enable_host())
        .await
        .unwrap()
        .unwrap();
    assert!(resumed.has_host_listener);
    assert!(resumed.host_generation > listening.host_generation);
    assert_eq!(host.transport.network.hosts.lock().unwrap().len(), 1);
    host.manager.shutdown().await.unwrap();
}

#[test]
fn cancelling_a_dial_during_reachability_persistence_releases_the_relay() {
    let runtime = tokio::runtime::Builder::new_current_thread()
        .enable_all()
        .max_blocking_threads(1)
        .build()
        .unwrap();
    runtime.block_on(async {
        let net = FakeNetwork::new();
        let host = build_node(net.clone(), 0x69, ConnectivityPolicy::default());
        let peer = build_node(net, 0x6a, ConnectivityPolicy::default());
        let listening = host
            .manager
            .enable_host_with_mode(ConnectivityMode::Internet)
            .await
            .unwrap();
        let remote = peer
            .manager
            .enable_host_with_mode(ConnectivityMode::Internet)
            .await
            .unwrap();
        let target = PeerDialTarget::new(peer.peer_id.clone(), remote.host_direct_addrs);
        host.transport.fail_next_connects.store(1, Ordering::SeqCst);
        assert!(host
            .manager
            .connect_peer(target.clone(), RemoteProtocol::Control)
            .await
            .is_err());

        // With the endpoint already bound, the next blocking operation is the
        // reachability write. Hold the only worker until the dial is dropped.
        let (release, blocked) = std::sync::mpsc::channel();
        let worker = tokio::task::spawn_blocking(move || blocked.recv());
        let mut dial = Box::pin(host.manager.connect_peer(target, RemoteProtocol::Control));
        tokio::select! {
            biased;
            _ = &mut dial => panic!("dial finished before the reachability write"),
            _ = std::future::ready(()) => {}
        }
        assert_eq!(host.manager.snapshot().unwrap().active_outbound_sessions, 1);
        drop(dial);
        release.send(()).unwrap();
        worker.await.unwrap().unwrap();
        assert_eq!(host.manager.snapshot().unwrap().active_outbound_sessions, 0);
        let refreshed = host
            .manager
            .refresh_idle_internet_host(listening.host_generation)
            .await
            .unwrap();
        assert!(!refreshed.has_client_endpoint);
        host.manager.shutdown().await.unwrap();
        peer.manager.shutdown().await.unwrap();
    });
}

#[tokio::test]
async fn refresh_releases_a_cached_client_after_a_failed_internet_dial() {
    let host = build_node(FakeNetwork::new(), 0x66, ConnectivityPolicy::default());
    let listening = host
        .manager
        .enable_host_with_mode(ConnectivityMode::Internet)
        .await
        .unwrap();
    host.transport.fail_next_connects.store(1, Ordering::SeqCst);
    let target = PeerDialTarget::new(host.peer_id.clone(), Vec::new());
    let dial = host
        .manager
        .connect_peer(target, RemoteProtocol::Control)
        .await;
    assert!(matches!(
        dial,
        Err(RemoteError::Transport(TransportError::ConnectFailed(_)))
    ));
    assert!(host.manager.snapshot().unwrap().has_client_endpoint);
    let refreshed = host
        .manager
        .refresh_idle_internet_host(listening.host_generation)
        .await
        .unwrap();
    assert!(!refreshed.has_client_endpoint);
    assert_eq!(host.transport.close_client_count.load(Ordering::SeqCst), 1);
    assert!(refreshed.has_host_listener);
    host.manager.shutdown().await.unwrap();
}

#[tokio::test]
async fn idle_relay_refresh_replaces_only_the_requested_internet_listener() {
    let policy = ConnectivityPolicy {
        internet_enabled: true,
        ..ConnectivityPolicy::loopback_only()
    };
    let host = build_node(FakeNetwork::new(), 0x61, policy);
    let lan = host.manager.enable_host().await.unwrap();
    let refresh = |generation| host.manager.refresh_idle_internet_host(generation);
    assert_eq!(refresh(lan.host_generation).await.unwrap(), lan);
    let internet = host
        .manager
        .enable_host_with_mode(ConnectivityMode::Internet)
        .await
        .unwrap();
    let refreshed = refresh(internet.host_generation).await.unwrap();
    assert!(refreshed.host_generation > internet.host_generation);
    assert_eq!(refreshed.relay_policy, internet.relay_policy);
    assert_eq!(refresh(internet.host_generation).await.unwrap(), refreshed);
    host.manager.set_pairing_admission(true).await.unwrap();
    let pairing = host.manager.snapshot().unwrap();
    assert_eq!(refresh(pairing.host_generation).await.unwrap(), pairing);
    host.manager.set_pairing_admission(false).await.unwrap();
    let disabled = host.manager.disable_host().await.unwrap();
    assert_eq!(refresh(disabled.host_generation).await.unwrap(), disabled);
    assert_eq!(host.transport.bind_host_count.load(Ordering::SeqCst), 3);
    host.manager.shutdown().await.unwrap();
}

#[tokio::test]
async fn stricter_mode_transition_and_revoke_retire_sessions_and_advance_generation() {
    let net = FakeNetwork::new();
    let policy = ConnectivityPolicy {
        internet_enabled: true,
        ..ConnectivityPolicy::loopback_only()
    };
    let mut host = build_node(net.clone(), 0x71, policy.clone());
    let rec = Arc::new(RecordingControlHandler::default());
    host.manager = host.manager.with_control_handler(rec.clone());

    let peer_b = build_node(net.clone(), 0x72, policy.clone());
    let peer_c = build_node(net.clone(), 0x73, policy);

    let snap_internet = host
        .manager
        .enable_host_with_mode(ConnectivityMode::Internet)
        .await
        .expect("enable internet mode in policy-enabled test");
    let peer_b_snap = peer_b
        .manager
        .enable_host_with_mode(ConnectivityMode::Internet)
        .await
        .unwrap();

    host.manager
        .coordinator()
        .trust_store()
        .register_peer(peer_b.peer_id.clone(), None, None)
        .unwrap();
    host.manager
        .coordinator()
        .trust_store()
        .register_peer(peer_c.peer_id.clone(), None, None)
        .unwrap();
    peer_b
        .manager
        .coordinator()
        .trust_store()
        .register_peer(host.peer_id.clone(), None, None)
        .unwrap();

    let inbound_from_b = peer_b
        .manager
        .connect_peer(
            PeerDialTarget::new(
                host.peer_id.clone(),
                snap_internet.host_direct_addrs.clone(),
            ),
            RemoteProtocol::Control,
        )
        .await
        .unwrap();
    let outbound_to_b = host
        .manager
        .connect_peer(
            PeerDialTarget::new(peer_b.peer_id.clone(), peer_b_snap.host_direct_addrs),
            RemoteProtocol::Control,
        )
        .await
        .unwrap();

    tokio::time::timeout(Duration::from_secs(2), rec.wait_entered())
        .await
        .unwrap();

    let active = host.manager.snapshot().unwrap();
    assert_eq!(active.active_inbound_sessions, 1);
    let unchanged = host
        .manager
        .refresh_idle_internet_host(active.host_generation)
        .await
        .unwrap();
    assert_eq!(unchanged, active);
    assert!(!inbound_from_b.connection.is_closed());

    // Downgrade connectivity mode from Internet -> LanOnly (stricter).
    let snap_lan = host
        .manager
        .set_connectivity_mode(ConnectivityMode::LanOnly)
        .await
        .expect("downgrade to LanOnly");
    assert_eq!(snap_lan.effective_mode, Some(ConnectivityMode::LanOnly));
    assert!(snap_lan.host_generation > snap_internet.host_generation);
    assert!(snap_lan.client_generation > outbound_to_b.generation);
    assert_eq!(snap_lan.active_inbound_sessions, 0);
    assert_eq!(snap_lan.active_outbound_sessions, 0);
    assert!(outbound_to_b.cancel.is_cancelled());
    assert!(outbound_to_b.connection.is_closed());

    // Now test peer revocation retires only that peer's inbound session while keeping C alive.
    let _b_in = peer_b
        .manager
        .connect_peer(
            PeerDialTarget::new(host.peer_id.clone(), snap_lan.host_direct_addrs.clone()),
            RemoteProtocol::Control,
        )
        .await
        .unwrap();
    let _c_in = peer_c
        .manager
        .connect_peer(
            PeerDialTarget::new(host.peer_id.clone(), snap_lan.host_direct_addrs),
            RemoteProtocol::Control,
        )
        .await
        .unwrap();

    tokio::time::timeout(Duration::from_secs(2), async {
        while host.manager.snapshot().unwrap().active_inbound_sessions < 2 {
            tokio::task::yield_now().await;
        }
    })
    .await
    .unwrap();

    host.manager
        .revoke_peer(&peer_b.peer_id)
        .await
        .expect("revoke peer B");
    assert_eq!(host.manager.snapshot().unwrap().active_inbound_sessions, 1);

    host.manager.shutdown().await.unwrap();
    peer_b.manager.shutdown().await.unwrap();
    peer_c.manager.shutdown().await.unwrap();
}

#[tokio::test]
async fn pairing_gate_and_default_control_framing_bounds_work_cleanly() {
    let net = FakeNetwork::new();
    let mut host = build_node(net.clone(), 0x81, ConnectivityPolicy::loopback_only());
    let pairing_rec = Arc::new(RecordingPairingHandler::default());
    host.manager = host.manager.with_pairing_handler(pairing_rec.clone());
    let client = build_node(net.clone(), 0x82, ConnectivityPolicy::loopback_only());

    let host_snap = host.manager.enable_host().await.unwrap();

    // Pairing inactive: PAIRING_ALPN rejected before PairingChannelHandler runs.
    let _rejected_pair = client
        .manager
        .connect_peer(
            PeerDialTarget::new(host.peer_id.clone(), host_snap.host_direct_addrs.clone()),
            RemoteProtocol::Pairing,
        )
        .await
        .unwrap();
    tokio::time::sleep(Duration::from_millis(40)).await;
    assert_eq!(pairing_rec.invocations.load(Ordering::SeqCst), 0);

    // Enable pairing admission: PAIRING_ALPN now reaches PairingChannelHandler.
    host.manager.set_pairing_admission(true).await.unwrap();
    let _active_pair = client
        .manager
        .connect_peer(
            PeerDialTarget::new(host.peer_id.clone(), host_snap.host_direct_addrs.clone()),
            RemoteProtocol::Pairing,
        )
        .await
        .unwrap();
    tokio::time::timeout(Duration::from_secs(2), pairing_rec.wait_entered())
        .await
        .expect("pairing handler entered");
    assert_eq!(pairing_rec.invocations.load(Ordering::SeqCst), 1);

    // Closing pairing admission retires active pairing session.
    host.manager.set_pairing_admission(false).await.unwrap();
    assert_eq!(host.manager.snapshot().unwrap().active_inbound_sessions, 0);

    // Pair client and test DefaultControlChannelHandler bounded framing + oversized rejection.
    host.manager
        .coordinator()
        .trust_store()
        .register_peer(client.peer_id.clone(), None, None)
        .unwrap();
    let ctrl = client
        .manager
        .connect_peer(
            PeerDialTarget::new(host.peer_id.clone(), host_snap.host_direct_addrs),
            RemoteProtocol::Control,
        )
        .await
        .unwrap();

    let mut valid_bi = ctrl.connection.open_bi().await.unwrap();
    write_bounded_frame(&mut valid_bi.send, b"ping", MAX_FRAME_BYTES)
        .await
        .unwrap();
    let reply = read_bounded_frame(&mut valid_bi.recv, MAX_FRAME_BYTES)
        .await
        .unwrap();
    assert_eq!(reply, b"ingot/remote/1:control-ready");

    // Oversized length prefix causes host DefaultControlChannelHandler to close the connection.
    use tokio::io::AsyncWriteExt;
    let mut bad_bi = ctrl.connection.open_bi().await.unwrap();
    let oversized = (MAX_FRAME_BYTES as u32) + 1;
    bad_bi
        .send
        .write_all(&oversized.to_be_bytes())
        .await
        .unwrap();
    bad_bi.send.flush().await.unwrap();
    tokio::time::timeout(Duration::from_secs(2), ctrl.connection.closed())
        .await
        .expect("oversized frame closes connection");

    // Suppress unused constant warning if any close code isn't asserted directly by number.
    let _ = (
        CLOSE_UNKNOWN_PEER,
        CLOSE_PAIRING_INACTIVE,
        CLOSE_UNSUPPORTED_ALPN,
        CLOSE_INVALID_FRAMING,
        CONTROL_ALPN,
        PAIRING_ALPN,
    );

    host.manager.shutdown().await.unwrap();
    client.manager.shutdown().await.unwrap();
}

#[tokio::test]
async fn custom_relay_transitions_retire_incompatible_sessions_and_never_use_public_relays() {
    let net = FakeNetwork::new();
    let policy = ConnectivityPolicy::default();

    let mut host = build_node(net.clone(), 0x91, policy.clone());
    let rec = Arc::new(RecordingControlHandler::default());
    host.manager = host.manager.with_control_handler(rec.clone());
    let peer_b = build_node(net.clone(), 0x92, policy);

    assert!(host.manager.snapshot().unwrap().custom_relay_url.is_none());
    // Enable LanOnly hosting (which binds local identity) and establish active sessions.
    let snap_lan = host.manager.enable_host().await.unwrap();
    let peer_b_lan = peer_b.manager.enable_host().await.unwrap();
    host.manager
        .coordinator()
        .trust_store()
        .register_peer(peer_b.peer_id.clone(), None, None)
        .unwrap();
    peer_b
        .manager
        .coordinator()
        .trust_store()
        .register_peer(host.peer_id.clone(), None, None)
        .unwrap();
    let lan_outbound = host
        .manager
        .connect_peer(
            PeerDialTarget::new(peer_b.peer_id.clone(), peer_b_lan.host_direct_addrs.clone()),
            RemoteProtocol::Control,
        )
        .await
        .unwrap();

    // Setting custom relay while in LanOnly saves URL without retiring LanOnly sessions or changing RelayPolicy.
    let relay_1 = CustomRelayUrl::parse("https://relay-one.example.com").unwrap();
    let snap_saved = host
        .manager
        .set_custom_relay(relay_1.clone())
        .await
        .unwrap();
    assert_eq!(snap_saved.requested_mode, ConnectivityMode::LanOnly);
    assert_eq!(snap_saved.custom_relay_url, Some(relay_1.clone()));
    assert_eq!(snap_saved.relay_policy, RelayPolicy::Disabled);
    assert_eq!(snap_saved.host_generation, snap_lan.host_generation);
    assert_eq!(snap_saved.active_outbound_sessions, 1);
    assert!(!lan_outbound.connection.is_closed());

    // Switching to Internet uses CustomOnly(relay_1) and retires old LanOnly sessions.
    let snap_internet_1 = host
        .manager
        .set_connectivity_mode(ConnectivityMode::Internet)
        .await
        .unwrap();
    assert_eq!(
        snap_internet_1.effective_mode,
        Some(ConnectivityMode::Internet)
    );
    assert_eq!(
        snap_internet_1.relay_policy,
        RelayPolicy::CustomOnly(relay_1.clone())
    );
    assert!(snap_internet_1.host_generation > snap_lan.host_generation);
    assert!(lan_outbound.cancel.is_cancelled());
    assert!(lan_outbound.connection.is_closed());

    peer_b
        .manager
        .set_custom_relay(relay_1.clone())
        .await
        .unwrap();
    peer_b
        .manager
        .set_connectivity_mode(ConnectivityMode::Internet)
        .await
        .unwrap();
    let peer_b_net = peer_b.manager.snapshot().unwrap();
    let _in_b = peer_b
        .manager
        .connect_peer(
            PeerDialTarget::new(
                host.peer_id.clone(),
                snap_internet_1.host_direct_addrs.clone(),
            ),
            RemoteProtocol::Control,
        )
        .await
        .unwrap();
    let out_to_b = host
        .manager
        .connect_peer(
            PeerDialTarget::new(peer_b.peer_id.clone(), peer_b_net.host_direct_addrs.clone()),
            RemoteProtocol::Control,
        )
        .await
        .unwrap();

    tokio::time::timeout(Duration::from_secs(2), rec.wait_entered())
        .await
        .unwrap();

    // Changing custom relay while in Internet retires incompatible sessions and rebinds with CustomOnly(relay_2).
    let relay_2 = CustomRelayUrl::parse("https://relay-two.example.com:8443").unwrap();
    let snap_internet_2 = host
        .manager
        .set_custom_relay(relay_2.clone())
        .await
        .unwrap();
    assert_eq!(
        snap_internet_2.relay_policy,
        RelayPolicy::CustomOnly(relay_2.clone())
    );
    assert!(snap_internet_2.host_generation > snap_internet_1.host_generation);
    assert!(snap_internet_2.client_generation > out_to_b.generation);
    assert_eq!(snap_internet_2.active_inbound_sessions, 0);
    assert_eq!(snap_internet_2.active_outbound_sessions, 0);
    assert!(out_to_b.cancel.is_cancelled());
    assert!(out_to_b.connection.is_closed());

    // Clearing a custom relay must not imply consent to use public relays.
    let out_again = host
        .manager
        .connect_peer(
            PeerDialTarget::new(peer_b.peer_id.clone(), peer_b_net.host_direct_addrs),
            RemoteProtocol::Control,
        )
        .await
        .unwrap();
    let snap_cleared = host.manager.clear_custom_relay().await.unwrap();
    assert_eq!(snap_cleared.requested_mode, ConnectivityMode::LanOnly);
    assert_eq!(snap_cleared.effective_mode, Some(ConnectivityMode::LanOnly));
    assert_eq!(snap_cleared.custom_relay_url, None);
    assert_eq!(snap_cleared.relay_policy, RelayPolicy::Disabled);
    assert!(snap_cleared.host_generation > snap_internet_2.host_generation);
    assert!(snap_cleared.client_generation > out_again.generation);
    assert!(out_again.cancel.is_cancelled());

    let host_policies = host.transport.bound_host_policies.lock().unwrap().clone();
    let client_policies = host.transport.bound_client_policies.lock().unwrap().clone();
    assert!(!host_policies.contains(&RelayPolicy::PublicInternet));
    assert!(!client_policies.contains(&RelayPolicy::PublicInternet));
    assert!(host_policies.contains(&RelayPolicy::CustomOnly(relay_1)));
    assert!(host_policies.contains(&RelayPolicy::CustomOnly(relay_2)));

    host.manager.shutdown().await.unwrap();
    peer_b.manager.shutdown().await.unwrap();
}

#[tokio::test(start_paused = true)]
async fn bounded_connect_retries_are_capped_and_cancel_cleanly() {
    let net = FakeNetwork::new();
    let host = build_node(net.clone(), 0xa1, ConnectivityPolicy::loopback_only());
    let client = Arc::new(build_node(net, 0xa2, ConnectivityPolicy::loopback_only()));
    let snap = host.manager.enable_host().await.unwrap();
    host.manager
        .coordinator()
        .trust_store()
        .register_peer(client.peer_id.clone(), None, None)
        .unwrap();

    // 1. Exhausts bounded retries when every attempt fails.
    client
        .transport
        .fail_next_connects
        .store(10, Ordering::SeqCst);
    let cancel_exhaust = CancelToken::new();
    let backoff = ReconnectBackoffConfig {
        initial_delay: Duration::from_millis(50),
        max_delay: Duration::from_millis(200),
        max_attempts: 3,
        jitter_ratio_bps: 0,
    };
    let target = PeerDialTarget::new(host.peer_id.clone(), snap.host_direct_addrs.clone());
    let fut = client.manager.connect_peer_bounded(
        target.clone(),
        RemoteProtocol::Control,
        backoff.clone(),
        &cancel_exhaust,
        || 0,
    );
    tokio::pin!(fut);

    let err = loop {
        tokio::select! {
            res = &mut fut => break res.err().expect("exhausted retries should error"),
            _ = tokio::time::sleep(Duration::from_millis(50)) => {}
        }
    };
    assert!(matches!(err, RemoteError::Transport(_)));
    // Initial attempt + 3 retries = 4 failures consumed out of 10.
    assert_eq!(
        client.transport.fail_next_connects.load(Ordering::SeqCst),
        6
    );

    // 2. Cancels cleanly mid-backoff without hanging or retrying further.
    client
        .transport
        .fail_next_connects
        .store(5, Ordering::SeqCst);
    let cancel_mid = CancelToken::new();
    let client_clone = client.clone();
    let cancel_clone = cancel_mid.clone();
    let task = tokio::spawn(async move {
        client_clone
            .manager
            .connect_peer_bounded(
                target,
                RemoteProtocol::Control,
                backoff,
                &cancel_clone,
                || 0,
            )
            .await
    });
    tokio::task::yield_now().await;
    cancel_mid.cancel();
    let cancelled_err = task
        .await
        .unwrap()
        .err()
        .expect("cancelled backoff must return OperationCancelled");
    assert!(matches!(cancelled_err, RemoteError::OperationCancelled));

    host.manager.shutdown().await.unwrap();
    client.manager.shutdown().await.unwrap();
}
