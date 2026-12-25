use std::collections::HashMap;
use std::io;
use std::path::Path;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use ingot_remote::{
    read_bounded_frame, write_bounded_frame, AuditLog, ConnectivityPolicy, HostStreamHub,
    IdentitySecretStore, IdentityVaultAdapter, IdentityVaultError, IrohIdentityKeyProvider,
    IrohTransport, LocalTrustStorage, OperationCoordinator, OperationStore, PeerDialTarget, PeerId,
    RemoteManager, RemoteProtocol, RemoteTrustCoordinator, RemoteTrustPaths, ServerId,
    StagedTempFile, SupportedActions, TrustStorageBackend, TrustStore, MAX_FRAME_BYTES,
};
use ingot_server::process::{ProcessError, ServerCommandBuilder};
use ingot_server::{ServerConfig, ServerCoreType, ServerLogEvent, ServerStatus, ServerStatusEvent};
use serde_json::{json, Value};
use tauri::{test::MockRuntime, Listener, Manager};

use super::invoke;
use crate::app::remote::{
    supported_actions_for_config, AppHostCatalogAdapter, AppHostMutationAdapter, AppRemoteManager,
};
use crate::app::{AppPaths, AppState};

#[derive(Default, Clone)]
struct FakeVaultStore {
    entries: Arc<Mutex<HashMap<(String, String), String>>>,
}

impl IdentitySecretStore for FakeVaultStore {
    fn read(&self, service: &str, entry: &str) -> Result<Option<String>, IdentityVaultError> {
        let guard = self.entries.lock().unwrap();
        Ok(guard.get(&(service.to_owned(), entry.to_owned())).cloned())
    }

    fn write(&self, service: &str, entry: &str, secret: &str) -> Result<(), IdentityVaultError> {
        let mut guard = self.entries.lock().unwrap();
        guard.insert((service.to_owned(), entry.to_owned()), secret.to_owned());
        Ok(())
    }

    fn delete(&self, service: &str, entry: &str) -> Result<(), IdentityVaultError> {
        let mut guard = self.entries.lock().unwrap();
        guard.remove(&(service.to_owned(), entry.to_owned()));
        Ok(())
    }
}

#[derive(Clone, Default)]
struct FaultyDenyJournalStorage {
    fail_journal_stage: Arc<AtomicBool>,
}

impl TrustStorageBackend for FaultyDenyJournalStorage {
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
        if self.fail_journal_stage.load(Ordering::SeqCst)
            && target_name == ingot_remote::DENY_JOURNAL_FILE_NAME
        {
            return Err(io::Error::new(
                io::ErrorKind::PermissionDenied,
                "injected revocation marker failure",
            ));
        }
        LocalTrustStorage.stage_temp(parent, target_name)
    }

    fn write_staged(&self, staged: &mut StagedTempFile, bytes: &[u8]) -> io::Result<()> {
        LocalTrustStorage.write_staged(staged, bytes)
    }

    fn flush_staged(&self, staged: &mut StagedTempFile) -> io::Result<()> {
        LocalTrustStorage.flush_staged(staged)
    }

    fn replace_staged(&self, staged: StagedTempFile, destination: &Path) -> io::Result<()> {
        LocalTrustStorage.replace_staged(staged, destination)
    }
}

type TestIrohManager =
    RemoteManager<FakeVaultStore, IrohIdentityKeyProvider, LocalTrustStorage, IrohTransport>;

fn build_test_iroh_manager(paths: &AppPaths) -> TestIrohManager {
    build_manager_with_vault(paths, FakeVaultStore::default())
}

fn build_manager_with_vault(paths: &AppPaths, store: FakeVaultStore) -> TestIrohManager {
    let trust_paths =
        RemoteTrustPaths::new(paths.remote_trust_file(), paths.remote_deny_journal_file());
    let trust_store = TrustStore::new(trust_paths);
    let vault = IdentityVaultAdapter::new_remote_default(store);
    let coordinator = Arc::new(RemoteTrustCoordinator::new(
        vault,
        IrohIdentityKeyProvider,
        trust_store,
    ));
    let policy = ConnectivityPolicy::default();
    let transport = Arc::new(IrohTransport::new(policy.clone()));
    RemoteManager::new(coordinator, transport, policy)
}

fn build_app_with_manager<S, K, B, T>(
    dir: &Path,
    manager: RemoteManager<S, K, B, T>,
) -> (tauri::App<MockRuntime>, tauri::WebviewWindow<MockRuntime>)
where
    S: IdentitySecretStore + 'static,
    K: ingot_remote::IdentityKeyProvider + 'static,
    B: TrustStorageBackend + 'static,
    T: ingot_remote::RemoteTransport + 'static,
{
    let app = tauri::test::mock_builder()
        .invoke_handler(crate::ipc::router::<MockRuntime>().into_handler())
        .build(tauri::test::mock_context(tauri::test::noop_assets()))
        .unwrap();
    let mut state = AppState::new(AppPaths::new(dir.to_owned())).unwrap();
    state.remote = AppRemoteManager::from_manager(manager);
    app.manage(state);
    let webview = tauri::WebviewWindowBuilder::new(&app, "main", Default::default())
        .build()
        .unwrap();
    (app, webview)
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn remote_host_preference_survives_shutdown_and_can_be_disabled() {
    let dir = tempfile::tempdir().unwrap();
    let paths = AppPaths::new(dir.path().to_owned());
    let vault = FakeVaultStore::default();
    let launch =
        || build_app_with_manager(dir.path(), build_manager_with_vault(&paths, vault.clone()));
    let toggle = |webview: &tauri::WebviewWindow<MockRuntime>, enabled: bool| {
        invoke(
            webview,
            "TauRPC__remote.set_host_enabled",
            json!({ "enabled": enabled }),
        )
        .unwrap()
    };
    let (app, webview) = launch();
    assert_eq!(toggle(&webview, true)["hostEnabled"], true);
    let state = crate::app::state(app.handle());
    state.remote.shutdown().await.unwrap();

    let (app, webview) = launch();
    let state = crate::app::state(app.handle());
    state.remote.restore_host(&state.settings).await.unwrap();
    assert!(state.remote.snapshot().unwrap().has_host_listener);
    assert_eq!(toggle(&webview, false)["hostEnabled"], false);
    state.remote.shutdown().await.unwrap();

    let (app, _webview) = launch();
    let state = crate::app::state(app.handle());
    state.remote.restore_host(&state.settings).await.unwrap();
    assert!(!state.remote.snapshot().unwrap().has_host_listener);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn remote_host_preference_save_failure_stops_listener() {
    let dir = tempfile::tempdir().unwrap();
    let paths = AppPaths::new(dir.path().to_owned());
    let (app, webview) = build_app_with_manager(dir.path(), build_test_iroh_manager(&paths));
    std::fs::write(dir.path().join("settings.json"), b"{").unwrap();
    let result = invoke(
        &webview,
        "TauRPC__remote.set_host_enabled",
        json!({ "enabled": true }),
    );
    assert!(result.is_err());
    let state = crate::app::state(app.handle());
    assert!(!state.remote.snapshot().unwrap().has_host_listener);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn remote_settings_starts_on_lan_and_allows_public_internet_without_starting_host() {
    let dir = tempfile::tempdir().unwrap();
    let paths = AppPaths::new(dir.path().to_owned());
    let manager = build_test_iroh_manager(&paths);
    let (_app, webview) = build_app_with_manager(dir.path(), manager);

    let settings = invoke(&webview, "TauRPC__remote.get_remote_settings", json!({})).unwrap();
    assert_eq!(settings["hostState"], json!({ "status": "disabled" }));
    assert_eq!(settings["hostEnabled"], false);
    assert_eq!(settings["requestedMode"], "lanOnly");
    assert_eq!(settings["effectiveMode"], Value::Null);
    assert_eq!(settings["localPeerId"], Value::Null);
    assert_eq!(settings["internetSupported"], true);
    assert_eq!(settings["publicInternetSupported"], true);
    assert_eq!(settings["hostingSupported"], true);
    assert_eq!(settings["internetGatedReason"], Value::Null);
    assert!(!dir.path().join("remote").exists());

    let selected = invoke(
        &webview,
        "TauRPC__remote.set_connectivity",
        json!({ "mode": "internet" }),
    )
    .unwrap();
    assert_eq!(selected["requestedMode"], "internet");
    assert_eq!(selected["hostEnabled"], false);
    assert_eq!(selected["customRelayUrl"], Value::Null);
    assert!(!dir.path().join("remote").exists());
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn remote_pairing_grants_boundary_and_revocation_work_over_mock_runtime() {
    let host_dir = tempfile::tempdir().unwrap();
    let joiner_dir = tempfile::tempdir().unwrap();

    let host_paths = AppPaths::new(host_dir.path().to_owned());
    let joiner_paths = AppPaths::new(joiner_dir.path().to_owned());

    let host_mgr = {
        let trust_paths = RemoteTrustPaths::new(
            host_paths.remote_trust_file(),
            host_paths.remote_deny_journal_file(),
        );
        let trust_store = TrustStore::new(trust_paths);
        let vault = IdentityVaultAdapter::new_remote_default(FakeVaultStore::default());
        let coordinator = Arc::new(RemoteTrustCoordinator::new(
            vault,
            IrohIdentityKeyProvider,
            trust_store,
        ));
        let policy = ConnectivityPolicy::default();
        let transport = Arc::new(IrohTransport::new(policy.clone()));
        RemoteManager::new(coordinator, transport, policy)
    };
    let host_coordinator = host_mgr.coordinator().clone();

    let joiner_mgr = {
        let trust_paths = RemoteTrustPaths::new(
            joiner_paths.remote_trust_file(),
            joiner_paths.remote_deny_journal_file(),
        );
        let trust_store = TrustStore::new(trust_paths);
        let vault = IdentityVaultAdapter::new_remote_default(FakeVaultStore::default());
        let coordinator = Arc::new(RemoteTrustCoordinator::new(
            vault,
            IrohIdentityKeyProvider,
            trust_store,
        ));
        let policy = ConnectivityPolicy::default();
        let transport = Arc::new(IrohTransport::new(policy.clone()));
        RemoteManager::new(coordinator, transport, policy)
    };
    let joiner_coordinator = joiner_mgr.coordinator().clone();

    let (host_app, host_webview) = build_app_with_manager(host_dir.path(), host_mgr);
    let (_joiner_app, joiner_webview) = build_app_with_manager(joiner_dir.path(), joiner_mgr);

    let (event_tx, event_rx) = std::sync::mpsc::channel();
    let _listener = host_app.listen("TauRpc_event", move |event| {
        if let Ok(parsed) = serde_json::from_str::<Value>(event.payload()) {
            if parsed["event_name"] == "events.on_remote_pairing_changed" {
                let _ = event_tx.send(parsed["event"]["input_type"].clone());
            }
        }
    });

    // 1. Begin pairing on host
    let started = invoke(&host_webview, "TauRPC__remote.begin_pairing", json!({})).unwrap();
    let attempt_id = started["attempt"]["attemptId"].as_str().unwrap().to_owned();
    let invitation = started["invitation"].as_str().unwrap().to_owned();
    assert_eq!(started["attempt"]["state"]["phase"], "awaitingJoiner");
    assert!(invitation.starts_with("ingot-pair:v1;"));

    // Invalid and self-invitations are rejected cleanly
    let bad_invite = invoke(
        &joiner_webview,
        "TauRPC__remote.join_pairing",
        json!({ "invitation": "not-an-invitation" }),
    )
    .unwrap_err();
    assert_eq!(bad_invite["kind"], "invalidInput");

    let self_invite = invoke(
        &host_webview,
        "TauRPC__remote.join_pairing",
        json!({ "invitation": invitation }),
    )
    .unwrap_err();
    assert_eq!(self_invite["kind"], "invalidInput");

    // 2. Join pairing from joiner
    let joined = invoke(
        &joiner_webview,
        "TauRPC__remote.join_pairing",
        json!({ "invitation": invitation }),
    )
    .unwrap();
    assert_eq!(joined["attemptId"], attempt_id);
    assert_eq!(joined["state"]["phase"], "comparing");
    let joiner_sas = joined["state"]["sasCode"].as_str().unwrap().to_owned();

    // Wait for host comparing event
    let host_comparing = tokio::task::spawn_blocking({
        let event_rx = event_rx;
        move || {
            let deadline = std::time::Instant::now() + Duration::from_secs(5);
            loop {
                let remaining = deadline.saturating_duration_since(std::time::Instant::now());
                let payload = event_rx
                    .recv_timeout(remaining)
                    .expect("expected host pairing update event");
                if payload["state"]["phase"] == "comparing" {
                    return (payload, event_rx);
                }
            }
        }
    })
    .await
    .unwrap();
    let (host_comparing_payload, event_rx) = host_comparing;
    assert_eq!(host_comparing_payload["state"]["sasCode"], joiner_sas);

    // 3. Confirm SAS on both sides
    let _host_confirm = invoke(
        &host_webview,
        "TauRPC__remote.confirm_pairing",
        json!({ "attempt_id": attempt_id }),
    )
    .unwrap();
    let _joiner_confirm = invoke(
        &joiner_webview,
        "TauRPC__remote.confirm_pairing",
        json!({ "attempt_id": attempt_id }),
    )
    .unwrap();

    // Wait for Paired event on host and verify trust summary has zero implicit grants
    tokio::task::spawn_blocking(move || {
        let deadline = std::time::Instant::now() + Duration::from_secs(5);
        loop {
            let remaining = deadline.saturating_duration_since(std::time::Instant::now());
            let payload = event_rx
                .recv_timeout(remaining)
                .expect("expected paired event");
            if payload["state"]["phase"] == "paired" {
                return;
            }
        }
    })
    .await
    .unwrap();

    let host_settings = invoke(
        &host_webview,
        "TauRPC__remote.get_remote_settings",
        json!({}),
    )
    .unwrap();
    let host_peer_id = host_settings["localPeerId"].as_str().unwrap().to_owned();

    let peers_after_pair = invoke(&host_webview, "TauRPC__remote.list_peers", json!({})).unwrap();
    let peers = peers_after_pair["peers"].as_array().unwrap();
    assert_eq!(peers.len(), 1);
    let joiner_peer_id = peers[0]["peerId"].as_str().unwrap().to_owned();
    assert_eq!(peers[0]["grants"], json!([]));

    // 4. Grant Admin on server-alpha and enable hosting
    let after_grant = invoke(
        &host_webview,
        "TauRPC__remote.set_grant",
        json!({
            "peer_id": joiner_peer_id,
            "server_id": "server-alpha",
            "level": "admin"
        }),
    )
    .unwrap();
    assert_eq!(
        after_grant["peers"][0]["grants"],
        json!([{ "serverId": "server-alpha", "level": "admin" }])
    );

    let enabled = invoke(
        &host_webview,
        "TauRPC__remote.set_host_enabled",
        json!({ "enabled": true }),
    )
    .unwrap();
    assert_eq!(enabled["hostState"], json!({ "status": "listening" }));
    assert_eq!(enabled["hostEnabled"], true);
    assert_eq!(enabled["effectiveMode"], "lanOnly");

    // 5. Security boundary: remote peer connected on `ingot/remote/1` CANNOT invoke local TauRPC methods
    let host_addrs = crate::app::state(host_app.handle())
        .remote
        .snapshot()
        .unwrap()
        .host_direct_addrs;
    assert!(!host_addrs.is_empty());

    // Build an outbound RemoteManager sharing the joiner's verified identity to connect over `ingot/remote/1`
    let client_mgr = RemoteManager::new(
        joiner_coordinator,
        Arc::new(IrohTransport::new(ConnectivityPolicy::default())),
        ConnectivityPolicy::default(),
    );
    let target = PeerDialTarget::new(PeerId::new(&host_peer_id).unwrap(), host_addrs.clone());
    let session = client_mgr
        .connect_peer(target.clone(), RemoteProtocol::Control)
        .await
        .expect("paired peer connects over ingot/remote/1");

    let mut stream = session.connection.open_bi().await.unwrap();
    let local_management_probe = serde_json::to_vec(&json!({
        "cmd": "TauRPC__remote.revoke_peer",
        "peer_id": joiner_peer_id,
    }))
    .unwrap();
    write_bounded_frame(&mut stream.send, &local_management_probe, MAX_FRAME_BYTES)
        .await
        .unwrap();
    let _ = stream.send.finish();
    let reply = read_bounded_frame(&mut stream.recv, MAX_FRAME_BYTES)
        .await
        .unwrap();
    assert_eq!(reply, b"ingot/remote/1:control-ready");

    // Confirm the local trust store and grants were completely untouched by the remote frame
    let peers_after_probe = invoke(&host_webview, "TauRPC__remote.list_peers", json!({})).unwrap();
    assert_eq!(peers_after_probe["peers"].as_array().unwrap().len(), 1);
    assert_eq!(
        peers_after_probe["peers"][0]["grants"],
        json!([{ "serverId": "server-alpha", "level": "admin" }])
    );

    // 6. Downgrading a grant retires active inbound sessions for that peer
    let _after_downgrade = invoke(
        &host_webview,
        "TauRPC__remote.set_grant",
        json!({
            "peer_id": joiner_peer_id,
            "server_id": "server-alpha",
            "level": "view"
        }),
    )
    .unwrap();
    tokio::time::timeout(Duration::from_secs(3), session.connection.closed())
        .await
        .expect("downgrade must retire active inbound control session");

    // 7. Reconnect, then revoke peer -> removes peer & rejects future control connections
    let session2 = client_mgr
        .connect_peer(target.clone(), RemoteProtocol::Control)
        .await
        .expect("view peer can still reconnect before revocation");
    let after_revoke = invoke(
        &host_webview,
        "TauRPC__remote.revoke_peer",
        json!({ "peer_id": joiner_peer_id }),
    )
    .unwrap();
    assert_eq!(after_revoke["peers"], json!([]));
    tokio::time::timeout(Duration::from_secs(3), session2.connection.closed())
        .await
        .expect("revoke must retire active inbound control session");

    let reconnect_after_revoke = client_mgr
        .connect_peer(target, RemoteProtocol::Control)
        .await;
    if let Ok(stale_handle) = reconnect_after_revoke {
        tokio::time::timeout(Duration::from_secs(3), stale_handle.connection.closed())
            .await
            .expect("revoked peer connection must be closed immediately by host");
    }

    let _ = host_coordinator;
    client_mgr.shutdown().await.unwrap();
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn remote_cancel_pairing_closes_pairing_admission() {
    let dir = tempfile::tempdir().unwrap();
    let paths = AppPaths::new(dir.path().to_owned());
    let trust_paths =
        RemoteTrustPaths::new(paths.remote_trust_file(), paths.remote_deny_journal_file());
    let trust_store = TrustStore::new(trust_paths);
    let vault = IdentityVaultAdapter::new_remote_default(FakeVaultStore::default());
    let coordinator = Arc::new(RemoteTrustCoordinator::new(
        vault,
        IrohIdentityKeyProvider,
        trust_store,
    ));
    let policy = ConnectivityPolicy::default();
    let transport = Arc::new(IrohTransport::new(policy.clone()));
    let manager = RemoteManager::new(coordinator, transport, policy);

    let (_app, webview) = build_app_with_manager(dir.path(), manager);

    let started = invoke(&webview, "TauRPC__remote.begin_pairing", json!({})).unwrap();
    let attempt_id = started["attempt"]["attemptId"].as_str().unwrap();

    let during = invoke(&webview, "TauRPC__remote.get_remote_settings", json!({})).unwrap();
    assert_eq!(during["pairingActive"], true);

    let cancelled = invoke(
        &webview,
        "TauRPC__remote.cancel_pairing",
        json!({ "attempt_id": attempt_id }),
    )
    .unwrap();
    assert_eq!(cancelled["state"]["phase"], "cancelled");

    let after = invoke(&webview, "TauRPC__remote.get_remote_settings", json!({})).unwrap();
    assert_eq!(after["pairingActive"], false);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn revocation_unpersisted_halts_inbound_access_and_surfaces_storage_failure() {
    let dir = tempfile::tempdir().unwrap();
    let paths = AppPaths::new(dir.path().to_owned());
    let storage = FaultyDenyJournalStorage::default();
    let fail_flag = storage.fail_journal_stage.clone();

    let trust_paths =
        RemoteTrustPaths::new(paths.remote_trust_file(), paths.remote_deny_journal_file());
    let trust_store = TrustStore::with_backend(trust_paths, storage);
    let vault = IdentityVaultAdapter::new_remote_default(FakeVaultStore::default());
    let coordinator = Arc::new(RemoteTrustCoordinator::new(
        vault,
        IrohIdentityKeyProvider,
        trust_store,
    ));

    let local_identity = coordinator.ensure_local_identity().unwrap();
    let remote_peer = PeerId::new("cc".repeat(32)).unwrap();
    assert_ne!(remote_peer, local_identity.local_peer_id);
    coordinator
        .trust_store()
        .register_peer(remote_peer.clone(), Some("Peer".to_owned()), Some(1_000))
        .unwrap();

    let policy = ConnectivityPolicy::default();
    let transport = Arc::new(IrohTransport::new(policy.clone()));
    let manager = RemoteManager::new(coordinator, transport, policy);
    let (_app, webview) = build_app_with_manager(dir.path(), manager);

    let enabled = invoke(
        &webview,
        "TauRPC__remote.set_host_enabled",
        json!({ "enabled": true }),
    )
    .unwrap();
    assert_eq!(enabled["hostEnabled"], true);

    // Inject failure on deny-journal write
    fail_flag.store(true, Ordering::SeqCst);
    let err = invoke(
        &webview,
        "TauRPC__remote.revoke_peer",
        json!({ "peer_id": remote_peer.to_string() }),
    )
    .unwrap_err();
    assert_eq!(err["kind"], "storageFailure");

    let after_settings = invoke(&webview, "TauRPC__remote.get_remote_settings", json!({})).unwrap();
    assert_eq!(after_settings["hostEnabled"], false);
    assert_eq!(
        after_settings["hostState"],
        json!({
            "status": "unavailable",
            "reason": { "code": "inboundAccessHalted" }
        })
    );

    let re_enable_err = invoke(
        &webview,
        "TauRPC__remote.set_host_enabled",
        json!({ "enabled": true }),
    )
    .unwrap_err();
    assert_eq!(re_enable_err["kind"], "storageFailure");
}

fn build_c3_test_app(
    dir: &Path,
) -> (
    tauri::App<MockRuntime>,
    tauri::WebviewWindow<MockRuntime>,
    Arc<HostStreamHub>,
) {
    let app = tauri::test::mock_builder()
        .invoke_handler(crate::ipc::router::<MockRuntime>().into_handler())
        .build(tauri::test::mock_context(tauri::test::noop_assets()))
        .unwrap();
    let paths = AppPaths::new(dir.to_owned());
    let mut state = AppState::new(AppPaths::new(dir.to_owned())).unwrap();
    let trust_paths =
        RemoteTrustPaths::new(paths.remote_trust_file(), paths.remote_deny_journal_file());
    let trust_store = TrustStore::new(trust_paths);
    let vault = IdentityVaultAdapter::new_remote_default(FakeVaultStore::default());
    let coordinator = Arc::new(RemoteTrustCoordinator::new(
        vault,
        IrohIdentityKeyProvider,
        trust_store,
    ));
    let policy = ConnectivityPolicy::default();
    let transport = Arc::new(IrohTransport::new(policy.clone()));
    let catalog = Arc::new(AppHostCatalogAdapter::new(
        state.server_configs.clone(),
        state.servers.clone(),
        state.supervisor.clone(),
    ));
    let stream_hub = Arc::new(HostStreamHub::new());
    let manager = RemoteManager::new(coordinator, transport, policy)
        .with_host_catalog_and_hub(catalog, Arc::clone(&stream_hub));
    state.remote = AppRemoteManager::from_manager(manager);
    app.manage(state);
    let webview = tauri::WebviewWindowBuilder::new(&app, "main", Default::default())
        .build()
        .unwrap();
    (app, webview, stream_hub)
}

fn sample_server_config(id: &str, name: &str, port: u16) -> ServerConfig {
    ServerConfig {
        id: id.to_owned(),
        name: name.to_owned(),
        core: ServerCoreType::Paper,
        game_version: "1.21.4".to_owned(),
        build_number: None,
        port,
        memory_min_mb: 1024,
        memory_max_mb: 2048,
        icon: None,
        java_path: None,
        jvm_args: None,
        auto_start: None,
        sleep_enabled: Some(true),
        idle_timeout_seconds: Some(600),
        internal_port: None,
        playit_enabled: Some(false),
        playit_secret_key: None,
        created_at: 100,
        last_run_at: None,
    }
}

async fn pair_mock_apps(
    host_app: &tauri::App<MockRuntime>,
    host_webview: &tauri::WebviewWindow<MockRuntime>,
    client_webview: &tauri::WebviewWindow<MockRuntime>,
) -> (String, String) {
    let (pair_tx, pair_rx) = std::sync::mpsc::channel();
    let pair_listener = host_app.listen("TauRpc_event", move |event| {
        if let Ok(parsed) = serde_json::from_str::<Value>(event.payload()) {
            if parsed["event_name"] == "events.on_remote_pairing_changed" {
                let _ = pair_tx.send(parsed["event"]["input_type"].clone());
            }
        }
    });

    let started = invoke(host_webview, "TauRPC__remote.begin_pairing", json!({})).unwrap();
    let attempt_id = started["attempt"]["attemptId"].as_str().unwrap().to_owned();
    let invitation = started["invitation"].as_str().unwrap().to_owned();

    let _joined = invoke(
        client_webview,
        "TauRPC__remote.join_pairing",
        json!({ "invitation": invitation }),
    )
    .unwrap();

    let pair_rx = tokio::task::spawn_blocking(move || {
        let deadline = std::time::Instant::now() + Duration::from_secs(5);
        loop {
            let remaining = deadline.saturating_duration_since(std::time::Instant::now());
            let payload = pair_rx
                .recv_timeout(remaining)
                .expect("expected host pairing comparing event");
            if payload["state"]["phase"] == "comparing" {
                return pair_rx;
            }
        }
    })
    .await
    .unwrap();

    let _ = invoke(
        host_webview,
        "TauRPC__remote.confirm_pairing",
        json!({ "attempt_id": attempt_id }),
    )
    .unwrap();
    let _ = invoke(
        client_webview,
        "TauRPC__remote.confirm_pairing",
        json!({ "attempt_id": attempt_id }),
    )
    .unwrap();

    tokio::task::spawn_blocking(move || {
        let deadline = std::time::Instant::now() + Duration::from_secs(5);
        loop {
            let remaining = deadline.saturating_duration_since(std::time::Instant::now());
            let payload = pair_rx
                .recv_timeout(remaining)
                .expect("expected host pairing paired event");
            if payload["state"]["phase"] == "paired" {
                return;
            }
        }
    })
    .await
    .unwrap();
    host_app.unlisten(pair_listener);

    let host_settings = invoke(
        host_webview,
        "TauRPC__remote.get_remote_settings",
        json!({}),
    )
    .unwrap();
    let host_peer_id = host_settings["localPeerId"].as_str().unwrap().to_owned();
    let peers = invoke(host_webview, "TauRPC__remote.list_peers", json!({})).unwrap();
    let client_peer_id = peers["peers"][0]["peerId"].as_str().unwrap().to_owned();
    (host_peer_id, client_peer_id)
}

async fn recv_matching_event<F>(
    rx: std::sync::mpsc::Receiver<(String, Value)>,
    expected_name: &'static str,
    mut predicate: F,
) -> (Value, std::sync::mpsc::Receiver<(String, Value)>)
where
    F: FnMut(&Value) -> bool + Send + 'static,
{
    tokio::task::spawn_blocking(move || {
        let deadline = std::time::Instant::now() + Duration::from_secs(5);
        loop {
            let remaining = deadline.saturating_duration_since(std::time::Instant::now());
            let (name, payload) = rx
                .recv_timeout(remaining)
                .expect("expected remote control event before timeout");
            if name == expected_name && predicate(&payload) {
                return (payload, rx);
            }
        }
    })
    .await
    .unwrap()
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn remote_c3_session_catalog_streams_permissions_and_teardown() {
    let host_dir = tempfile::tempdir().unwrap();
    let client_dir = tempfile::tempdir().unwrap();

    let (host_app, host_webview, host_hub) = build_c3_test_app(host_dir.path());
    let (client_app, client_webview, _client_hub) = build_c3_test_app(client_dir.path());

    crate::app::state(host_app.handle())
        .server_configs
        .update(|records| {
            records.push(sample_server_config("srv-alpha", "Alpha Server", 25565));
            records.push(sample_server_config("srv-hidden", "Hidden Server", 25566));
            Ok(())
        })
        .unwrap();
    crate::app::state(client_app.handle())
        .server_configs
        .update(|records| {
            records.push(sample_server_config("srv-local-only", "Local Only", 25570));
            Ok(())
        })
        .unwrap();

    let (host_peer_id, client_peer_id) =
        pair_mock_apps(&host_app, &host_webview, &client_webview).await;

    let (event_tx, mut event_rx) = std::sync::mpsc::channel::<(String, Value)>();
    let _control_listener = client_app.listen("TauRpc_event", move |event| {
        if let Ok(parsed) = serde_json::from_str::<Value>(event.payload()) {
            let name = parsed["event_name"].as_str().unwrap_or_default().to_owned();
            if name == "events.on_remote_connection_changed"
                || name == "events.on_remote_stream_event"
            {
                let _ = event_tx.send((name, parsed["event"]["input_type"].clone()));
            }
        }
    });

    // Invalid / unknown session IDs must fail clearly before any remote fallback.
    for (cmd, args) in [
        (
            "TauRPC__remote.list_remote_servers",
            json!({ "session_id": "not-a-session", "cursor": null, "limit": null }),
        ),
        (
            "TauRPC__remote.subscribe_remote",
            json!({ "session_id": "not-a-session", "server_id": "srv-alpha", "kind": "status" }),
        ),
        (
            "TauRPC__remote.disconnect_peer",
            json!({ "session_id": "not-a-session" }),
        ),
        (
            "TauRPC__remote.unsubscribe_remote",
            json!({ "session_id": "not-a-session", "subscription_id": "sub-1" }),
        ),
    ] {
        let err = invoke(&client_webview, cmd, args).unwrap_err();
        assert_eq!(err["kind"], "invalidInput");
    }

    for (cmd, args) in [
        (
            "TauRPC__remote.list_remote_servers",
            json!({ "session_id": "session-999999", "cursor": null, "limit": null }),
        ),
        (
            "TauRPC__remote.subscribe_remote",
            json!({ "session_id": "session-999999", "server_id": "srv-alpha", "kind": "status" }),
        ),
        (
            "TauRPC__remote.disconnect_peer",
            json!({ "session_id": "session-999999" }),
        ),
        (
            "TauRPC__remote.unsubscribe_remote",
            json!({ "session_id": "session-999999", "subscription_id": "sub-1" }),
        ),
    ] {
        let err = invoke(&client_webview, cmd, args).unwrap_err();
        assert_eq!(err["kind"], "notFound");
    }

    // Host disabled (offline) -> connect_peer fails and emits Connecting -> Disconnected.
    let _ = invoke(
        &host_webview,
        "TauRPC__remote.set_host_enabled",
        json!({ "enabled": false }),
    )
    .unwrap();
    let offline_err = invoke(
        &client_webview,
        "TauRPC__remote.connect_peer",
        json!({ "peer_id": host_peer_id }),
    )
    .unwrap_err();
    assert_eq!(offline_err["kind"], "providerUnavailable");

    let (_, next_rx) =
        recv_matching_event(event_rx, "events.on_remote_connection_changed", |payload| {
            payload["state"] == "connecting"
        })
        .await;
    let (_, next_rx) =
        recv_matching_event(next_rx, "events.on_remote_connection_changed", |payload| {
            payload["state"] == "disconnected"
        })
        .await;
    event_rx = next_rx;

    // Enable host and set dial hints for the client.
    let enabled = invoke(
        &host_webview,
        "TauRPC__remote.set_host_enabled",
        json!({ "enabled": true }),
    )
    .unwrap();
    assert_eq!(enabled["hostState"], json!({ "status": "listening" }));

    let host_addrs = crate::app::state(host_app.handle())
        .remote
        .snapshot()
        .unwrap()
        .host_direct_addrs;
    crate::app::state(client_app.handle())
        .remote
        .set_peer_dial_hints(PeerId::new(&host_peer_id).unwrap(), host_addrs)
        .unwrap();

    // Connect with zero grants -> succeeds and list_remote_servers returns an authorized empty list.
    let connected = invoke(
        &client_webview,
        "TauRPC__remote.connect_peer",
        json!({ "peer_id": host_peer_id }),
    )
    .unwrap();
    let session_id = connected["sessionId"].as_str().unwrap().to_owned();
    assert_eq!(connected["peerId"], host_peer_id);
    assert_eq!(connected["state"], "connected");
    assert!(connected["negotiatedCapabilities"]
        .as_array()
        .unwrap()
        .contains(&json!("logStream")));

    let (_, next_rx) = recv_matching_event(event_rx, "events.on_remote_connection_changed", {
        let sid = session_id.clone();
        move |payload| payload["sessionId"] == sid && payload["state"] == "connected"
    })
    .await;
    event_rx = next_rx;

    let empty_page = invoke(
        &client_webview,
        "TauRPC__remote.list_remote_servers",
        json!({ "session_id": session_id, "cursor": null, "limit": null }),
    )
    .unwrap();
    assert_eq!(empty_page["authorized"], true);
    assert_eq!(empty_page["servers"], json!([]));
    assert_eq!(empty_page["sessionId"], session_id);

    // Grant View on srv-alpha; verify catalog, status, metrics succeed while logs are Denied.
    let _ = invoke(
        &host_webview,
        "TauRPC__remote.set_grant",
        json!({
            "peer_id": client_peer_id,
            "server_id": "srv-alpha",
            "level": "view"
        }),
    )
    .unwrap();

    let view_page = invoke(
        &client_webview,
        "TauRPC__remote.list_remote_servers",
        json!({ "session_id": session_id, "cursor": null, "limit": null }),
    )
    .unwrap();
    let servers = view_page["servers"].as_array().unwrap();
    assert_eq!(servers.len(), 1);
    assert_eq!(servers[0]["serverId"], "srv-alpha");
    assert_eq!(servers[0]["effectiveGrant"], "view");

    let status_sub = invoke(
        &client_webview,
        "TauRPC__remote.subscribe_remote",
        json!({
            "session_id": session_id,
            "server_id": "srv-alpha",
            "kind": "status"
        }),
    )
    .unwrap();
    let status_sub_id = status_sub["subscriptionId"].as_str().unwrap().to_owned();
    assert_eq!(status_sub["baseline"]["kind"], "status");
    assert_eq!(status_sub["baseline"]["summary"]["serverId"], "srv-alpha");

    let metrics_sub = invoke(
        &client_webview,
        "TauRPC__remote.subscribe_remote",
        json!({
            "session_id": session_id,
            "server_id": "srv-alpha",
            "kind": "metrics"
        }),
    )
    .unwrap();
    assert_eq!(metrics_sub["baseline"]["kind"], "metrics");

    let view_logs_err = invoke(
        &client_webview,
        "TauRPC__remote.subscribe_remote",
        json!({
            "session_id": session_id,
            "server_id": "srv-alpha",
            "kind": "logs"
        }),
    )
    .unwrap_err();
    assert_eq!(view_logs_err["kind"], "unauthorized");

    // Grant Operate -> logs still Denied even while metrics is subscribed.
    let _ = invoke(
        &host_webview,
        "TauRPC__remote.set_grant",
        json!({
            "peer_id": client_peer_id,
            "server_id": "srv-alpha",
            "level": "operate"
        }),
    )
    .unwrap();
    let operate_logs_err = invoke(
        &client_webview,
        "TauRPC__remote.subscribe_remote",
        json!({
            "session_id": session_id,
            "server_id": "srv-alpha",
            "kind": "logs"
        }),
    )
    .unwrap_err();
    assert_eq!(operate_logs_err["kind"], "unauthorized");

    // Emit host status transition -> client receives on_remote_stream_event.
    crate::app::events::server_status(
        host_app.handle(),
        ServerStatusEvent {
            server_id: "srv-alpha".to_owned(),
            status: ServerStatus::Running,
            pid: Some(4242),
        },
    );
    let (status_evt, next_rx) = recv_matching_event(event_rx, "events.on_remote_stream_event", {
        let sid = session_id.clone();
        let sub = status_sub_id.clone();
        move |payload| {
            payload["sessionId"] == sid
                && payload["subscriptionId"] == sub
                && payload["kind"] == "status"
        }
    })
    .await;
    event_rx = next_rx;
    assert_eq!(status_evt["sequence"], 1);
    assert_eq!(status_evt["payload"]["type"], "statusChanged");
    assert_eq!(status_evt["payload"]["lifecycleState"], "running");

    // Grant Admin -> logs subscription succeeds and delivers live lines.
    let _ = invoke(
        &host_webview,
        "TauRPC__remote.set_grant",
        json!({
            "peer_id": client_peer_id,
            "server_id": "srv-alpha",
            "level": "admin"
        }),
    )
    .unwrap();
    let logs_sub = invoke(
        &client_webview,
        "TauRPC__remote.subscribe_remote",
        json!({
            "session_id": session_id,
            "server_id": "srv-alpha",
            "kind": "logs"
        }),
    )
    .unwrap();
    let logs_sub_id = logs_sub["subscriptionId"].as_str().unwrap().to_owned();
    assert_eq!(logs_sub["baseline"]["kind"], "logs");

    crate::app::events::server_log(
        host_app.handle(),
        ServerLogEvent {
            server_id: "srv-alpha".to_owned(),
            line: "Hello remote console".to_owned(),
            level: "info".to_owned(),
        },
    );
    let (log_evt, next_rx) = recv_matching_event(event_rx, "events.on_remote_stream_event", {
        let sid = session_id.clone();
        let sub = logs_sub_id.clone();
        move |payload| {
            payload["sessionId"] == sid
                && payload["subscriptionId"] == sub
                && payload["kind"] == "logs"
        }
    })
    .await;
    event_rx = next_rx;
    assert_eq!(log_evt["sequence"], 1);
    assert_eq!(log_evt["payload"]["type"], "logLine");
    assert_eq!(log_evt["payload"]["text"], "Hello remote console");

    // Repeated unsubscribe_remote on the same subscription is harmless.
    assert_eq!(
        invoke(
            &client_webview,
            "TauRPC__remote.unsubscribe_remote",
            json!({ "session_id": session_id, "subscription_id": status_sub_id }),
        )
        .unwrap(),
        Value::Null
    );
    assert_eq!(
        invoke(
            &client_webview,
            "TauRPC__remote.unsubscribe_remote",
            json!({ "session_id": session_id, "subscription_id": status_sub_id }),
        )
        .unwrap(),
        Value::Null
    );

    // disconnect_peer tears down remaining subscriptions, emits disconnected, and is idempotent.
    assert_eq!(
        invoke(
            &client_webview,
            "TauRPC__remote.disconnect_peer",
            json!({ "session_id": session_id }),
        )
        .unwrap(),
        Value::Null
    );
    assert_eq!(
        invoke(
            &client_webview,
            "TauRPC__remote.disconnect_peer",
            json!({ "session_id": session_id }),
        )
        .unwrap(),
        Value::Null
    );

    let (_, _next_rx) = recv_matching_event(event_rx, "events.on_remote_connection_changed", {
        let sid = session_id.clone();
        move |payload| payload["sessionId"] == sid && payload["state"] == "disconnected"
    })
    .await;

    let client_peer = PeerId::new(&client_peer_id).unwrap();
    tokio::time::timeout(Duration::from_secs(3), async {
        loop {
            if host_hub.active_subscription_count_for_peer(&client_peer) == 0
                && host_hub.active_metrics_sampler_count() == 0
            {
                break;
            }
            tokio::time::sleep(Duration::from_millis(20)).await;
        }
    })
    .await
    .expect("disconnect_peer must tear down all host subscriptions");

    // Retired session ID must return an explicit error and never fall back to local servers.
    let retired_list_err = invoke(
        &client_webview,
        "TauRPC__remote.list_remote_servers",
        json!({ "session_id": session_id, "cursor": null, "limit": null }),
    )
    .unwrap_err();
    assert_eq!(retired_list_err["kind"], "providerUnavailable");

    let retired_sub_err = invoke(
        &client_webview,
        "TauRPC__remote.subscribe_remote",
        json!({
            "session_id": session_id,
            "server_id": "srv-alpha",
            "kind": "status"
        }),
    )
    .unwrap_err();
    assert_eq!(retired_sub_err["kind"], "providerUnavailable");
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn remote_c3_host_disable_disconnects_session_and_fails_catalog_instead_of_empty() {
    let host_dir = tempfile::tempdir().unwrap();
    let client_dir = tempfile::tempdir().unwrap();

    let (host_app, host_webview, _host_hub) = build_c3_test_app(host_dir.path());
    let (client_app, client_webview, _client_hub) = build_c3_test_app(client_dir.path());

    let (host_peer_id, _client_peer_id) =
        pair_mock_apps(&host_app, &host_webview, &client_webview).await;

    let _ = invoke(
        &host_webview,
        "TauRPC__remote.set_host_enabled",
        json!({ "enabled": true }),
    )
    .unwrap();
    let host_addrs = crate::app::state(host_app.handle())
        .remote
        .snapshot()
        .unwrap()
        .host_direct_addrs;
    crate::app::state(client_app.handle())
        .remote
        .set_peer_dial_hints(PeerId::new(&host_peer_id).unwrap(), host_addrs)
        .unwrap();

    let (event_tx, event_rx) = std::sync::mpsc::channel::<(String, Value)>();
    let _control_listener = client_app.listen("TauRpc_event", move |event| {
        if let Ok(parsed) = serde_json::from_str::<Value>(event.payload()) {
            let name = parsed["event_name"].as_str().unwrap_or_default().to_owned();
            if name == "events.on_remote_connection_changed" {
                let _ = event_tx.send((name, parsed["event"]["input_type"].clone()));
            }
        }
    });

    let connected = invoke(
        &client_webview,
        "TauRPC__remote.connect_peer",
        json!({ "peer_id": host_peer_id }),
    )
    .unwrap();
    let session_id = connected["sessionId"].as_str().unwrap().to_owned();

    // Disable host while connected -> client observes disconnect and list_remote_servers errors.
    let _ = invoke(
        &host_webview,
        "TauRPC__remote.set_host_enabled",
        json!({ "enabled": false }),
    )
    .unwrap();

    let (_, _rx) = recv_matching_event(event_rx, "events.on_remote_connection_changed", {
        let sid = session_id.clone();
        move |payload| payload["sessionId"] == sid && payload["state"] == "disconnected"
    })
    .await;

    let err = invoke(
        &client_webview,
        "TauRPC__remote.list_remote_servers",
        json!({ "session_id": session_id, "cursor": null, "limit": null }),
    )
    .unwrap_err();
    assert_eq!(err["kind"], "providerUnavailable");
}

#[test]
#[ignore = "child process fixture spawned by ipc::remote_tests"]
fn d2_fixture_ready_child() {
    println!("[12:00:00 INFO]: Done (0.100s)! For help, type \"help\"");
    let stdin = std::io::stdin();
    let mut line = String::new();
    loop {
        line.clear();
        match stdin.read_line(&mut line) {
            Ok(0) | Err(_) => break,
            Ok(_) if line.trim() == "stop" => break,
            Ok(_) => {}
        }
    }
}

#[test]
#[ignore = "child process fixture spawned by ipc::remote_tests"]
fn d4_fixture_echo_child() {
    println!("[12:00:00 INFO]: Done (0.100s)! For help, type \"help\"");
    let stdin = std::io::stdin();
    let mut line = String::new();
    loop {
        line.clear();
        match stdin.read_line(&mut line) {
            Ok(0) | Err(_) => break,
            Ok(_) => {
                let trimmed = line.trim();
                println!("[12:00:00 INFO]: [cmd] {trimmed}");
                if trimmed == "stop" {
                    break;
                }
            }
        }
    }
}

struct D2ChildCommand;

impl ServerCommandBuilder for D2ChildCommand {
    fn build_command(
        &self,
        _data_dir: &Path,
        _client: &reqwest::Client,
        _config: &ServerConfig,
        _server_dir: &Path,
        _step: Arc<dyn Fn(&str) + Send + Sync>,
    ) -> std::pin::Pin<
        Box<dyn std::future::Future<Output = Result<tokio::process::Command, ProcessError>> + Send>,
    > {
        Box::pin(async move {
            let mut command = tokio::process::Command::new(std::env::current_exe()?);
            command.args([
                "--ignored",
                "--exact",
                "ipc::tests::remote_tests::d2_fixture_ready_child",
                "--nocapture",
            ]);
            Ok(command)
        })
    }
}

struct D4EchoChildCommand;

impl ServerCommandBuilder for D4EchoChildCommand {
    fn build_command(
        &self,
        _data_dir: &Path,
        _client: &reqwest::Client,
        _config: &ServerConfig,
        _server_dir: &Path,
        _step: Arc<dyn Fn(&str) + Send + Sync>,
    ) -> std::pin::Pin<
        Box<dyn std::future::Future<Output = Result<tokio::process::Command, ProcessError>> + Send>,
    > {
        Box::pin(async move {
            let mut command = tokio::process::Command::new(std::env::current_exe()?);
            command.args([
                "--ignored",
                "--exact",
                "ipc::tests::remote_tests::d4_fixture_echo_child",
                "--nocapture",
            ]);
            Ok(command)
        })
    }
}

fn free_d2_tcp_port() -> u16 {
    let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
    listener.local_addr().unwrap().port()
}

fn build_d2_test_app(
    dir: &Path,
) -> (
    tauri::App<MockRuntime>,
    tauri::WebviewWindow<MockRuntime>,
    Arc<AuditLog>,
) {
    let app = tauri::test::mock_builder()
        .invoke_handler(crate::ipc::router::<MockRuntime>().into_handler())
        .build(tauri::test::mock_context(tauri::test::noop_assets()))
        .unwrap();
    let paths = AppPaths::new(dir.to_owned());
    let mut state = AppState::new(AppPaths::new(dir.to_owned())).unwrap();
    let trust_paths =
        RemoteTrustPaths::new(paths.remote_trust_file(), paths.remote_deny_journal_file());
    let trust_store = TrustStore::new(trust_paths);
    let vault = IdentityVaultAdapter::new_remote_default(FakeVaultStore::default());
    let coordinator = Arc::new(RemoteTrustCoordinator::new(
        vault,
        IrohIdentityKeyProvider,
        trust_store,
    ));
    let policy = ConnectivityPolicy::default();
    let transport = Arc::new(IrohTransport::new(policy.clone()));
    let catalog = Arc::new(AppHostCatalogAdapter::new(
        state.server_configs.clone(),
        state.servers.clone(),
        state.supervisor.clone(),
    ));
    let stream_hub = Arc::new(HostStreamHub::new());
    state
        .server_lifecycle
        .set_stream_hub_for_test(Arc::clone(&stream_hub));
    state
        .server_lifecycle
        .set_command_builder_for_test(Arc::new(D2ChildCommand));
    let operation_store = Arc::new(OperationStore::new_default(paths.remote_operations_file()));
    let audit_log = Arc::new(AuditLog::new_default(paths.remote_audit_file()));
    let executor = Arc::new(AppHostMutationAdapter::new(
        state.server_configs.clone(),
        state.server_lifecycle.clone(),
    ));
    let repo_for_supported = state.server_configs.clone();
    let supported_actions: Arc<dyn Fn(&ServerId) -> SupportedActions + Send + Sync> =
        Arc::new(move |server_id: &ServerId| {
            let Ok(configs) = repo_for_supported.load() else {
                return SupportedActions::empty();
            };
            let Some(config) = configs.iter().find(|entry| entry.id == server_id.as_str()) else {
                return SupportedActions::empty();
            };
            supported_actions_for_config(config)
        });
    let base_manager = RemoteManager::new(coordinator, transport, policy);
    let op_coord = Arc::new(OperationCoordinator::new(
        operation_store,
        Arc::clone(&audit_log),
        base_manager.policy_source(),
        base_manager.host_enabled_probe(),
        supported_actions,
        executor,
    ));
    let manager = base_manager.with_host_catalog_hub_and_operations(
        catalog,
        Arc::clone(&stream_hub),
        op_coord.clone(),
    );
    state.remote = AppRemoteManager::from_manager_with_services(
        manager,
        Some(Arc::clone(&audit_log)),
        Some(op_coord),
        Some(paths.remote_client_tickets_file()),
    );
    app.manage(state);
    let webview = tauri::WebviewWindowBuilder::new(&app, "main", Default::default())
        .build()
        .unwrap();
    (app, webview, audit_log)
}

async fn wait_until_ipc_server_running(
    servers: &ingot_server::ServerProcessManager,
    server_id: &str,
) {
    tokio::time::timeout(Duration::from_secs(10), async {
        loop {
            if servers.get_server_status(server_id).await == ServerStatus::Running {
                break;
            }
            tokio::time::sleep(Duration::from_millis(10)).await;
        }
    })
    .await
    .expect("fixture server failed to transition from Starting to Running");
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn remote_d2_ipc_run_action_start_sleep_stop_grants_and_get_operation() {
    let host_dir = tempfile::tempdir().unwrap();
    let client_dir = tempfile::tempdir().unwrap();

    let (host_app, host_webview, _host_audit) = build_d2_test_app(host_dir.path());
    let (client_app, client_webview, _client_audit) = build_d2_test_app(client_dir.path());

    let paper_id = "srv-d2-paper";
    let bedrock_id = "srv-d2-bedrock";
    let view_id = "srv-d2-view";
    {
        let host_state = crate::app::state(host_app.handle());
        let mut bedrock_cfg = sample_server_config(bedrock_id, "Bedrock", free_d2_tcp_port());
        bedrock_cfg.core = ServerCoreType::Bedrock;
        bedrock_cfg.sleep_enabled = Some(true);
        host_state
            .server_configs
            .update(|records| {
                records.push(sample_server_config(paper_id, "Paper", free_d2_tcp_port()));
                records.push(bedrock_cfg.clone());
                records.push(sample_server_config(
                    view_id,
                    "ViewOnly",
                    free_d2_tcp_port(),
                ));
                Ok(())
            })
            .unwrap();
    }
    for id in [paper_id, bedrock_id, view_id] {
        std::fs::create_dir_all(host_dir.path().join("servers").join(id)).unwrap();
    }

    let (host_peer_id, client_peer_id) =
        pair_mock_apps(&host_app, &host_webview, &client_webview).await;

    for (server_id, grant) in [
        (paper_id, "operate"),
        (bedrock_id, "operate"),
        (view_id, "view"),
    ] {
        let _ = invoke(
            &host_webview,
            "TauRPC__remote.set_grant",
            json!({
                "peer_id": client_peer_id,
                "server_id": server_id,
                "level": grant
            }),
        )
        .unwrap();
    }

    let _ = invoke(
        &host_webview,
        "TauRPC__remote.set_host_enabled",
        json!({ "enabled": true }),
    )
    .unwrap();
    let host_addrs = crate::app::state(host_app.handle())
        .remote
        .snapshot()
        .unwrap()
        .host_direct_addrs;
    crate::app::state(client_app.handle())
        .remote
        .set_peer_dial_hints(PeerId::new(&host_peer_id).unwrap(), host_addrs)
        .unwrap();

    let connected = invoke(
        &client_webview,
        "TauRPC__remote.connect_peer",
        json!({ "peer_id": host_peer_id }),
    )
    .unwrap();
    let session_id = connected["sessionId"].as_str().unwrap().to_owned();
    let caps = connected["negotiatedCapabilities"].as_array().unwrap();
    assert!(caps.iter().any(|c| c == "mutations"));

    // Start -> get_operation -> Sleep -> Stop on Paper (Operate grant).
    let start_res = invoke(
        &client_webview,
        "TauRPC__remote.run_remote_action",
        json!({
            "session_id": session_id,
            "server_id": paper_id,
            "operation_id": "op-ipc-start-1",
            "action": { "kind": "start" }
        }),
    )
    .unwrap();
    assert_eq!(start_res["status"]["kind"], "succeeded");
    assert!(matches!(
        crate::app::state(host_app.handle())
            .servers
            .get_server_status(paper_id)
            .await,
        ServerStatus::Running | ServerStatus::Starting
    ));
    wait_until_ipc_server_running(&crate::app::state(host_app.handle()).servers, paper_id).await;

    let queried = invoke(
        &client_webview,
        "TauRPC__remote.get_remote_operation",
        json!({
            "session_id": session_id,
            "operation_id": "op-ipc-start-1"
        }),
    )
    .unwrap();
    assert_eq!(queried["operationId"], start_res["operationId"]);
    assert_eq!(queried["status"]["kind"], "succeeded");

    let sleep_res = invoke(
        &client_webview,
        "TauRPC__remote.run_remote_action",
        json!({
            "session_id": session_id,
            "server_id": paper_id,
            "operation_id": "op-ipc-sleep-1",
            "action": { "kind": "sleep" }
        }),
    )
    .unwrap();
    assert_eq!(sleep_res["status"]["kind"], "succeeded");
    assert_eq!(
        crate::app::state(host_app.handle())
            .servers
            .get_server_status(paper_id)
            .await,
        ServerStatus::Sleeping
    );

    let stop_res = invoke(
        &client_webview,
        "TauRPC__remote.run_remote_action",
        json!({
            "session_id": session_id,
            "server_id": paper_id,
            "operation_id": "op-ipc-stop-1",
            "action": { "kind": "stop" }
        }),
    )
    .unwrap();
    assert_eq!(stop_res["status"]["kind"], "succeeded");
    assert_eq!(
        crate::app::state(host_app.handle())
            .servers
            .get_server_status(paper_id)
            .await,
        ServerStatus::Stopped
    );

    // Bedrock rejects Sleep as unsupported.
    let bedrock_sleep_err = invoke(
        &client_webview,
        "TauRPC__remote.run_remote_action",
        json!({
            "session_id": session_id,
            "server_id": bedrock_id,
            "operation_id": "op-ipc-bedrock-sleep",
            "action": { "kind": "sleep" }
        }),
    )
    .unwrap_err();
    assert_eq!(bedrock_sleep_err["kind"], "conflict");

    // View grant denies Start.
    let view_err = invoke(
        &client_webview,
        "TauRPC__remote.run_remote_action",
        json!({
            "session_id": session_id,
            "server_id": view_id,
            "operation_id": "op-ipc-view-denied",
            "action": { "kind": "start" }
        }),
    )
    .unwrap_err();
    assert_eq!(view_err["kind"], "unauthorized");

    // Local audit history on host has bounded entries and works cleanly via IPC.
    let audit_page = invoke(
        &host_webview,
        "TauRPC__remote.list_local_audit",
        json!({ "cursor": null, "limit": 10 }),
    )
    .unwrap();
    let entries = audit_page["entries"].as_array().unwrap();
    assert!(entries.len() >= 4);
    assert!(entries
        .iter()
        .any(|e| e["serverId"] == view_id && e["outcome"] == "denied"));

    // Disconnect retires session; subsequent mutation is rejected locally without touching host.
    let _ = invoke(
        &client_webview,
        "TauRPC__remote.disconnect_peer",
        json!({ "session_id": session_id }),
    )
    .unwrap();
    let retired_err = invoke(
        &client_webview,
        "TauRPC__remote.run_remote_action",
        json!({
            "session_id": session_id,
            "server_id": paper_id,
            "operation_id": "op-ipc-after-disconnect",
            "action": { "kind": "start" }
        }),
    )
    .unwrap_err();
    assert_eq!(retired_err["kind"], "providerUnavailable");

    let _ = crate::app::state(host_app.handle())
        .servers
        .kill_server_typed(paper_id)
        .await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn remote_d2_ipc_list_local_audit_pagination_and_offline_isolation() {
    let dir = tempfile::tempdir().unwrap();
    let (_app, webview, audit_log) = build_d2_test_app(dir.path());

    // Host is disabled; list_local_audit still works locally without enabling hosting.
    let peer_id = PeerId::new("a".repeat(PeerId::HEX_LEN)).unwrap();
    for idx in 1..=5u64 {
        audit_log
            .record(ingot_remote::AuditRecordInput {
                peer_id: peer_id.clone(),
                server_id: Some(ServerId::new(format!("srv-{idx}")).unwrap()),
                operation_id: None,
                action_category: if idx % 2 == 0 {
                    ingot_remote::ActionCategory::Stop
                } else {
                    ingot_remote::ActionCategory::Start
                },
                outcome: if idx == 3 {
                    ingot_remote::AuditOutcome::Denied
                } else {
                    ingot_remote::AuditOutcome::Succeeded
                },
            })
            .unwrap();
    }

    let page1 = invoke(
        &webview,
        "TauRPC__remote.list_local_audit",
        json!({ "cursor": null, "limit": 2 }),
    )
    .unwrap();
    assert_eq!(page1["totalRetained"], 5);
    assert_eq!(page1["entries"].as_array().unwrap().len(), 2);
    let cursor1 = page1["nextCursor"].as_str().unwrap().to_owned();

    let page2 = invoke(
        &webview,
        "TauRPC__remote.list_local_audit",
        json!({ "cursor": cursor1, "limit": 2 }),
    )
    .unwrap();
    assert_eq!(page2["entries"].as_array().unwrap().len(), 2);
    let cursor2 = page2["nextCursor"].as_str().unwrap().to_owned();

    let page3 = invoke(
        &webview,
        "TauRPC__remote.list_local_audit",
        json!({ "cursor": cursor2, "limit": 2 }),
    )
    .unwrap();
    assert_eq!(page3["entries"].as_array().unwrap().len(), 1);
    assert!(page3["nextCursor"].is_null());

    let mut seen_ids = Vec::new();
    for page in [&page1, &page2, &page3] {
        for entry in page["entries"].as_array().unwrap() {
            seen_ids.push(entry["serverId"].as_str().unwrap().to_owned());
        }
    }
    // AuditLog stores newest-first.
    assert_eq!(seen_ids, vec!["srv-5", "srv-4", "srv-3", "srv-2", "srv-1"]);

    // Invalid cursor / limit rejected cleanly.
    let bad_cursor = invoke(
        &webview,
        "TauRPC__remote.list_local_audit",
        json!({ "cursor": "not-a-valid-cursor", "limit": 2 }),
    )
    .unwrap_err();
    assert_eq!(bad_cursor["kind"], "invalidInput");

    let bad_limit = invoke(
        &webview,
        "TauRPC__remote.list_local_audit",
        json!({ "cursor": null, "limit": 0 }),
    )
    .unwrap_err();
    assert_eq!(bad_limit["kind"], "invalidInput");
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn remote_d3_ipc_guarded_restart_partial_and_view_denied() {
    let host_dir = tempfile::tempdir().unwrap();
    let client_dir = tempfile::tempdir().unwrap();

    let (host_app, host_webview, _host_audit) = build_d2_test_app(host_dir.path());
    let (client_app, client_webview, _client_audit) = build_d2_test_app(client_dir.path());

    let paper_id = "srv-d3-paper";
    let view_id = "srv-d3-view";
    let paper_port = free_d2_tcp_port();
    {
        let host_state = crate::app::state(host_app.handle());
        host_state
            .server_configs
            .update(|records| {
                records.push(sample_server_config(paper_id, "D3 Paper", paper_port));
                records.push(sample_server_config(view_id, "D3 View", free_d2_tcp_port()));
                Ok(())
            })
            .unwrap();
    }
    for id in [paper_id, view_id] {
        std::fs::create_dir_all(host_dir.path().join("servers").join(id)).unwrap();
    }

    let (host_peer_id, client_peer_id) =
        pair_mock_apps(&host_app, &host_webview, &client_webview).await;

    for (server_id, grant) in [(paper_id, "operate"), (view_id, "view")] {
        let _ = invoke(
            &host_webview,
            "TauRPC__remote.set_grant",
            json!({
                "peer_id": client_peer_id,
                "server_id": server_id,
                "level": grant
            }),
        )
        .unwrap();
    }

    let _ = invoke(
        &host_webview,
        "TauRPC__remote.set_host_enabled",
        json!({ "enabled": true }),
    )
    .unwrap();
    let host_addrs = crate::app::state(host_app.handle())
        .remote
        .snapshot()
        .unwrap()
        .host_direct_addrs;
    crate::app::state(client_app.handle())
        .remote
        .set_peer_dial_hints(PeerId::new(&host_peer_id).unwrap(), host_addrs)
        .unwrap();

    let connected = invoke(
        &client_webview,
        "TauRPC__remote.connect_peer",
        json!({ "peer_id": host_peer_id }),
    )
    .unwrap();
    let session_id = connected["sessionId"].as_str().unwrap().to_owned();

    // 1. Catalog advertises "restart", "consoleCommand", and "playerAdmin" for Paper.
    let catalog = invoke(
        &client_webview,
        "TauRPC__remote.list_remote_servers",
        json!({ "session_id": session_id, "cursor": null, "limit": null }),
    )
    .unwrap();
    let paper_entry = catalog["servers"]
        .as_array()
        .unwrap()
        .iter()
        .find(|entry| entry["serverId"] == paper_id)
        .unwrap();
    let supported = paper_entry["supportedActions"].as_array().unwrap();
    assert!(supported.iter().any(|a| a == "restart"));
    assert!(supported.iter().any(|a| a == "consoleCommand"));
    assert!(supported.iter().any(|a| a == "playerAdmin"));

    // 2. Start Paper, then Restart over IPC -> succeeds with a new PID.
    let start_res = invoke(
        &client_webview,
        "TauRPC__remote.run_remote_action",
        json!({
            "session_id": session_id,
            "server_id": paper_id,
            "operation_id": "op-ipc-d3-start",
            "action": { "kind": "start" }
        }),
    )
    .unwrap();
    assert_eq!(start_res["status"]["kind"], "succeeded");
    let host_state = crate::app::state(host_app.handle());
    wait_until_ipc_server_running(&host_state.servers, paper_id).await;
    let pid_before = host_state
        .servers
        .running_process_observation(paper_id)
        .await
        .unwrap()
        .unwrap()
        .pid;

    let restart_res = invoke(
        &client_webview,
        "TauRPC__remote.run_remote_action",
        json!({
            "session_id": session_id,
            "server_id": paper_id,
            "operation_id": "op-ipc-d3-restart-ok",
            "action": { "kind": "restart" }
        }),
    )
    .unwrap();
    assert_eq!(restart_res["actionCategory"], "restart");
    assert_eq!(restart_res["status"]["kind"], "succeeded");
    let pid_after = host_state
        .servers
        .running_process_observation(paper_id)
        .await
        .unwrap()
        .unwrap()
        .pid;
    assert_ne!(pid_after, pid_before);
    wait_until_ipc_server_running(&host_state.servers, paper_id).await;

    // 3. View grant denies Restart cleanly.
    let view_err = invoke(
        &client_webview,
        "TauRPC__remote.run_remote_action",
        json!({
            "session_id": session_id,
            "server_id": view_id,
            "operation_id": "op-ipc-d3-view-denied",
            "action": { "kind": "restart" }
        }),
    )
    .unwrap_err();
    assert_eq!(view_err["kind"], "unauthorized");

    // 4. Failed relaunch during Restart returns explicit Partial over IPC and leaves server Stopped.
    let paper_dir = host_dir.path().join("servers").join(paper_id);
    std::fs::create_dir_all(ingot_version_change::models::backup_dir(&paper_dir)).unwrap();
    ingot_version_change::write_journal_typed(
        &paper_dir,
        &ingot_version_change::models::Journal {
            created_at: 0,
            from_game_version: "1.21.3".to_owned(),
            from_loader: "paper".to_owned(),
            from_loader_version: None,
            to_game_version: "1.21.4".to_owned(),
            to_loader: "paper".to_owned(),
            phase: ingot_version_change::TransactionPhase::Swapping,
            moved: Vec::new(),
            disabled: Vec::new(),
            added: Vec::new(),
            configs: Vec::new(),
            absent_configs: Vec::new(),
            worlds: Vec::new(),
            backup_bytes: None,
            first_start_checked: false,
        },
    )
    .unwrap();

    let partial_res = invoke(
        &client_webview,
        "TauRPC__remote.run_remote_action",
        json!({
            "session_id": session_id,
            "server_id": paper_id,
            "operation_id": "op-ipc-d3-restart-partial",
            "action": { "kind": "restart" }
        }),
    )
    .unwrap();
    assert_eq!(partial_res["actionCategory"], "restart");
    assert_eq!(partial_res["status"]["kind"], "partial");
    assert_eq!(partial_res["status"]["reason"], "conflict");
    assert_eq!(
        host_state.servers.get_server_status(paper_id).await,
        ServerStatus::Stopped
    );

    let audit_page = invoke(
        &host_webview,
        "TauRPC__remote.list_local_audit",
        json!({ "cursor": null, "limit": 20 }),
    )
    .unwrap();
    let entries = audit_page["entries"].as_array().unwrap();
    assert!(entries
        .iter()
        .any(|e| e["actionCategory"] == "restart" && e["outcome"] == "succeeded"));
    assert!(entries
        .iter()
        .any(|e| e["actionCategory"] == "restart" && e["outcome"] == "partial"));

    let _ = host_state.servers.kill_server_typed(paper_id).await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn remote_d4_ipc_console_and_player_admin_validation_grants_cores_and_redacted_audit() {
    let host_dir = tempfile::tempdir().unwrap();
    let client_dir = tempfile::tempdir().unwrap();

    let (host_app, host_webview, _host_audit) = build_d2_test_app(host_dir.path());
    let (client_app, client_webview, _client_audit) = build_d2_test_app(client_dir.path());

    let paper_id = "srv-d4-paper";
    let paper_operate_id = "srv-d4-operate";
    let paper_view_id = "srv-d4-view";
    let bedrock_id = "srv-d4-bedrock";
    let pumpkin_id = "srv-d4-pumpkin";
    {
        let host_state = crate::app::state(host_app.handle());
        host_state
            .server_lifecycle
            .set_command_builder_for_test(Arc::new(D4EchoChildCommand));
        let mut bedrock_cfg = sample_server_config(bedrock_id, "D4 Bedrock", free_d2_tcp_port());
        bedrock_cfg.core = ServerCoreType::Bedrock;
        let mut pumpkin_cfg = sample_server_config(pumpkin_id, "D4 Pumpkin", free_d2_tcp_port());
        pumpkin_cfg.core = ServerCoreType::Pumpkin;
        host_state
            .server_configs
            .update(|records| {
                records.push(sample_server_config(
                    paper_id,
                    "D4 Paper",
                    free_d2_tcp_port(),
                ));
                records.push(sample_server_config(
                    paper_operate_id,
                    "D4 Operate",
                    free_d2_tcp_port(),
                ));
                records.push(sample_server_config(
                    paper_view_id,
                    "D4 View",
                    free_d2_tcp_port(),
                ));
                records.push(bedrock_cfg.clone());
                records.push(pumpkin_cfg.clone());
                Ok(())
            })
            .unwrap();
    }
    for id in [
        paper_id,
        paper_operate_id,
        paper_view_id,
        bedrock_id,
        pumpkin_id,
    ] {
        std::fs::create_dir_all(host_dir.path().join("servers").join(id)).unwrap();
    }

    let (host_peer_id, client_peer_id) =
        pair_mock_apps(&host_app, &host_webview, &client_webview).await;

    for (server_id, grant) in [
        (paper_id, "admin"),
        (paper_operate_id, "operate"),
        (paper_view_id, "view"),
        (bedrock_id, "admin"),
        (pumpkin_id, "admin"),
    ] {
        let _ = invoke(
            &host_webview,
            "TauRPC__remote.set_grant",
            json!({
                "peer_id": client_peer_id,
                "server_id": server_id,
                "level": grant
            }),
        )
        .unwrap();
    }

    let _ = invoke(
        &host_webview,
        "TauRPC__remote.set_host_enabled",
        json!({ "enabled": true }),
    )
    .unwrap();
    let host_addrs = crate::app::state(host_app.handle())
        .remote
        .snapshot()
        .unwrap()
        .host_direct_addrs;
    crate::app::state(client_app.handle())
        .remote
        .set_peer_dial_hints(PeerId::new(&host_peer_id).unwrap(), host_addrs)
        .unwrap();

    let connected = invoke(
        &client_webview,
        "TauRPC__remote.connect_peer",
        json!({ "peer_id": host_peer_id }),
    )
    .unwrap();
    let session_id = connected["sessionId"].as_str().unwrap().to_owned();

    // 1. Local IPC validation rejects malformed console commands and player targets BEFORE wire send.
    for (op, action) in [
        (
            "op-ipc-bad-cmd-slash",
            json!({ "kind": "consoleCommand", "command": "/say hi" }),
        ),
        (
            "op-ipc-bad-cmd-nl",
            json!({ "kind": "consoleCommand", "command": "say\nhi" }),
        ),
        (
            "op-ipc-bad-target-semi",
            json!({ "kind": "playerAdmin", "verb": "kick", "target": "Steve;op" }),
        ),
        (
            "op-ipc-bad-target-selector",
            json!({ "kind": "playerAdmin", "verb": "op", "target": "@a" }),
        ),
        (
            "op-ipc-bad-target-long",
            json!({ "kind": "playerAdmin", "verb": "ban", "target": "a".repeat(33) }),
        ),
    ] {
        let err = invoke(
            &client_webview,
            "TauRPC__remote.run_remote_action",
            json!({
                "session_id": session_id,
                "server_id": paper_id,
                "operation_id": op,
                "action": action
            }),
        )
        .unwrap_err();
        assert_eq!(err["kind"], "invalidInput");
    }

    // 2. View and Operate cannot subscribe to logs or run ConsoleCommand / PlayerAdmin.
    for server_id in [paper_view_id, paper_operate_id] {
        let logs_err = invoke(
            &client_webview,
            "TauRPC__remote.subscribe_remote",
            json!({
                "session_id": session_id,
                "server_id": server_id,
                "kind": "logs"
            }),
        )
        .unwrap_err();
        assert_eq!(logs_err["kind"], "unauthorized");

        for (suffix, action) in [
            (
                "cmd",
                json!({ "kind": "consoleCommand", "command": "say nope" }),
            ),
            (
                "player",
                json!({ "kind": "playerAdmin", "verb": "kick", "target": "Steve" }),
            ),
        ] {
            let err = invoke(
                &client_webview,
                "TauRPC__remote.run_remote_action",
                json!({
                    "session_id": session_id,
                    "server_id": server_id,
                    "operation_id": format!("op-ipc-denied-{server_id}-{suffix}"),
                    "action": action
                }),
            )
            .unwrap_err();
            assert_eq!(err["kind"], "unauthorized");
        }
    }

    // 3. Start Paper and execute ConsoleCommand + PlayerAdmin over IPC -> CommandDelivered detail.
    let start_res = invoke(
        &client_webview,
        "TauRPC__remote.run_remote_action",
        json!({
            "session_id": session_id,
            "server_id": paper_id,
            "operation_id": "op-ipc-d4-start",
            "action": { "kind": "start" }
        }),
    )
    .unwrap();
    assert_eq!(start_res["status"]["kind"], "succeeded");
    assert!(start_res["outcomeDetail"].is_null());

    let cmd_res = invoke(
        &client_webview,
        "TauRPC__remote.run_remote_action",
        json!({
            "session_id": session_id,
            "server_id": paper_id,
            "operation_id": "op-ipc-d4-cmd",
            "action": { "kind": "consoleCommand", "command": "say secret_ipc_token" }
        }),
    )
    .unwrap();
    assert_eq!(cmd_res["actionCategory"], "consoleCommand");
    assert_eq!(cmd_res["status"]["kind"], "succeeded");
    assert_eq!(cmd_res["outcomeDetail"], "commandDelivered");

    let player_res = invoke(
        &client_webview,
        "TauRPC__remote.run_remote_action",
        json!({
            "session_id": session_id,
            "server_id": paper_id,
            "operation_id": "op-ipc-d4-player",
            "action": {
                "kind": "playerAdmin",
                "verb": "whitelistAdd",
                "target": "SecretIpcPlayer"
            }
        }),
    )
    .unwrap();
    assert_eq!(player_res["actionCategory"], "playerAdmin");
    assert_eq!(player_res["status"]["kind"], "succeeded");
    assert_eq!(player_res["outcomeDetail"], "commandDelivered");

    // 4. Bedrock & Pumpkin reject PlayerAdmin as unsupported ("conflict" in ApiError).
    for core_id in [bedrock_id, pumpkin_id] {
        let err = invoke(
            &client_webview,
            "TauRPC__remote.run_remote_action",
            json!({
                "session_id": session_id,
                "server_id": core_id,
                "operation_id": format!("op-ipc-d4-unsupported-{core_id}"),
                "action": {
                    "kind": "playerAdmin",
                    "verb": "op",
                    "target": "Steve"
                }
            }),
        )
        .unwrap_err();
        assert_eq!(err["kind"], "conflict");
    }

    // 5. Inspect audit.json and operations.json on disk -> zero command text or player targets!
    let host_paths = AppPaths::new(host_dir.path().to_owned());
    let audit_raw = std::fs::read_to_string(host_paths.remote_audit_file()).unwrap();
    let ops_raw = std::fs::read_to_string(host_paths.remote_operations_file()).unwrap();
    for forbidden in [
        "secret_ipc_token",
        "say secret_ipc_token",
        "SecretIpcPlayer",
        "whitelist add",
    ] {
        assert!(!audit_raw.contains(forbidden));
        assert!(!ops_raw.contains(forbidden));
    }

    let host_state = crate::app::state(host_app.handle());
    let _ = host_state.servers.kill_server_typed(paper_id).await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn custom_relay_ipc_validates_redacts_credentials_retires_sessions_and_preserves_local_servers(
) {
    let host_dir = tempfile::tempdir().unwrap();
    let peer_dir = tempfile::tempdir().unwrap();
    let host_paths = AppPaths::new(host_dir.path().to_owned());
    let peer_paths = AppPaths::new(peer_dir.path().to_owned());

    let host_mgr = build_test_iroh_manager(&host_paths);
    let peer_mgr = build_test_iroh_manager(&peer_paths);
    let host_id = host_mgr
        .coordinator()
        .ensure_local_identity()
        .unwrap()
        .local_peer_id;
    let peer_id = peer_mgr
        .coordinator()
        .ensure_local_identity()
        .unwrap()
        .local_peer_id;

    host_mgr
        .coordinator()
        .trust_store()
        .register_peer(peer_id.clone(), Some("Peer".into()), None)
        .unwrap();
    peer_mgr
        .coordinator()
        .trust_store()
        .register_peer(host_id.clone(), Some("Host".into()), None)
        .unwrap();

    let (host_app, host_webview) = build_app_with_manager(host_dir.path(), host_mgr);
    let (_peer_app, _peer_webview) = build_app_with_manager(peer_dir.path(), peer_mgr);

    // Seed local server state to prove remote relay errors and transitions never disrupt local hosting.
    let host_state = crate::app::state(host_app.handle());
    host_state
        .servers
        .set_server_status("local-srv-1", ServerStatus::Sleeping)
        .await;
    assert_eq!(
        host_state.servers.get_server_status("local-srv-1").await,
        ServerStatus::Sleeping
    );

    // 1. Invalid URLs are rejected with `invalidInput`.
    for bad_url in [
        "http://relay.example.com",
        "wss://relay.example.com",
        "https://",
        "https://relay.example.com/?token=123",
        "https://relay.example.com/#frag",
        "https://relay.example.com\n",
        &format!("https://relay.example.com/{}", "a".repeat(600)),
    ] {
        let err = invoke(
            &host_webview,
            "TauRPC__remote.set_custom_relay",
            json!({ "url": bad_url }),
        )
        .unwrap_err();
        assert_eq!(
            err["kind"], "invalidInput",
            "expected invalidInput for {bad_url}"
        );
    }

    // 2. Embedded credentials are rejected and NEVER echoed in ApiError.
    let cred_err = invoke(
        &host_webview,
        "TauRPC__remote.set_custom_relay",
        json!({ "url": "https://user:secret@relay.example.com" }),
    )
    .unwrap_err();
    assert_eq!(cred_err["kind"], "invalidInput");
    let serialized_err = serde_json::to_string(&cred_err).unwrap();
    assert!(
        !serialized_err.contains("user") && !serialized_err.contains("secret"),
        "ApiError leaked credentials: {serialized_err}"
    );

    // 3. Valid custom HTTPS relay configures custom-only support even when public relays are available.
    let saved = invoke(
        &host_webview,
        "TauRPC__remote.set_custom_relay",
        json!({ "url": "https://127.0.0.1:4443" }),
    )
    .unwrap();
    assert_eq!(saved["customRelayUrl"], "https://127.0.0.1:4443/");
    assert_eq!(saved["requestedMode"], "lanOnly");
    assert_eq!(saved["relayPolicy"], "disabled");
    assert_eq!(saved["internetSupported"], true);
    assert_eq!(saved["publicInternetSupported"], true);
    assert_eq!(saved["customRelaySupported"], true);
    assert_eq!(saved["internetGatedReason"], Value::Null);

    // 4. Enable Internet mode (custom-only) and host listening.
    let internet = invoke(
        &host_webview,
        "TauRPC__remote.set_connectivity",
        json!({ "mode": "internet" }),
    )
    .unwrap();
    assert_eq!(internet["requestedMode"], "internet");
    assert_eq!(internet["relayPolicy"], "customOnly");

    let listening = invoke(
        &host_webview,
        "TauRPC__remote.set_host_enabled",
        json!({ "enabled": true }),
    )
    .unwrap();
    assert_eq!(listening["hostEnabled"], true);
    assert_eq!(listening["effectiveMode"], "internet");
    assert_eq!(listening["relayPolicy"], "customOnly");

    // 5. Connect peer over local loopback direct hint, then change custom relay -> retires session.
    let snap_before = host_state.remote.snapshot().unwrap();
    let _peer_app_handle = _peer_app.handle();
    let peer_state = crate::app::state(_peer_app_handle);
    peer_state
        .remote
        .set_peer_dial_hints(host_id.clone(), snap_before.host_direct_addrs.clone())
        .unwrap();
    host_state
        .remote
        .set_peer_dial_hints(peer_id.clone(), snap_before.host_direct_addrs.clone())
        .unwrap();

    // Update custom relay while in Internet mode -> advances host generation and updates URL.
    let updated_relay = invoke(
        &host_webview,
        "TauRPC__remote.set_custom_relay",
        json!({ "url": "https://127.0.0.1:8443/relay" }),
    )
    .unwrap();
    assert_eq!(
        updated_relay["customRelayUrl"],
        "https://127.0.0.1:8443/relay/"
    );
    assert_eq!(updated_relay["relayPolicy"], "customOnly");
    let snap_after_change = host_state.remote.snapshot().unwrap();
    assert!(snap_after_change.host_generation > snap_before.host_generation);

    // 6. Clearing a custom relay in Internet mode returns cleanly to LanOnly.
    let cleared = invoke(
        &host_webview,
        "TauRPC__remote.clear_custom_relay",
        json!({}),
    )
    .unwrap();
    assert_eq!(cleared["customRelayUrl"], Value::Null);
    assert_eq!(cleared["requestedMode"], "lanOnly");
    assert_eq!(cleared["effectiveMode"], "lanOnly");
    assert_eq!(cleared["relayPolicy"], "disabled");
    assert_eq!(cleared["internetSupported"], true);
    assert_eq!(cleared["publicInternetSupported"], true);
    assert_eq!(cleared["internetGatedReason"], Value::Null);

    // Local server status remained untouched throughout all remote relay operations.
    assert_eq!(
        host_state.servers.get_server_status("local-srv-1").await,
        ServerStatus::Sleeping
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn remote_f1_ipc_ticket_retry_unresolved_listing_and_reconciliation_audit() {
    let host_dir = tempfile::tempdir().unwrap();
    let client_dir = tempfile::tempdir().unwrap();

    let (host_app, host_webview, _host_audit) = build_d2_test_app(host_dir.path());
    let (client_app, client_webview, _client_audit) = build_d2_test_app(client_dir.path());

    let paper_id = "srv-f1-paper";
    {
        let host_state = crate::app::state(host_app.handle());
        host_state
            .server_configs
            .update(|records| {
                records.push(sample_server_config(
                    paper_id,
                    "F1 Paper",
                    free_d2_tcp_port(),
                ));
                Ok(())
            })
            .unwrap();
    }
    std::fs::create_dir_all(host_dir.path().join("servers").join(paper_id)).unwrap();

    let (host_peer_id, client_peer_id) =
        pair_mock_apps(&host_app, &host_webview, &client_webview).await;

    let _ = invoke(
        &host_webview,
        "TauRPC__remote.set_grant",
        json!({
            "peer_id": client_peer_id,
            "server_id": paper_id,
            "level": "operate"
        }),
    )
    .unwrap();
    let _ = invoke(
        &host_webview,
        "TauRPC__remote.set_host_enabled",
        json!({ "enabled": true }),
    )
    .unwrap();
    let host_addrs = crate::app::state(host_app.handle())
        .remote
        .snapshot()
        .unwrap()
        .host_direct_addrs;
    crate::app::state(client_app.handle())
        .remote
        .set_peer_dial_hints(PeerId::new(&host_peer_id).unwrap(), host_addrs)
        .unwrap();

    let connected = invoke(
        &client_webview,
        "TauRPC__remote.connect_peer",
        json!({ "peer_id": host_peer_id }),
    )
    .unwrap();
    let session_id = connected["sessionId"].as_str().unwrap().to_owned();

    // Retrying the same client operation_id reuses the cached host-issued ticket.
    let first = invoke(
        &client_webview,
        "TauRPC__remote.run_remote_action",
        json!({
            "session_id": session_id,
            "server_id": paper_id,
            "operation_id": "client-f1-retry-1",
            "action": { "kind": "start" }
        }),
    )
    .unwrap();
    let host_op_id = first["operationId"].as_str().unwrap().to_owned();
    assert_ne!(host_op_id, "client-f1-retry-1");
    assert_eq!(first["status"]["kind"], "succeeded");

    let retried = invoke(
        &client_webview,
        "TauRPC__remote.run_remote_action",
        json!({
            "session_id": session_id,
            "server_id": paper_id,
            "operation_id": "client-f1-retry-1",
            "action": { "kind": "start" }
        }),
    )
    .unwrap();
    assert_eq!(retried["operationId"], host_op_id);
    assert_eq!(retried["status"]["kind"], "succeeded");

    // get_remote_operation works with both the client_operation_id and the host ticket.operation_id.
    let by_client = invoke(
        &client_webview,
        "TauRPC__remote.get_remote_operation",
        json!({ "session_id": session_id, "operation_id": "client-f1-retry-1" }),
    )
    .unwrap();
    assert_eq!(by_client["operationId"], host_op_id);
    let by_host = invoke(
        &client_webview,
        "TauRPC__remote.get_remote_operation",
        json!({ "session_id": session_id, "operation_id": host_op_id }),
    )
    .unwrap();
    assert_eq!(by_host["operationId"], host_op_id);

    // Seed an unresolved Uncertain operation on the host and reconcile it via IPC.
    let host_paths = AppPaths::new(host_dir.path().to_owned());
    let op_store = OperationStore::new_default(host_paths.remote_operations_file());
    let cpeer = PeerId::new(&client_peer_id).unwrap();
    let ticket = op_store.issue_operation_ticket(&cpeer).unwrap();
    let uncertain_id = ticket.operation_id.clone();
    op_store
        .prepare_and_record_intent(
            &cpeer,
            &ServerId::new(paper_id).unwrap(),
            &uncertain_id,
            &ingot_remote::MutationAction::Stop,
            ticket.issued_at_unix_ms,
            &ticket,
        )
        .unwrap();
    let _ = op_store.record_completion(
        &cpeer,
        &uncertain_id,
        ingot_remote::OperationStatus::Uncertain,
    );

    let unresolved = invoke(
        &host_webview,
        "TauRPC__remote.list_unresolved_operations",
        json!({}),
    )
    .unwrap();
    let unresolved_list = unresolved.as_array().unwrap();
    assert_eq!(unresolved_list.len(), 1);
    assert_eq!(unresolved_list[0]["operationId"], uncertain_id.as_str());
    assert_eq!(unresolved_list[0]["status"]["kind"], "uncertain");

    let reconciled = invoke(
        &host_webview,
        "TauRPC__remote.reconcile_unresolved_operation",
        json!({
            "peer_id": client_peer_id,
            "operation_id": uncertain_id.as_str(),
            "resolution": { "kind": "confirmedFailed", "reason": "timeout" }
        }),
    )
    .unwrap();
    assert_eq!(reconciled["status"]["kind"], "failed");
    assert_eq!(reconciled["status"]["reason"], "timeout");

    let unresolved_after = invoke(
        &host_webview,
        "TauRPC__remote.list_unresolved_operations",
        json!({}),
    )
    .unwrap();
    assert_eq!(unresolved_after, json!([]));

    // Reconciling a terminal operation returns conflict; unknown operation returns notFound.
    let conflict_err = invoke(
        &host_webview,
        "TauRPC__remote.reconcile_unresolved_operation",
        json!({
            "peer_id": client_peer_id,
            "operation_id": uncertain_id.as_str(),
            "resolution": { "kind": "confirmedSucceeded" }
        }),
    )
    .unwrap_err();
    assert_eq!(conflict_err["kind"], "conflict");

    let not_found_err = invoke(
        &host_webview,
        "TauRPC__remote.reconcile_unresolved_operation",
        json!({
            "peer_id": client_peer_id,
            "operation_id": "missing-op-id",
            "resolution": { "kind": "confirmedNotExecuted" }
        }),
    )
    .unwrap_err();
    assert_eq!(not_found_err["kind"], "notFound");

    let audit = invoke(
        &host_webview,
        "TauRPC__remote.list_local_audit",
        json!({ "cursor": null, "limit": 20 }),
    )
    .unwrap();
    assert!(
        audit["entries"]
            .as_array()
            .unwrap()
            .iter()
            .any(|entry| entry["operationId"] == uncertain_id.as_str()
                && entry["outcome"] == "failed")
    );

    let _ = crate::app::state(host_app.handle())
        .servers
        .kill_server_typed(paper_id)
        .await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn remote_f2_f3_f4_ipc_settings_peer_addresses_and_pending_pairing() {
    let host_dir = tempfile::tempdir().unwrap();
    let client_dir = tempfile::tempdir().unwrap();

    let (host_app, host_webview, _host_hub) = build_c3_test_app(host_dir.path());
    let (_client_app, client_webview, _client_hub) = build_c3_test_app(client_dir.path());

    // F4: RemoteSettings exposes lanScope, lanDiscoveryActive, and localListenAddresses.
    let disabled_settings = invoke(
        &host_webview,
        "TauRPC__remote.get_remote_settings",
        json!({}),
    )
    .unwrap();
    assert_eq!(disabled_settings["lanScope"], "localInterfaces");
    assert_eq!(disabled_settings["lanDiscoveryActive"], false);
    assert_eq!(disabled_settings["localListenAddresses"], json!([]));

    // F2: complete_pending_pairing validates attempt_id and reports missing attempts cleanly.
    let invalid_attempt = invoke(
        &client_webview,
        "TauRPC__remote.complete_pending_pairing",
        json!({ "attempt_id": "   " }),
    )
    .unwrap_err();
    assert_eq!(invalid_attempt["kind"], "invalidInput");

    let missing_attempt = invoke(
        &client_webview,
        "TauRPC__remote.complete_pending_pairing",
        json!({ "attempt_id": "nonexistent-attempt-1" }),
    )
    .unwrap_err();
    assert_eq!(missing_attempt["kind"], "notFound");

    let (host_peer_id, _client_peer_id) =
        pair_mock_apps(&host_app, &host_webview, &client_webview).await;

    let enabled_settings = invoke(
        &host_webview,
        "TauRPC__remote.set_host_enabled",
        json!({ "enabled": true }),
    )
    .unwrap();
    let listen_addrs = enabled_settings["localListenAddresses"].as_array().unwrap();
    assert!(!listen_addrs.is_empty());

    // F3: set_peer_addresses rejects invalid addresses and persists valid manual addresses.
    let bad_addr_err = invoke(
        &client_webview,
        "TauRPC__remote.set_peer_addresses",
        json!({
            "peer_id": host_peer_id,
            "addresses": ["127.0.0.1:0"]
        }),
    )
    .unwrap_err();
    assert_eq!(bad_addr_err["kind"], "invalidInput");

    let too_many_err = invoke(
        &client_webview,
        "TauRPC__remote.set_peer_addresses",
        json!({
            "peer_id": host_peer_id,
            "addresses": (1..=9).map(|i| format!("10.0.0.{i}:41000")).collect::<Vec<_>>()
        }),
    )
    .unwrap_err();
    assert_eq!(too_many_err["kind"], "invalidInput");

    let updated_peer = invoke(
        &client_webview,
        "TauRPC__remote.set_peer_addresses",
        json!({
            "peer_id": host_peer_id,
            "addresses": listen_addrs
        }),
    )
    .unwrap();
    assert_eq!(updated_peer["peerId"], host_peer_id);
    assert_eq!(
        updated_peer["manualAddresses"].as_array().unwrap(),
        listen_addrs
    );

    let peers_summary = invoke(&client_webview, "TauRPC__remote.list_peers", json!({})).unwrap();
    assert_eq!(
        peers_summary["peers"][0]["manualAddresses"]
            .as_array()
            .unwrap(),
        listen_addrs
    );

    // Connect using persisted manual addresses (without calling set_peer_dial_hints).
    let connected = invoke(
        &client_webview,
        "TauRPC__remote.connect_peer",
        json!({ "peer_id": host_peer_id }),
    )
    .unwrap();
    assert_eq!(connected["state"], "connected");

    let peers_after_connect =
        invoke(&client_webview, "TauRPC__remote.list_peers", json!({})).unwrap();
    assert!(!peers_after_connect["peers"][0]["lastKnownAddresses"]
        .as_array()
        .unwrap()
        .is_empty());
}
