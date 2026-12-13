use std::collections::{BTreeMap, HashMap};
use std::net::SocketAddr;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use ingot_remote::identity::{IdentitySecretStore, IdentityVaultAdapter, IdentityVaultError};
use ingot_remote::{
    filter_addrs_for_scope, is_lan_or_loopback_ip, ActionCategory, ConnectivityMode,
    ConnectivityPolicy, ControlCapability, GrantLevel, HostCatalogSource, HostReadError,
    HostServerRecord, HostState, IrohIdentityKeyProvider, IrohTransport, LanBindScope,
    LanDiscoveryConfig, LocalTrustStorage, PairingAttemptSnapshot, PairingAttemptState,
    PeerDialTarget, PeerId, RemoteClientEndpoint, RemoteControlClient, RemoteError,
    RemoteHostEndpoint, RemoteManager, RemoteProtocol, RemoteServerStatus, RemoteTransport,
    RemoteTrustCoordinator, RemoteTrustPaths, ServerId, ServerMetrics, SupportedActions,
    TransportError, TrustStore,
};

const TEST_TIMEOUT: Duration = Duration::from_secs(8);
static DIR_SEQ: AtomicU64 = AtomicU64::new(0);

struct UniqueTempDir {
    path: PathBuf,
}

impl UniqueTempDir {
    fn new(label: &str) -> Self {
        let seq = DIR_SEQ.fetch_add(1, Ordering::Relaxed);
        let path = std::env::temp_dir().join(format!(
            "ingot-remote-lan-{label}-{}-{seq}",
            std::process::id()
        ));
        if path.exists() {
            let _ = std::fs::remove_dir_all(&path);
        }
        std::fs::create_dir_all(&path).expect("create isolated tempdir");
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

#[derive(Clone, Default)]
struct FixtureCatalog {
    servers: Arc<Mutex<BTreeMap<String, HostServerRecord>>>,
}

impl FixtureCatalog {
    fn insert(&self, id: &ServerId, display_name: &str) {
        self.servers.lock().expect("catalog lock").insert(
            id.as_str().to_owned(),
            HostServerRecord {
                server_id: id.clone(),
                display_name: display_name.to_owned(),
                lifecycle_state: RemoteServerStatus::Running,
                supported_actions: SupportedActions::all(),
            },
        );
    }
}

impl HostCatalogSource for FixtureCatalog {
    fn list_servers(
        &self,
    ) -> ingot_remote::BoxFuture<'_, Result<Vec<HostServerRecord>, HostReadError>> {
        let servers = self.servers.clone();
        Box::pin(async move {
            let guard = servers.lock().expect("catalog lock");
            Ok(guard.values().cloned().collect())
        })
    }

    fn get_server_summary(
        &self,
        server_id: &ServerId,
    ) -> ingot_remote::BoxFuture<'_, Result<HostServerRecord, HostReadError>> {
        let servers = self.servers.clone();
        let target = server_id.as_str().to_owned();
        Box::pin(async move {
            let guard = servers.lock().expect("catalog lock");
            guard.get(&target).cloned().ok_or(HostReadError::NotFound)
        })
    }

    fn get_server_metrics(
        &self,
        _server_id: &ServerId,
    ) -> ingot_remote::BoxFuture<'_, Result<ServerMetrics, HostReadError>> {
        Box::pin(async move { Err(HostReadError::Unavailable) })
    }
}

type TestManager =
    RemoteManager<MemorySecretStore, IrohIdentityKeyProvider, LocalTrustStorage, IrohTransport>;

fn build_loopback_manager(
    dir: &Path,
    vault: MemorySecretStore,
    catalog: Option<FixtureCatalog>,
    discovery_config: LanDiscoveryConfig,
) -> (TestManager, PeerId) {
    let trust_paths = RemoteTrustPaths::from_data_dir(dir);
    let trust_store = TrustStore::new(trust_paths);
    let adapter = IdentityVaultAdapter::new_remote_default(vault);
    let coordinator = Arc::new(RemoteTrustCoordinator::new(
        adapter,
        IrohIdentityKeyProvider,
        trust_store,
    ));
    let local_peer_id = coordinator
        .ensure_local_identity()
        .expect("init local identity")
        .local_peer_id;
    let policy = ConnectivityPolicy::loopback_only();
    let transport = Arc::new(IrohTransport::new(policy.clone()));
    let mut manager = RemoteManager::new(coordinator, transport, policy)
        .with_lan_discovery_config(discovery_config);
    if let Some(cat) = catalog {
        manager = manager.with_host_catalog(Arc::new(cat));
    }
    (manager, local_peer_id)
}

async fn wait_for_pairing(
    manager: &TestManager,
    attempt_id: &str,
    predicate: impl Fn(&PairingAttemptSnapshot) -> bool,
) -> PairingAttemptSnapshot {
    let mut rx = manager.subscribe_pairing();
    tokio::time::timeout(TEST_TIMEOUT, async {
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

#[tokio::test]
async fn full_restart_reconnects_via_lan_discovery_without_manual_address_injection() {
    let dir_alpha = UniqueTempDir::new("restart-alpha");
    let dir_gamma = UniqueTempDir::new("restart-gamma");
    let vault_alpha = MemorySecretStore::default();
    let vault_gamma = MemorySecretStore::default();
    let catalog_alpha = FixtureCatalog::default();
    let srv_1 = ServerId::new("survival-lan").unwrap();
    catalog_alpha.insert(&srv_1, "Survival LAN");

    // 1. Initial session: pair Alpha & Gamma and persist reachability.
    let (alpha_peer, gamma_peer, initial_alpha_addrs) = {
        let (alpha, alpha_id) = build_loopback_manager(
            dir_alpha.path(),
            vault_alpha.clone(),
            Some(catalog_alpha.clone()),
            LanDiscoveryConfig::disabled(),
        );
        let (gamma, gamma_id) = build_loopback_manager(
            dir_gamma.path(),
            vault_gamma.clone(),
            None,
            LanDiscoveryConfig::disabled(),
        );

        let started = alpha.begin_pairing().await.expect("alpha begins pairing");
        let attempt_id = started.snapshot.attempt_id.clone();

        gamma
            .join_pairing(&started.qr_payload)
            .await
            .expect("gamma joins alpha");
        wait_for_pairing(&alpha, &attempt_id, |s| {
            matches!(s.state, PairingAttemptState::Comparing { .. })
        })
        .await;

        alpha
            .confirm_pairing(&attempt_id)
            .await
            .expect("alpha confirms");
        gamma
            .confirm_pairing(&attempt_id)
            .await
            .expect("gamma confirms");

        wait_for_pairing(&alpha, &attempt_id, |s| {
            matches!(s.state, PairingAttemptState::Paired { .. })
        })
        .await;
        wait_for_pairing(&gamma, &attempt_id, |s| {
            matches!(s.state, PairingAttemptState::Paired { .. })
        })
        .await;

        alpha
            .set_grant(&gamma_id, srv_1.clone(), GrantLevel::View)
            .await
            .expect("grant view on srv_1");

        let alpha_snap = alpha.enable_host().await.expect("alpha hosts");
        assert!(!alpha_snap.local_listen_addrs.is_empty());

        // Verify Gamma persisted Alpha's initial direct addresses on pairing completion.
        let gamma_trust = gamma.load_trust_state().await.unwrap().state;
        let rec = gamma_trust
            .peers
            .get(&alpha_id)
            .expect("alpha in gamma trust");
        assert!(!rec.last_known_addrs.is_empty());
        assert!(rec.last_contact_unix_ms.is_some());

        alpha.shutdown().await.unwrap();
        gamma.shutdown().await.unwrap();
        (alpha_id, gamma_id, alpha_snap.local_listen_addrs)
    };

    // 2. Restart BOTH Alpha and Gamma on fresh ephemeral ports with ZERO set_peer_dial_hints calls.
    let alpha_disc_cfg = LanDiscoveryConfig::unicast(
        "127.0.0.1:0".parse().unwrap(),
        "127.0.0.1:0".parse().unwrap(),
    );
    let (alpha_restarted, alpha_id_restarted) = build_loopback_manager(
        dir_alpha.path(),
        vault_alpha,
        Some(catalog_alpha),
        alpha_disc_cfg,
    );
    assert_eq!(alpha_id_restarted, alpha_peer);

    let alpha_snap_2 = alpha_restarted
        .enable_host()
        .await
        .expect("restarted alpha listens");
    assert_eq!(alpha_snap_2.host_state, HostState::Listening);
    assert_eq!(alpha_snap_2.lan_scope, LanBindScope::LoopbackOnly);
    assert!(alpha_snap_2.lan_discovery_active);
    assert_ne!(alpha_snap_2.local_listen_addrs, initial_alpha_addrs);

    let alpha_disc_addr = alpha_restarted
        .lan_discovery_addr()
        .unwrap()
        .expect("alpha discovery socket bound");

    let gamma_disc_cfg = LanDiscoveryConfig {
        probe_timeout: Duration::from_millis(800),
        ..LanDiscoveryConfig::unicast("127.0.0.1:0".parse().unwrap(), alpha_disc_addr)
    };
    let (gamma_restarted, gamma_id_restarted) =
        build_loopback_manager(dir_gamma.path(), vault_gamma, None, gamma_disc_cfg);
    assert_eq!(gamma_id_restarted, gamma_peer);

    // Confirm zero manual dial hints were injected on restarted Gamma.
    assert!(gamma_restarted
        .peer_dial_hints(&alpha_peer)
        .unwrap()
        .is_empty());

    // Gamma discovers Alpha's NEW QUIC port via LanDiscoveryService (prioritized ahead of stale last_known_addrs).
    let resolved_addrs = gamma_restarted
        .discover_and_resolve_peer_addrs(&alpha_peer)
        .await
        .expect("discover and resolve alpha addrs");
    assert_eq!(resolved_addrs[0], alpha_snap_2.local_listen_addrs[0]);

    // Gamma connects, authenticates mTLS, refreshes persisted last_known_addrs, and lists Alpha's servers.
    let session = gamma_restarted
        .connect_peer(
            PeerDialTarget::new(alpha_peer.clone(), resolved_addrs),
            RemoteProtocol::Control,
        )
        .await
        .expect("gamma reconnects to alpha via discovered addrs");

    let client = RemoteControlClient::new(session.connection.as_ref());
    let caps = client
        .negotiate(vec![ControlCapability::Catalog.as_str().to_owned()])
        .await
        .expect("negotiate");
    assert!(!caps.supported_capabilities.is_empty());
    let page = client
        .list_servers(None, Some(20))
        .await
        .expect("list servers");
    assert_eq!(page.servers.len(), 1);
    assert_eq!(page.servers[0].server_id, srv_1);
    assert_eq!(page.servers[0].effective_grant, GrantLevel::View);
    let _ = ActionCategory::List;

    // Gamma's persisted last_known_addrs is now refreshed to Alpha's new port.
    let gamma_trust_after = gamma_restarted.load_trust_state().await.unwrap().state;
    let rec_after = gamma_trust_after.peers.get(&alpha_peer).unwrap();
    assert_eq!(rec_after.last_known_addrs, alpha_snap_2.local_listen_addrs);

    // Alpha's persisted last_known_addrs for Gamma is also refreshed on inbound connection.
    let alpha_trust_after = alpha_restarted.load_trust_state().await.unwrap().state;
    let gamma_rec_on_alpha = alpha_trust_after.peers.get(&gamma_peer).unwrap();
    assert!(!gamma_rec_on_alpha.last_known_addrs.is_empty());
    assert!(gamma_rec_on_alpha.last_contact_unix_ms.is_some());

    // Disabling host stops discovery responder immediately.
    let disabled_snap = alpha_restarted.disable_host().await.unwrap();
    assert!(!disabled_snap.lan_discovery_active);
    assert!(disabled_snap.local_listen_addrs.is_empty());

    alpha_restarted.shutdown().await.unwrap();
    gamma_restarted.shutdown().await.unwrap();
}

#[tokio::test]
async fn manual_recovery_addrs_reconnect_without_discovery_and_purge_on_revoke() {
    let dir_alpha = UniqueTempDir::new("manual-alpha");
    let dir_gamma = UniqueTempDir::new("manual-gamma");
    let vault_alpha = MemorySecretStore::default();
    let vault_gamma = MemorySecretStore::default();
    let catalog_alpha = FixtureCatalog::default();
    let srv_1 = ServerId::new("manual-srv").unwrap();
    catalog_alpha.insert(&srv_1, "Manual Server");

    let (alpha_peer, _gamma_peer) = {
        let (alpha, alpha_id) = build_loopback_manager(
            dir_alpha.path(),
            vault_alpha.clone(),
            Some(catalog_alpha.clone()),
            LanDiscoveryConfig::disabled(),
        );
        let (gamma, gamma_id) = build_loopback_manager(
            dir_gamma.path(),
            vault_gamma.clone(),
            None,
            LanDiscoveryConfig::disabled(),
        );

        let started = alpha.begin_pairing().await.unwrap();
        let attempt_id = started.snapshot.attempt_id.clone();
        gamma.join_pairing(&started.qr_payload).await.unwrap();
        wait_for_pairing(&alpha, &attempt_id, |s| {
            matches!(s.state, PairingAttemptState::Comparing { .. })
        })
        .await;
        alpha.confirm_pairing(&attempt_id).await.unwrap();
        gamma.confirm_pairing(&attempt_id).await.unwrap();
        wait_for_pairing(&alpha, &attempt_id, |s| {
            matches!(s.state, PairingAttemptState::Paired { .. })
        })
        .await;
        wait_for_pairing(&gamma, &attempt_id, |s| {
            matches!(s.state, PairingAttemptState::Paired { .. })
        })
        .await;

        alpha
            .set_grant(&gamma_id, srv_1.clone(), GrantLevel::View)
            .await
            .unwrap();
        alpha.shutdown().await.unwrap();
        gamma.shutdown().await.unwrap();
        (alpha_id, gamma_id)
    };

    // Restart Alpha on a brand-new port with discovery disabled.
    let (alpha_2, _) = build_loopback_manager(
        dir_alpha.path(),
        vault_alpha,
        Some(catalog_alpha),
        LanDiscoveryConfig::disabled(),
    );
    let alpha_2_snap = alpha_2.enable_host().await.unwrap();
    assert!(!alpha_2_snap.lan_discovery_active);
    let recovery_addrs = alpha_2_snap.local_listen_addrs.clone();

    // Configure manual recovery addresses on Gamma, then restart Gamma to verify disk persistence.
    {
        let (gamma_tmp, _) = build_loopback_manager(
            dir_gamma.path(),
            vault_gamma.clone(),
            None,
            LanDiscoveryConfig::disabled(),
        );
        let updated = gamma_tmp
            .set_peer_manual_addrs(&alpha_peer, recovery_addrs.clone())
            .await
            .expect("persist manual recovery addrs");
        assert_eq!(updated.manual_addrs, recovery_addrs);
        assert_eq!(
            gamma_tmp.peer_dial_hints(&alpha_peer).unwrap()[0],
            recovery_addrs[0]
        );
        gamma_tmp.shutdown().await.unwrap();
    }

    let (gamma_2, _) = build_loopback_manager(
        dir_gamma.path(),
        vault_gamma,
        None,
        LanDiscoveryConfig::disabled(),
    );
    let resolved = gamma_2
        .discover_and_resolve_peer_addrs(&alpha_peer)
        .await
        .expect("resolve persisted manual addrs");
    assert_eq!(resolved[0], recovery_addrs[0]);

    let session = gamma_2
        .connect_peer(
            PeerDialTarget::new(alpha_peer.clone(), resolved),
            RemoteProtocol::Control,
        )
        .await
        .expect("reconnect via persisted manual recovery addrs");
    let client = RemoteControlClient::new(session.connection.as_ref());
    let page = client
        .list_servers(None, Some(10))
        .await
        .expect("list servers via manual recovery");
    assert_eq!(page.servers.len(), 1);
    assert_eq!(page.servers[0].server_id, srv_1);

    // Revoking peer purges manual_addrs, last_known_addrs, in-memory hints, and discovery cache.
    gamma_2.revoke_peer(&alpha_peer).await.unwrap();
    assert!(gamma_2.peer_dial_hints(&alpha_peer).unwrap().is_empty());
    assert!(gamma_2
        .resolve_peer_dial_hints(&alpha_peer)
        .await
        .unwrap()
        .is_empty());
    let trust_after_revoke = gamma_2.load_trust_state().await.unwrap().state;
    assert!(!trust_after_revoke.peers.contains_key(&alpha_peer));

    alpha_2.shutdown().await.unwrap();
    gamma_2.shutdown().await.unwrap();
}

#[tokio::test]
async fn lan_only_enforces_scope_isolation_and_rejects_public_wan_dial_targets() {
    let default_policy = ConnectivityPolicy::default();
    assert!(default_policy.internet_enabled);
    assert!(default_policy.android_hosting_enabled);
    assert_eq!(default_policy.lan_scope, LanBindScope::LocalInterfaces);
    assert!(default_policy
        .validate_host_mode(ConnectivityMode::LanOnly)
        .is_ok());
    assert_eq!(ConnectivityMode::default(), ConnectivityMode::LanOnly);
    for result in [
        default_policy.validate_client_connectivity(ConnectivityMode::Internet, None),
        default_policy.validate_host_connectivity(ConnectivityMode::Internet, None),
    ] {
        assert_eq!(result.unwrap(), ingot_remote::RelayPolicy::PublicInternet);
    }
    let relay = "https://relay.example.org".parse().unwrap();
    for result in [
        default_policy.validate_client_connectivity(ConnectivityMode::Internet, Some(&relay)),
        default_policy.validate_host_connectivity(ConnectivityMode::Internet, Some(&relay)),
    ] {
        assert_eq!(result.unwrap().custom_relay_url(), Some(&relay));
    }

    for policy in [
        ConnectivityPolicy::loopback_only(),
        ConnectivityPolicy {
            lan_scope: LanBindScope::LocalInterfaces,
            ..ConnectivityPolicy::default()
        },
    ] {
        let dir = UniqueTempDir::new(&format!("isolation-{:?}", policy.lan_scope));
        let trust_store = TrustStore::new(RemoteTrustPaths::from_data_dir(dir.path()));
        let vault = IdentityVaultAdapter::new_remote_default(MemorySecretStore::default());
        let coord = RemoteTrustCoordinator::new(vault, IrohIdentityKeyProvider, trust_store);
        let identity = coord.ensure_local_identity().unwrap();

        let transport = IrohTransport::new(policy.clone());
        let host = transport
            .bind_host(&identity.seed, ConnectivityMode::LanOnly, Vec::new())
            .await
            .expect("host binds in LanOnly");
        let client = transport
            .bind_client(&identity.seed, ConnectivityMode::LanOnly)
            .await
            .expect("client binds in LanOnly");

        assert!(host.relay_urls().is_empty(), "zero relays in LanOnly");
        assert!(client.relay_urls().is_empty(), "zero relays in LanOnly");

        let host_addrs = host.direct_addrs();
        assert!(!host_addrs.is_empty());
        assert_eq!(
            filter_addrs_for_scope(&host_addrs, policy.lan_scope),
            host_addrs
        );
        for addr in &host_addrs {
            match policy.lan_scope {
                LanBindScope::LoopbackOnly => assert!(addr.ip().is_loopback()),
                LanBindScope::LocalInterfaces => assert!(is_lan_or_loopback_ip(addr.ip())),
            }
        }

        // Public WAN targets must be rejected before touching the network.
        let dummy_peer = PeerId::new("ab".repeat(32)).unwrap();
        for wan_raw in ["8.8.8.8:443", "1.1.1.1:443"] {
            let wan_addr: SocketAddr = wan_raw.parse().unwrap();
            let err = client
                .connect(
                    PeerDialTarget::new(dummy_peer.clone(), vec![wan_addr]),
                    ingot_remote::CONTROL_ALPN.to_vec(),
                    Duration::from_secs(2),
                )
                .await
                .err()
                .expect("public WAN dial target must be rejected in LanOnly");
            assert!(
                matches!(err, TransportError::DisallowedLanAddress(rejected) if rejected == wan_addr),
                "unexpected error for {wan_raw}: {err:?}"
            );
        }

        host.close(Duration::from_secs(2)).await;
        client.close(Duration::from_secs(2)).await;
    }

    let _ = RemoteError::LockPoisoned;
}
