use std::net::{Ipv4Addr, SocketAddr};
use std::time::Duration;

use ingot_remote::{endpoint_id_to_peer_id, PeerId, CONTROL_ALPN};
use iroh::address_lookup::MemoryLookup;
use iroh::endpoint::{presets, Connection, Path, PortmapperConfig};
use iroh::{Endpoint, EndpointAddr, NetReportConfig, RelayMode, TransportAddr};

const TIMEOUT: Duration = Duration::from_secs(5);
const MAX_ECHO_BYTES: usize = 64 * 1024;

#[derive(Debug, Clone, PartialEq, Eq)]
struct PathObservation {
    is_ip: bool,
    is_relay: bool,
    is_selected: bool,
}

fn path_to_observation(path: &Path<'_>) -> PathObservation {
    PathObservation {
        is_ip: path.is_ip(),
        is_relay: path.is_relay(),
        is_selected: path.is_selected(),
    }
}

fn collect_paths(conn: &Connection) -> Vec<PathObservation> {
    conn.paths()
        .iter()
        .map(|path| path_to_observation(&path))
        .collect()
}

async fn bind_loopback_endpoint(alpns: Vec<Vec<u8>>) -> Endpoint {
    Endpoint::builder(presets::Minimal)
        .clear_ip_transports()
        .bind_addr(SocketAddr::from((Ipv4Addr::LOCALHOST, 0)))
        .expect("valid loopback addr")
        .relay_mode(RelayMode::Disabled)
        .clear_address_lookup()
        .portmapper_config(PortmapperConfig::Disabled)
        .net_report_config(NetReportConfig::minimal())
        .alpns(alpns)
        .bind()
        .await
        .expect("bind loopback endpoint")
}

fn verify_offline_isolation(endpoint: &Endpoint) -> EndpointAddr {
    assert!(
        endpoint.addr().relay_urls().next().is_none(),
        "endpoint must not have relay URLs in loopback mode"
    );
    let sockets = endpoint.bound_sockets();
    assert!(!sockets.is_empty(), "endpoint must bind a local UDP socket");
    for addr in &sockets {
        assert!(
            addr.ip().is_loopback(),
            "unexpected non-loopback socket {addr}"
        );
    }
    let addrs = sockets.into_iter().map(TransportAddr::Ip);
    EndpointAddr::from_parts(endpoint.id(), addrs)
}

#[tokio::test]
async fn loopback_alpn_roundtrip_reports_direct_ip_path_and_clean_shutdown() {
    let payload = b"ingot/remote/1:loopback-probe";
    let host = bind_loopback_endpoint(vec![CONTROL_ALPN.to_vec()]).await;
    let host_addr = verify_offline_isolation(&host);
    let client = bind_loopback_endpoint(Vec::new()).await;
    let _ = verify_offline_isolation(&client);

    let host_id: PeerId = endpoint_id_to_peer_id(host.id()).expect("valid host peer id");
    let client_id: PeerId = endpoint_id_to_peer_id(client.id()).expect("valid client peer id");
    let expected_client_ep_id = client.id();
    assert_ne!(host_id, client_id);

    let host_task = tokio::spawn({
        let host = host.clone();
        async move {
            let incoming = tokio::time::timeout(TIMEOUT, host.accept())
                .await
                .expect("host accept timeout")
                .expect("incoming connection");
            let conn = tokio::time::timeout(TIMEOUT, incoming)
                .await
                .expect("incoming handshake timeout")
                .expect("incoming handshake");
            assert_eq!(conn.remote_id(), expected_client_ep_id);
            let host_paths = collect_paths(&conn);
            let (mut send, mut recv) = tokio::time::timeout(TIMEOUT, conn.accept_bi())
                .await
                .expect("accept_bi timeout")
                .expect("accept_bi");
            let request = tokio::time::timeout(TIMEOUT, recv.read_to_end(MAX_ECHO_BYTES))
                .await
                .expect("host read timeout")
                .expect("host read");
            tokio::time::timeout(TIMEOUT, send.write_all(&request))
                .await
                .expect("host write timeout")
                .expect("host write");
            send.finish().expect("host finish");
            let _ = tokio::time::timeout(TIMEOUT, conn.closed()).await;
            host_paths
        }
    });

    let conn = tokio::time::timeout(TIMEOUT, client.connect(host_addr, CONTROL_ALPN))
        .await
        .expect("client connect timeout")
        .expect("client connect");
    assert_eq!(conn.remote_id(), host.id());
    let client_paths = collect_paths(&conn);

    let (mut send, mut recv) = tokio::time::timeout(TIMEOUT, conn.open_bi())
        .await
        .expect("open_bi timeout")
        .expect("open_bi");
    tokio::time::timeout(TIMEOUT, send.write_all(payload))
        .await
        .expect("client write timeout")
        .expect("client write");
    send.finish().expect("client finish");
    let echoed = tokio::time::timeout(TIMEOUT, recv.read_to_end(MAX_ECHO_BYTES))
        .await
        .expect("client read timeout")
        .expect("client read");
    conn.close(0u32.into(), b"loopback-done");

    tokio::time::timeout(TIMEOUT, client.close())
        .await
        .expect("client close timeout");
    tokio::time::timeout(TIMEOUT, host.close())
        .await
        .expect("host close timeout");
    let host_paths = tokio::time::timeout(TIMEOUT, host_task)
        .await
        .expect("host task timeout")
        .expect("host task join");

    assert_eq!(echoed, payload);
    assert!(
        !client_paths.is_empty(),
        "client should report at least one active path"
    );
    assert!(
        !host_paths.is_empty(),
        "host should report at least one active path"
    );
    assert!(
        client_paths
            .iter()
            .any(|path| path.is_ip && !path.is_relay && path.is_selected),
        "client paths should include a selected direct IP path without relay: {client_paths:?}"
    );
    assert!(
        host_paths
            .iter()
            .any(|path| path.is_ip && !path.is_relay && path.is_selected),
        "host paths should include a selected direct IP path without relay: {host_paths:?}"
    );
}

#[tokio::test]
async fn loopback_offline_memory_lookup_resolves_by_endpoint_id_without_relays() {
    let host = bind_loopback_endpoint(vec![CONTROL_ALPN.to_vec()]).await;
    let host_addr = verify_offline_isolation(&host);

    let lookup = MemoryLookup::new();
    lookup.add_endpoint_info(host_addr.clone());

    let client = Endpoint::builder(presets::Minimal)
        .clear_ip_transports()
        .bind_addr("127.0.0.1:0")
        .expect("valid loopback addr")
        .relay_mode(RelayMode::Disabled)
        .clear_address_lookup()
        .address_lookup(lookup)
        .portmapper_config(PortmapperConfig::Disabled)
        .net_report_config(NetReportConfig::minimal())
        .bind()
        .await
        .expect("client binds with MemoryLookup");

    let accept_task = tokio::spawn({
        let host = host.clone();
        async move {
            let incoming = host.accept().await.expect("incoming connection");
            let conn = incoming.await.expect("host handshake");
            let observed = endpoint_id_to_peer_id(conn.remote_id()).expect("valid peer id");
            conn.closed().await;
            observed
        }
    });

    // Connect using only EndpointId (resolved offline via MemoryLookup).
    let conn = tokio::time::timeout(TIMEOUT, client.connect(host.id(), CONTROL_ALPN))
        .await
        .expect("connect within timeout")
        .expect("connect via MemoryLookup");
    assert_eq!(conn.remote_id(), host.id());
    let paths = collect_paths(&conn);
    assert!(paths.iter().any(|path| path.is_ip && !path.is_relay));
    conn.close(0u32.into(), b"done");

    let observed_client = accept_task.await.expect("host accept task");
    let expected_client = endpoint_id_to_peer_id(client.id()).expect("valid client peer id");
    assert_eq!(observed_client, expected_client);

    client.close().await;
    host.close().await;
}

#[tokio::test]
async fn wrong_alpn_is_rejected_and_endpoint_close_terminates_accept() {
    let host = bind_loopback_endpoint(vec![CONTROL_ALPN.to_vec()]).await;
    let host_addr = verify_offline_isolation(&host);
    let client = bind_loopback_endpoint(Vec::new()).await;

    let accept_task = tokio::spawn({
        let host = host.clone();
        async move {
            let mut rejected = false;
            while let Some(incoming) = host.accept().await {
                if incoming.await.is_err() {
                    rejected = true;
                }
            }
            rejected
        }
    });

    let err = tokio::time::timeout(TIMEOUT, client.connect(host_addr, b"ingot/wrong-alpn/99"))
        .await
        .expect("connect attempt finishes within timeout")
        .expect_err("wrong ALPN must be rejected");
    let _ = err;

    client.close().await;
    host.close().await;

    let accept_ended = tokio::time::timeout(TIMEOUT, accept_task)
        .await
        .expect("accept loop exits after host.close()")
        .expect("accept task does not panic");
    assert!(
        accept_ended || !host.is_closed(),
        "host accept task should exit cleanly after host.close(); closed={}",
        host.is_closed()
    );
    assert!(host.is_closed());
}

#[tokio::test]
async fn connecting_to_closed_endpoint_fails_instead_of_hanging() {
    let host = bind_loopback_endpoint(vec![CONTROL_ALPN.to_vec()]).await;
    let stale_addr: EndpointAddr = verify_offline_isolation(&host);
    host.close().await;

    let client = bind_loopback_endpoint(Vec::new()).await;

    let result = tokio::time::timeout(
        Duration::from_secs(3),
        client.connect(stale_addr, CONTROL_ALPN),
    )
    .await;
    assert!(
        !matches!(result, Ok(Ok(_))),
        "connecting to a closed endpoint must not succeed"
    );

    client.close().await;
}

#[tokio::test]
#[ignore = "opt-in public relay/discovery smoke test; requires external internet access"]
async fn public_n0_relay_and_discovery_smoke_test() {
    use ingot_remote::{
        ConnectivityMode, IdentityKeyProvider, IrohIdentityKeyProvider, IrohTransport,
        PeerDialTarget, RemoteClientEndpoint, RemoteHostEndpoint, RemoteTransport,
    };

    let transport = IrohTransport::default();
    let host_seed = IrohIdentityKeyProvider.generate_seed().unwrap();
    let client_seed = IrohIdentityKeyProvider.generate_seed().unwrap();
    let host = transport
        .bind_host(
            &host_seed,
            ConnectivityMode::Internet,
            vec![CONTROL_ALPN.to_vec()],
        )
        .await
        .unwrap();
    let client = transport
        .bind_client(&client_seed, ConnectivityMode::Internet)
        .await
        .unwrap();
    let deadline = Duration::from_secs(20);
    tokio::time::timeout(deadline, async {
        tokio::join!(host.endpoint().online(), client.endpoint().online());
    })
    .await
    .expect("both endpoints reach a public relay");

    // Deliberately provide no direct addresses or relay hints.
    let target = PeerDialTarget::new(host.local_peer_id().clone(), Vec::new());
    let accept = async {
        host.accept()
            .await
            .unwrap()
            .finish_handshake()
            .await
            .unwrap()
    };
    let dial = client.connect(target, CONTROL_ALPN.to_vec(), deadline);
    let (incoming, outgoing) = tokio::time::timeout(deadline, async { tokio::join!(accept, dial) })
        .await
        .expect("resolve the public relay record and complete both handshakes");
    let connection = outgoing.unwrap();
    assert_eq!(connection.remote_peer_id(), host.local_peer_id());
    assert_eq!(&incoming.remote_peer_id, client.local_peer_id());
    connection.close(0, b"smoke-done");
    client.close(TIMEOUT).await;
    host.close(TIMEOUT).await;
}

mod b3_loopback {
    use std::collections::HashMap;
    use std::path::{Path, PathBuf};
    use std::sync::atomic::{AtomicU64, Ordering};
    use std::sync::{Arc, Mutex};
    use std::time::Duration;

    use ingot_remote::identity::{IdentitySecretStore, IdentityVaultAdapter, IdentityVaultError};
    use ingot_remote::{
        read_bounded_frame, write_bounded_frame, ConnectivityPolicy, HostState,
        IrohIdentityKeyProvider, IrohTransport, LocalTrustStorage, PeerDialTarget, PeerId,
        RemoteManager, RemoteProtocol, RemoteTrustCoordinator, RemoteTrustPaths, TrustStore,
        MAX_FRAME_BYTES,
    };

    const B3_TIMEOUT: Duration = Duration::from_secs(5);
    static B3_DIR_SEQ: AtomicU64 = AtomicU64::new(0);

    struct TempDirGuard(PathBuf);
    impl TempDirGuard {
        fn new(label: &str) -> Self {
            let seq = B3_DIR_SEQ.fetch_add(1, Ordering::Relaxed);
            let path = std::env::temp_dir().join(format!(
                "ingot-remote-b3-iroh-{label}-{}-{seq}",
                std::process::id()
            ));
            if path.exists() {
                let _ = std::fs::remove_dir_all(&path);
            }
            std::fs::create_dir_all(&path).expect("create tempdir");
            Self(path)
        }
        fn path(&self) -> &Path {
            &self.0
        }
    }
    impl Drop for TempDirGuard {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.0);
        }
    }

    #[derive(Clone, Default)]
    struct MemorySecretStore(Arc<Mutex<HashMap<(String, String), String>>>);

    impl IdentitySecretStore for MemorySecretStore {
        fn read(&self, service: &str, entry: &str) -> Result<Option<String>, IdentityVaultError> {
            Ok(self
                .0
                .lock()
                .expect("lock")
                .get(&(service.to_owned(), entry.to_owned()))
                .cloned())
        }

        fn write(
            &self,
            service: &str,
            entry: &str,
            secret: &str,
        ) -> Result<(), IdentityVaultError> {
            self.0
                .lock()
                .expect("lock")
                .insert((service.to_owned(), entry.to_owned()), secret.to_owned());
            Ok(())
        }

        fn delete(&self, service: &str, entry: &str) -> Result<(), IdentityVaultError> {
            self.0
                .lock()
                .expect("lock")
                .remove(&(service.to_owned(), entry.to_owned()));
            Ok(())
        }
    }

    type LoopbackManager =
        RemoteManager<MemorySecretStore, IrohIdentityKeyProvider, LocalTrustStorage, IrohTransport>;

    fn build_iroh_manager(label: &str) -> (TempDirGuard, LoopbackManager, PeerId) {
        let dir = TempDirGuard::new(label);
        let trust_paths = RemoteTrustPaths::from_data_dir(dir.path());
        let trust_store = TrustStore::new(trust_paths);
        let vault = IdentityVaultAdapter::new_remote_default(MemorySecretStore::default());
        let coordinator = Arc::new(RemoteTrustCoordinator::new(
            vault,
            IrohIdentityKeyProvider,
            trust_store,
        ));
        let local_id = coordinator
            .ensure_local_identity()
            .expect("init local identity")
            .local_peer_id;
        let manager = RemoteManager::new(
            coordinator,
            Arc::new(IrohTransport::loopback()),
            ConnectivityPolicy::loopback_only(),
        );
        (dir, manager, local_id)
    }

    #[tokio::test]
    async fn iroh_loopback_rejects_unknown_peer_admits_paired_peer_and_rejects_client_only_inbound()
    {
        let (_dir_a, host_a, peer_a) = build_iroh_manager("host-a");
        let (_dir_b, peer_b_mgr, peer_b) = build_iroh_manager("peer-b");
        let (_dir_c, unknown_c_mgr, _peer_c) = build_iroh_manager("unknown-c");

        host_a
            .coordinator()
            .trust_store()
            .register_peer(peer_b.clone(), Some("Paired B".into()), Some(1))
            .expect("register paired peer B");

        let host_snap = host_a.enable_host().await.expect("host A listens");
        assert_eq!(host_snap.host_state, HostState::Listening);
        assert!(host_snap
            .host_direct_addrs
            .iter()
            .all(|a| a.ip().is_loopback()));

        let target_a = PeerDialTarget::new(peer_a.clone(), host_snap.host_direct_addrs.clone());

        // 1. Unknown peer C is rejected before control dispatch on ingot/remote/1.
        let c_session = unknown_c_mgr
            .connect_peer(target_a.clone(), RemoteProtocol::Control)
            .await;
        if let Ok(handle) = c_session {
            // Host closes connection immediately after TLS handshake because C is not in TrustStore.
            let closed_or_err = tokio::time::timeout(B3_TIMEOUT, async {
                match handle.connection.open_bi().await {
                    Ok(mut stream) => {
                        let _ =
                            write_bounded_frame(&mut stream.send, b"probe", MAX_FRAME_BYTES).await;
                        let _ = stream.send.finish();
                        read_bounded_frame(&mut stream.recv, MAX_FRAME_BYTES)
                            .await
                            .is_err()
                    }
                    Err(_) => true,
                }
            })
            .await
            .expect("unknown peer rejection settles within timeout");
            assert!(
                closed_or_err,
                "unknown peer must not receive any control response"
            );
        }

        // 2. Paired peer B enters ingot/remote/1 and receives bounded control reply.
        let b_session = peer_b_mgr
            .connect_peer(target_a, RemoteProtocol::Control)
            .await
            .expect("paired peer B connects to host A");
        let mut bi = b_session
            .connection
            .open_bi()
            .await
            .expect("open control bi stream");
        write_bounded_frame(&mut bi.send, b"hello-control", MAX_FRAME_BYTES)
            .await
            .expect("write frame");
        bi.send.finish().expect("finish send");
        let reply = read_bounded_frame(&mut bi.recv, MAX_FRAME_BYTES)
            .await
            .expect("read control reply");
        assert_eq!(reply, b"ingot/remote/1:control-ready");

        // 3. Client-only endpoint on B rejects incoming ingot/remote/1 control.
        let b_snap = peer_b_mgr.snapshot().expect("peer B snapshot");
        assert_eq!(b_snap.host_state, HostState::Disabled);
        assert!(!b_snap.has_host_listener);
        assert!(b_snap.has_client_endpoint);
        let client_only_err = host_a
            .connect_peer(
                PeerDialTarget::new(peer_b.clone(), b_snap.client_direct_addrs),
                RemoteProtocol::Control,
            )
            .await;
        assert!(
            client_only_err.is_err(),
            "client-only endpoint must reject incoming ingot/remote/1 handshake"
        );

        host_a.shutdown().await.expect("shutdown host A");
        peer_b_mgr.shutdown().await.expect("shutdown peer B");
        unknown_c_mgr.shutdown().await.expect("shutdown unknown C");
    }

    #[tokio::test]
    async fn iroh_loopback_simultaneous_roles_survive_independent_host_disable() {
        let (_dir_a, mgr_a, peer_a) = build_iroh_manager("sim-a");
        let (_dir_b, mgr_b, peer_b) = build_iroh_manager("sim-b");

        mgr_a
            .coordinator()
            .trust_store()
            .register_peer(peer_b.clone(), None, None)
            .unwrap();
        mgr_b
            .coordinator()
            .trust_store()
            .register_peer(peer_a.clone(), None, None)
            .unwrap();

        let snap_a = mgr_a.enable_host().await.unwrap();
        let snap_b = mgr_b.enable_host().await.unwrap();

        let a_to_b = mgr_a
            .connect_peer(
                PeerDialTarget::new(peer_b.clone(), snap_b.host_direct_addrs.clone()),
                RemoteProtocol::Control,
            )
            .await
            .expect("A dials B");
        let b_to_a = mgr_b
            .connect_peer(
                PeerDialTarget::new(peer_a.clone(), snap_a.host_direct_addrs.clone()),
                RemoteProtocol::Control,
            )
            .await
            .expect("B dials A");

        // Disable hosting on A: retires B->A inbound on A, while A->B outbound keeps working.
        let a_after = mgr_a.disable_host().await.unwrap();
        assert_eq!(a_after.host_state, HostState::Disabled);
        assert_eq!(a_after.active_inbound_sessions, 0);
        assert_eq!(a_after.active_outbound_sessions, 1);

        tokio::time::timeout(B3_TIMEOUT, b_to_a.connection.closed())
            .await
            .expect("B's connection to disabled host A closes cleanly");

        let mut bi = a_to_b.connection.open_bi().await.expect("A->B still open");
        write_bounded_frame(&mut bi.send, b"still-alive", MAX_FRAME_BYTES)
            .await
            .unwrap();
        bi.send.finish().unwrap();
        let reply = read_bounded_frame(&mut bi.recv, MAX_FRAME_BYTES)
            .await
            .unwrap();
        assert_eq!(reply, b"ingot/remote/1:control-ready");

        mgr_a.shutdown().await.unwrap();
        mgr_b.shutdown().await.unwrap();
    }
}

mod b4_loopback {
    use std::collections::HashMap;
    use std::path::{Path, PathBuf};
    use std::sync::atomic::{AtomicU64, Ordering};
    use std::sync::{Arc, Mutex};
    use std::time::Duration;

    use ingot_remote::identity::{IdentitySecretStore, IdentityVaultAdapter, IdentityVaultError};
    use ingot_remote::{
        authorize, read_bounded_frame, write_bounded_frame, ActionCategory, AuthorizationRequest,
        ConnectivityPolicy, Decision, DenyReason, IrohIdentityKeyProvider, IrohTransport,
        LocalTrustStorage, PairingAttemptSnapshot, PairingAttemptState, PeerDialTarget, PeerId,
        RemoteManager, RemoteProtocol, RemoteTrustCoordinator, RemoteTrustPaths, ServerId,
        SupportedActions, TrustStore, MAX_FRAME_BYTES,
    };

    const B4_TIMEOUT: Duration = Duration::from_secs(5);
    static B4_DIR_SEQ: AtomicU64 = AtomicU64::new(0);

    struct TempDirGuard(PathBuf);
    impl TempDirGuard {
        fn new(label: &str) -> Self {
            let seq = B4_DIR_SEQ.fetch_add(1, Ordering::Relaxed);
            let path = std::env::temp_dir().join(format!(
                "ingot-remote-b4-iroh-{label}-{}-{seq}",
                std::process::id()
            ));
            if path.exists() {
                let _ = std::fs::remove_dir_all(&path);
            }
            std::fs::create_dir_all(&path).expect("create tempdir");
            Self(path)
        }
        fn path(&self) -> &Path {
            &self.0
        }
    }
    impl Drop for TempDirGuard {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.0);
        }
    }

    #[derive(Clone, Default)]
    struct MemorySecretStore(Arc<Mutex<HashMap<(String, String), String>>>);

    impl IdentitySecretStore for MemorySecretStore {
        fn read(&self, service: &str, entry: &str) -> Result<Option<String>, IdentityVaultError> {
            Ok(self
                .0
                .lock()
                .expect("lock")
                .get(&(service.to_owned(), entry.to_owned()))
                .cloned())
        }

        fn write(
            &self,
            service: &str,
            entry: &str,
            secret: &str,
        ) -> Result<(), IdentityVaultError> {
            self.0
                .lock()
                .expect("lock")
                .insert((service.to_owned(), entry.to_owned()), secret.to_owned());
            Ok(())
        }

        fn delete(&self, service: &str, entry: &str) -> Result<(), IdentityVaultError> {
            self.0
                .lock()
                .expect("lock")
                .remove(&(service.to_owned(), entry.to_owned()));
            Ok(())
        }
    }

    type LoopbackManager =
        RemoteManager<MemorySecretStore, IrohIdentityKeyProvider, LocalTrustStorage, IrohTransport>;

    fn build_iroh_manager(label: &str) -> (TempDirGuard, LoopbackManager, PeerId) {
        let dir = TempDirGuard::new(label);
        let trust_paths = RemoteTrustPaths::from_data_dir(dir.path());
        let trust_store = TrustStore::new(trust_paths);
        let vault = IdentityVaultAdapter::new_remote_default(MemorySecretStore::default());
        let coordinator = Arc::new(RemoteTrustCoordinator::new(
            vault,
            IrohIdentityKeyProvider,
            trust_store,
        ));
        let local_id = coordinator
            .ensure_local_identity()
            .expect("init local identity")
            .local_peer_id;
        let manager = RemoteManager::new(
            coordinator,
            Arc::new(IrohTransport::loopback()),
            ConnectivityPolicy::loopback_only(),
        );
        (dir, manager, local_id)
    }

    async fn wait_for_pairing(
        manager: &LoopbackManager,
        attempt_id: &str,
        predicate: impl Fn(&PairingAttemptSnapshot) -> bool,
    ) -> PairingAttemptSnapshot {
        let mut rx = manager.subscribe_pairing();
        tokio::time::timeout(B4_TIMEOUT, async {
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

    fn assert_paired_zero_visibility(manager: &LoopbackManager, peer_id: &PeerId) {
        let policy = manager
            .coordinator()
            .trust_store()
            .load_policy()
            .expect("load policy");
        assert!(policy.has_peer(peer_id));
        for server_name in ["srv-1", "srv-2", "default"] {
            let server = ServerId::new(server_name).unwrap();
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
    }

    #[tokio::test]
    async fn iroh_loopback_pairing_both_directions_finish_with_zero_server_visibility() {
        let (_dir_a, mgr_a, peer_a) = build_iroh_manager("pair-a");
        let (_dir_b, mgr_b, peer_b) = build_iroh_manager("pair-b");

        // Direction 1: A invites B over real mTLS 1.3 iroh loopback (with TLS exporter binding).
        let start_ab = mgr_a.begin_pairing().await.expect("A begins pairing");
        let id_ab = start_ab.snapshot.attempt_id.clone();

        let b_join = mgr_b
            .join_pairing(&start_ab.qr_payload)
            .await
            .expect("B joins A");
        let a_inv = wait_for_pairing(&mgr_a, &id_ab, |s| {
            matches!(s.state, PairingAttemptState::Comparing { .. })
        })
        .await;
        assert_eq!(b_join.sas_code(), a_inv.sas_code());
        assert_eq!(a_inv.peer_id(), Some(&peer_b));

        mgr_a.confirm_pairing(&id_ab).await.expect("A confirms");
        mgr_b.confirm_pairing(&id_ab).await.expect("B confirms");

        wait_for_pairing(&mgr_a, &id_ab, |s| {
            matches!(s.state, PairingAttemptState::Paired { .. })
        })
        .await;
        wait_for_pairing(&mgr_b, &id_ab, |s| {
            matches!(s.state, PairingAttemptState::Paired { .. })
        })
        .await;

        assert_paired_zero_visibility(&mgr_a, &peer_b);
        assert_paired_zero_visibility(&mgr_b, &peer_a);

        // Direction 2: B invites A while A also enables inbound control hosting.
        let snap_a = mgr_a.enable_host().await.expect("A enables control host");
        let start_ba = mgr_b.begin_pairing().await.expect("B begins pairing");
        let id_ba = start_ba.snapshot.attempt_id.clone();

        let a_join = mgr_a
            .join_pairing(&start_ba.qr_payload)
            .await
            .expect("A joins B");
        let b_inv = wait_for_pairing(&mgr_b, &id_ba, |s| {
            matches!(s.state, PairingAttemptState::Comparing { .. })
        })
        .await;
        assert_eq!(a_join.sas_code(), b_inv.sas_code());

        mgr_b.confirm_pairing(&id_ba).await.expect("B confirms");
        mgr_a.confirm_pairing(&id_ba).await.expect("A confirms");

        wait_for_pairing(&mgr_a, &id_ba, |s| {
            matches!(s.state, PairingAttemptState::Paired { .. })
        })
        .await;
        wait_for_pairing(&mgr_b, &id_ba, |s| {
            matches!(s.state, PairingAttemptState::Paired { .. })
        })
        .await;

        assert_paired_zero_visibility(&mgr_a, &peer_b);
        assert_paired_zero_visibility(&mgr_b, &peer_a);

        // Paired peer B can now connect to A on ingot/remote/1, while still having zero server grants.
        let ctrl = mgr_b
            .connect_peer(
                PeerDialTarget::new(peer_a.clone(), snap_a.host_direct_addrs),
                RemoteProtocol::Control,
            )
            .await
            .expect("paired B connects to A control");
        let mut bi = ctrl.connection.open_bi().await.unwrap();
        write_bounded_frame(&mut bi.send, b"post-pair-probe", MAX_FRAME_BYTES)
            .await
            .unwrap();
        bi.send.finish().unwrap();
        let reply = read_bounded_frame(&mut bi.recv, MAX_FRAME_BYTES)
            .await
            .unwrap();
        assert_eq!(reply, b"ingot/remote/1:control-ready");

        mgr_a.shutdown().await.unwrap();
        mgr_b.shutdown().await.unwrap();
    }
}

mod e2_custom_relay {
    use std::collections::HashMap;
    use std::path::{Path, PathBuf};
    use std::sync::atomic::{AtomicU64, Ordering};
    use std::sync::{Arc, Mutex};
    use std::time::Duration;

    use ingot_remote::identity::{IdentitySecretStore, IdentityVaultAdapter, IdentityVaultError};
    use ingot_remote::{
        CancelToken, ConnectivityMode, ConnectivityPolicy, CustomRelayUrl, HostState,
        IrohIdentityKeyProvider, IrohTransport, LocalTrustStorage, PeerDialTarget, PeerId,
        ReconnectBackoffConfig, RelayPolicy, RemoteClientEndpoint, RemoteError, RemoteHostEndpoint,
        RemoteManager, RemoteProtocol, RemoteTransport, RemoteTrustCoordinator, RemoteTrustPaths,
        TrustStore, CONTROL_ALPN,
    };
    use tokio::io::AsyncWriteExt;
    use tokio::net::TcpListener;

    static E2_DIR_SEQ: AtomicU64 = AtomicU64::new(0);

    struct TempDirGuard(PathBuf);
    impl TempDirGuard {
        fn new(label: &str) -> Self {
            let seq = E2_DIR_SEQ.fetch_add(1, Ordering::Relaxed);
            let path = std::env::temp_dir().join(format!(
                "ingot-remote-e2-iroh-{label}-{}-{seq}",
                std::process::id()
            ));
            if path.exists() {
                let _ = std::fs::remove_dir_all(&path);
            }
            std::fs::create_dir_all(&path).expect("create tempdir");
            Self(path)
        }
        fn path(&self) -> &Path {
            &self.0
        }
    }
    impl Drop for TempDirGuard {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.0);
        }
    }

    #[derive(Clone, Default)]
    struct MemorySecretStore(Arc<Mutex<HashMap<(String, String), String>>>);

    impl IdentitySecretStore for MemorySecretStore {
        fn read(&self, service: &str, entry: &str) -> Result<Option<String>, IdentityVaultError> {
            Ok(self
                .0
                .lock()
                .expect("lock")
                .get(&(service.to_owned(), entry.to_owned()))
                .cloned())
        }

        fn write(
            &self,
            service: &str,
            entry: &str,
            secret: &str,
        ) -> Result<(), IdentityVaultError> {
            self.0
                .lock()
                .expect("lock")
                .insert((service.to_owned(), entry.to_owned()), secret.to_owned());
            Ok(())
        }

        fn delete(&self, service: &str, entry: &str) -> Result<(), IdentityVaultError> {
            self.0
                .lock()
                .expect("lock")
                .remove(&(service.to_owned(), entry.to_owned()));
            Ok(())
        }
    }

    type LoopbackManager =
        RemoteManager<MemorySecretStore, IrohIdentityKeyProvider, LocalTrustStorage, IrohTransport>;

    fn build_manager(
        label: &str,
        policy: ConnectivityPolicy,
    ) -> (TempDirGuard, LoopbackManager, PeerId) {
        let dir = TempDirGuard::new(label);
        let trust_paths = RemoteTrustPaths::from_data_dir(dir.path());
        let trust_store = TrustStore::new(trust_paths);
        let vault = IdentityVaultAdapter::new_remote_default(MemorySecretStore::default());
        let coordinator = Arc::new(RemoteTrustCoordinator::new(
            vault,
            IrohIdentityKeyProvider,
            trust_store,
        ));
        let local_id = coordinator
            .ensure_local_identity()
            .expect("init local identity")
            .local_peer_id;
        let transport = Arc::new(IrohTransport::new(policy.clone()));
        let manager = RemoteManager::new(coordinator, transport, policy);
        (dir, manager, local_id)
    }

    async fn check_control_handshake(endpoint: &iroh::Endpoint, allowed: bool) {
        let peer = super::bind_loopback_endpoint(Vec::new()).await;
        let sockets = endpoint.bound_sockets();
        let port = sockets.iter().find(|addr| addr.is_ipv4()).unwrap().port();
        let address = std::net::SocketAddr::from(([127, 0, 0, 1], port));
        let target =
            iroh::EndpointAddr::from_parts(endpoint.id(), [iroh::TransportAddr::Ip(address)]);
        let accept = async { endpoint.accept().await.unwrap().await };
        let dial = peer.connect(target, CONTROL_ALPN);
        let (accepted, connected) =
            tokio::time::timeout(super::TIMEOUT, async { tokio::join!(accept, dial) })
                .await
                .unwrap();
        assert_eq!(accepted.is_ok(), allowed);
        assert_eq!(connected.is_ok(), allowed);
        peer.close().await;
    }

    #[tokio::test]
    async fn closing_host_ends_pending_accept_without_closing_shared_client() {
        use ingot_remote::IdentityKeyProvider;
        let relay = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let url =
            CustomRelayUrl::parse(&format!("https://{}", relay.local_addr().unwrap())).unwrap();
        let transport = IrohTransport::default().with_default_relay_url(url);
        let seed = IrohIdentityKeyProvider.generate_seed().unwrap();
        let mode = ConnectivityMode::Internet;
        let (host, client) = tokio::join!(
            transport.bind_host(&seed, mode, vec![CONTROL_ALPN.to_vec()]),
            transport.bind_client(&seed, mode)
        );
        let host = host.unwrap();
        let client = client.unwrap();
        assert_eq!(
            host.endpoint().bound_sockets(),
            client.endpoint().bound_sockets()
        );
        let mut waiting = host.accept();
        tokio::select! {
            biased;
            _ = &mut waiting => panic!("accept must wait for a connection"),
            _ = std::future::ready(()) => {}
        }
        host.close(super::TIMEOUT).await;
        assert!(tokio::time::timeout(super::TIMEOUT, waiting)
            .await
            .unwrap()
            .is_none());
        assert!(!client.endpoint().is_closed());
        client.close(super::TIMEOUT).await;
    }

    #[tokio::test]
    async fn default_relay_shares_registration_and_revokes_host_admission() {
        use ingot_remote::IdentityKeyProvider;
        let relay = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let url =
            CustomRelayUrl::parse(&format!("https://{}", relay.local_addr().unwrap())).unwrap();
        let transport = IrohTransport::default().with_default_relay_url(url);
        let seed = IrohIdentityKeyProvider.generate_seed().unwrap();
        let mode = ConnectivityMode::Internet;
        let client = transport.bind_client(&seed, mode).await.unwrap();
        let bind_host = || transport.bind_host(&seed, mode, vec![CONTROL_ALPN.to_vec()]);
        let host = bind_host().await.unwrap();
        assert_eq!(
            host.endpoint().bound_sockets(),
            client.endpoint().bound_sockets()
        );
        let timeout = ConnectivityPolicy::default().shutdown_timeout;
        host.close(timeout).await;
        assert!(!client.endpoint().is_closed());
        host.set_alpns(vec![CONTROL_ALPN.to_vec()]);
        check_control_handshake(client.endpoint(), false).await;
        let replacement = bind_host().await.unwrap();
        host.close(timeout).await;
        client.close(timeout).await;
        assert!(!replacement.endpoint().is_closed());
        check_control_handshake(replacement.endpoint(), true).await;
        replacement.close(timeout).await;
        assert!(client.endpoint().is_closed());
    }

    #[tokio::test]
    async fn custom_only_iroh_endpoint_configures_only_custom_relay_and_zero_n0_relays() {
        let policy = ConnectivityPolicy::loopback_only();
        assert!(!policy.internet_enabled);
        let transport = IrohTransport::new(policy);

        let dir = TempDirGuard::new("relay-only");
        let trust_store = TrustStore::new(RemoteTrustPaths::from_data_dir(dir.path()));
        let vault = IdentityVaultAdapter::new_remote_default(MemorySecretStore::default());
        let coordinator = RemoteTrustCoordinator::new(vault, IrohIdentityKeyProvider, trust_store);
        let identity = coordinator.ensure_local_identity().expect("local identity");

        let custom_url = CustomRelayUrl::parse("https://127.0.0.1:4443/relay").unwrap();
        let relay_policy = RelayPolicy::CustomOnly(custom_url);

        let host = transport
            .bind_host_with_relay(
                &identity.seed,
                ConnectivityMode::Internet,
                &relay_policy,
                vec![CONTROL_ALPN.to_vec()],
            )
            .await
            .expect("custom-only host binds");
        let client = transport
            .bind_client_with_relay(&identity.seed, ConnectivityMode::Internet, &relay_policy)
            .await
            .expect("custom-only client binds");
        assert_eq!(
            host.endpoint().bound_sockets(),
            client.endpoint().bound_sockets()
        );

        let host_relays: Vec<String> = host
            .endpoint()
            .addr()
            .relay_urls()
            .map(ToString::to_string)
            .collect();
        let client_relays: Vec<String> = client
            .endpoint()
            .addr()
            .relay_urls()
            .map(ToString::to_string)
            .collect();

        assert!(host_relays
            .iter()
            .all(|url| url == "https://127.0.0.1:4443/relay/"));
        assert!(client_relays
            .iter()
            .all(|url| url == "https://127.0.0.1:4443/relay/"));
        assert!(!host_relays
            .iter()
            .any(|url| url.contains("iroh.link") || url.contains("n0.computer")));
        assert!(!client_relays
            .iter()
            .any(|url| url.contains("iroh.link") || url.contains("n0.computer")));

        // PublicInternet remains strictly gated when `internet_enabled == false`.
        let gated_err = transport
            .bind_client_with_relay(
                &identity.seed,
                ConnectivityMode::Internet,
                &RelayPolicy::PublicInternet,
            )
            .await
            .expect_err("PublicInternet must remain gated");
        assert!(matches!(
            gated_err,
            ingot_remote::TransportError::ModeGated(ConnectivityMode::Internet)
        ));

        host.close(Duration::from_secs(2)).await;
        client.close(Duration::from_secs(2)).await;
    }

    #[tokio::test]
    async fn unavailable_or_bad_tls_custom_relay_fails_bounded_and_returns_to_lan_only() {
        // Bind a local TCP listener that immediately returns invalid TLS bytes to simulate
        // a certificate/TLS handshake failure or unavailable HTTPS relay.
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let relay_port = listener.local_addr().unwrap().port();
        let relay_connections = Arc::new(std::sync::atomic::AtomicUsize::new(0));
        let bad_relay_task = tokio::spawn({
            let relay_connections = relay_connections.clone();
            async move {
                while let Ok((mut stream, _)) = listener.accept().await {
                    relay_connections.fetch_add(1, Ordering::SeqCst);
                    let _ = stream.write_all(b"HTTP/1.1 502 Bad Gateway\r\n\r\n").await;
                    let _ = stream.shutdown().await;
                }
            }
        });

        let policy = ConnectivityPolicy {
            connect_timeout: Duration::from_millis(250),
            ..ConnectivityPolicy::loopback_only()
        };
        let (_dir_a, mgr_a, _peer_a) = build_manager("bad-relay-a", policy.clone());
        let (_dir_b, _mgr_b, peer_b) = build_manager("bad-relay-b", policy);

        let custom_url = CustomRelayUrl::parse(&format!("https://127.0.0.1:{relay_port}")).unwrap();
        mgr_a.set_custom_relay(custom_url.clone()).await.unwrap();
        let internet_snap = mgr_a
            .set_connectivity_mode(ConnectivityMode::Internet)
            .await
            .unwrap();
        assert_eq!(internet_snap.effective_mode, None);
        assert_eq!(
            internet_snap.relay_policy,
            RelayPolicy::CustomOnly(custom_url)
        );

        let host_snap = mgr_a.enable_host().await.unwrap();
        assert_eq!(host_snap.host_state, HostState::Listening);
        assert_eq!(host_snap.effective_mode, Some(ConnectivityMode::Internet));

        // Bounded dial with empty direct_addrs relies solely on the broken custom relay and
        // fails within bounded retries without falling back to public N0 relays.
        let cancel = CancelToken::new();
        let backoff = ReconnectBackoffConfig {
            initial_delay: Duration::from_millis(20),
            max_delay: Duration::from_millis(40),
            max_attempts: 1,
            jitter_ratio_bps: 0,
        };
        let dial_err = mgr_a
            .connect_peer_bounded(
                PeerDialTarget::new(peer_b, Vec::new()),
                RemoteProtocol::Control,
                backoff,
                &cancel,
                || 0,
            )
            .await
            .err()
            .expect("broken custom relay dial must fail cleanly");
        assert!(matches!(dial_err, RemoteError::Transport(_)));
        assert!(
            relay_connections.load(Ordering::SeqCst) >= 1,
            "iroh endpoint should have dialed the local custom relay URL"
        );

        // Clearing custom relay returns cleanly to LanOnly with zero relay URLs.
        let lan_snap = mgr_a.clear_custom_relay().await.unwrap();
        assert_eq!(lan_snap.requested_mode, ConnectivityMode::LanOnly);
        assert_eq!(lan_snap.effective_mode, Some(ConnectivityMode::LanOnly));
        assert_eq!(lan_snap.custom_relay_url, None);
        assert_eq!(lan_snap.relay_policy, RelayPolicy::Disabled);

        mgr_a.shutdown().await.unwrap();
        bad_relay_task.abort();
    }

    #[tokio::test]
    async fn public_internet_mode_keeps_memory_lookup_and_binds_non_empty_sockets() {
        use ingot_remote::{
            ConnectivityPolicy, IdentityKeyProvider, IrohIdentityKeyProvider, IrohTransport,
            PeerDialTarget, RemoteClientEndpoint, RemoteHostEndpoint, RemoteTransport,
        };

        let policy = ConnectivityPolicy {
            lan_scope: ingot_remote::LanBindScope::LoopbackOnly,
            ..ConnectivityPolicy::default()
        };
        let loopback_relay = CustomRelayUrl::parse("https://127.0.0.1:4443/").unwrap();
        let transport = IrohTransport::new(policy).with_default_relay_url(loopback_relay.clone());
        let host_seed = IrohIdentityKeyProvider.generate_seed().unwrap();
        let client_seed = IrohIdentityKeyProvider.generate_seed().unwrap();

        let host = transport
            .bind_host(
                &host_seed,
                ConnectivityMode::Internet,
                vec![ingot_remote::CONTROL_ALPN.to_vec()],
            )
            .await
            .unwrap();
        let client = transport
            .bind_client(&client_seed, ConnectivityMode::Internet)
            .await
            .unwrap();

        let direct_addrs = host.direct_addrs();
        assert!(!direct_addrs.is_empty());
        assert!(direct_addrs.iter().all(|addr| !addr.ip().is_unspecified()));
        assert!(!client.direct_addrs().is_empty());
        assert!(host
            .relay_urls()
            .iter()
            .all(|url| url.as_str() == loopback_relay.as_str()));
        assert!(client
            .relay_urls()
            .iter()
            .all(|url| url.as_str() == loopback_relay.as_str()));

        let deadline = Duration::from_secs(5);
        let target = PeerDialTarget::new(host.local_peer_id().clone(), direct_addrs);
        let accept = async {
            host.accept()
                .await
                .unwrap()
                .finish_handshake()
                .await
                .unwrap()
        };
        let dial = client.connect(target, ingot_remote::CONTROL_ALPN.to_vec(), deadline);
        let (incoming, outgoing) =
            tokio::time::timeout(deadline, async { tokio::join!(accept, dial) })
                .await
                .expect("public internet client should resolve host direct_addrs via MemoryLookup");
        let connection = outgoing.unwrap();
        assert_eq!(connection.remote_peer_id(), host.local_peer_id());
        assert_eq!(&incoming.remote_peer_id, client.local_peer_id());

        connection.close(0, b"public-memory-lookup-ok");
        client.close(Duration::from_secs(2)).await;
        host.close(Duration::from_secs(2)).await;
    }
}
