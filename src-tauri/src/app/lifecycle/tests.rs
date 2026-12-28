use super::*;
use std::sync::{atomic::AtomicUsize, Arc};

#[test]
fn every_non_stopped_server_blocks_quitting_and_only_sleeping_is_marked_as_sleeping() {
    use ingot_server::ServerStatus;
    assert!(quit_blocker("id".into(), "name".into(), ServerStatus::Stopped).is_none());
    for status in [
        ServerStatus::Starting,
        ServerStatus::Running,
        ServerStatus::Stopping,
        ServerStatus::Sleeping,
    ] {
        let blocker = quit_blocker("id".into(), "name".into(), status.clone()).unwrap();
        assert_eq!(blocker.server_id, "id");
        assert_eq!(blocker.name, "name");
        assert_eq!(blocker.sleeping, status == ServerStatus::Sleeping);
    }
}

#[tokio::test]
async fn concurrent_adoption_runs_once_and_another_application_can_adopt_independently() {
    let lifecycle = LifecycleState::default();
    let runs = AtomicUsize::new(0);
    let adopt = || async {
        runs.fetch_add(1, Ordering::SeqCst);
        tokio::task::yield_now().await;
    };
    tokio::join!(
        lifecycle.adopt_games_once(adopt),
        lifecycle.adopt_games_once(adopt)
    );
    lifecycle.adopt_games_once(adopt).await;
    assert_eq!(runs.load(Ordering::SeqCst), 1);
    LifecycleState::default().adopt_games_once(adopt).await;
    assert_eq!(runs.load(Ordering::SeqCst), 2);
}

#[tokio::test]
async fn cancelled_adoption_can_retry_then_stays_completed() {
    let lifecycle = Arc::new(LifecycleState::default());
    let initial = lifecycle.clone();
    let (started, ready) = tokio::sync::oneshot::channel();
    let task = tokio::spawn(async move {
        initial
            .adopt_games_once(|| async {
                started.send(()).unwrap();
                std::future::pending::<()>().await;
            })
            .await;
    });
    ready.await.unwrap();
    task.abort();
    assert!(task.await.unwrap_err().is_cancelled());
    let runs = AtomicUsize::new(0);
    let adopt = || async {
        runs.fetch_add(1, Ordering::SeqCst);
    };
    lifecycle.adopt_games_once(adopt).await;
    lifecycle.adopt_games_once(adopt).await;
    assert_eq!(runs.load(Ordering::SeqCst), 1);
}

fn leftover_entry() -> crate::running::Entry {
    crate::running::Entry {
        id: "server".into(),
        pid: 10,
        started_at: 20,
        proc_start: 30,
    }
}

#[tokio::test]
async fn failed_leftover_termination_preserves_the_discovery_record_and_cause() {
    let acknowledged = Arc::new(std::sync::atomic::AtomicBool::new(false));
    let saved = acknowledged.clone();
    let error = stop_leftover_owned(
        leftover_entry(),
        |_| async {
            Err(ingot_core::process_tree::TerminationError::Spawn {
                pid: 10,
                source: std::io::ErrorKind::PermissionDenied.into(),
            })
        },
        move |_| {
            saved.store(true, Ordering::SeqCst);
        },
    )
    .await
    .unwrap_err();
    assert!(matches!(error,
        LifecycleError::Termination(ingot_core::process_tree::TerminationError::Spawn { pid: 10, ref source })
            if source.kind() == std::io::ErrorKind::PermissionDenied));
    assert!(!acknowledged.load(Ordering::SeqCst));
    assert!(std::error::Error::source(&error).is_some());
}

#[tokio::test]
async fn cancelled_leftover_caller_does_not_abandon_termination_acknowledgement() {
    let original = leftover_entry();
    let expected = original.clone();
    let (entered, ready) = tokio::sync::oneshot::channel();
    let (release, released) = tokio::sync::oneshot::channel();
    let (acknowledged, done) = tokio::sync::oneshot::channel();
    let caller = tokio::spawn(stop_leftover_owned(
        original,
        move |identity| async move {
            assert_eq!(identity.pid(), 10);
            assert_eq!(identity.start(), 30);
            entered.send(()).unwrap();
            released.await.unwrap();
            Ok(())
        },
        move |entry| {
            acknowledged.send(entry).unwrap();
        },
    ));
    ready.await.unwrap();
    caller.abort();
    assert!(caller.await.unwrap_err().is_cancelled());
    release.send(()).unwrap();
    assert_eq!(done.await.unwrap(), expected);
}

#[tokio::test]
async fn shutdown_batch_waits_for_every_server_and_retains_all_failures() {
    use ingot_server::process::ProcessError;
    let finished = Arc::new(AtomicUsize::new(0));
    let completed = finished.clone();
    let jobs = vec![
        ShutdownJob {
            server_id: "unwritable".into(),
            work: tokio::spawn(async {
                Err(ProcessError::StdinWrite(
                    std::io::ErrorKind::BrokenPipe.into(),
                ))
            }),
        },
        ShutdownJob {
            server_id: "stopped".into(),
            work: tokio::spawn(async move {
                completed.fetch_add(1, Ordering::SeqCst);
                Ok(())
            }),
        },
        ShutdownJob {
            server_id: "unconfirmed".into(),
            work: tokio::spawn(async {
                Err(ProcessError::ShutdownTimeout {
                    server_id: "unconfirmed".into(),
                    timeout: std::time::Duration::from_secs(3),
                })
            }),
        },
    ];
    let error = collect_shutdowns(jobs).await.unwrap_err();
    let LifecycleError::Servers(failures) = error else {
        panic!("Expected shutdown failures");
    };
    assert_eq!(finished.load(Ordering::SeqCst), 1);
    assert_eq!(failures.0.len(), 2);
    assert_eq!(failures.0[0].server_id, "unwritable");
    assert!(
        matches!(failures.0[0].source, ProcessError::StdinWrite(ref source) if source.kind() == std::io::ErrorKind::BrokenPipe)
    );
    assert_eq!(failures.0[1].server_id, "unconfirmed");
    assert!(matches!(
        failures.0[1].source,
        ProcessError::ShutdownTimeout { .. }
    ));
}

#[tokio::test]
async fn shutdown_batch_reports_abandoned_worker_instead_of_success() {
    let work = tokio::spawn(std::future::pending::<
        Result<(), ingot_server::process::ProcessError>,
    >());
    work.abort();
    let result = collect_shutdowns(vec![ShutdownJob {
        server_id: "worker".into(),
        work,
    }])
    .await;
    let Err(LifecycleError::Servers(failures)) = result else {
        panic!("Expected worker failure");
    };
    assert_eq!(failures.0[0].server_id, "worker");
    assert!(
        matches!(failures.0[0].source, ingot_server::process::ProcessError::ShutdownWorker(ref source) if source.is_cancelled())
    );
}

mod remote_lifecycle_tests {
    use super::*;
    use crate::app::remote::AppRemoteManager;
    use crate::app::{AppPaths, AppState};
    use ingot_remote::{
        BoxFuture, ConnectivityMode, ConnectivityPolicy, DeviceSeed, HostState, HostStreamHub,
        HostUnavailableReason, IdentitySecretStore, IdentityVaultAdapter, IdentityVaultError,
        IrohIdentityKeyProvider, IrohTransport, LocalTrustStorage, PeerDialTarget, PeerId,
        PendingIncoming, RemoteClientEndpoint, RemoteConnection, RemoteError, RemoteHostEndpoint,
        RemoteManager, RemoteRuntimeSnapshot, RemoteTransport, RemoteTrustCoordinator,
        RemoteTrustPaths, TransportError, TrustStore,
    };
    use std::collections::HashMap;
    use std::net::SocketAddr;
    use std::sync::Mutex;
    use std::time::Duration;
    use tauri::{test::MockRuntime, Listener, Manager};

    #[derive(Default, Clone)]
    struct MemoryVaultStore {
        entries: Arc<Mutex<HashMap<(String, String), String>>>,
    }

    impl IdentitySecretStore for MemoryVaultStore {
        fn read(&self, service: &str, entry: &str) -> Result<Option<String>, IdentityVaultError> {
            Ok(self
                .entries
                .lock()
                .unwrap()
                .get(&(service.to_owned(), entry.to_owned()))
                .cloned())
        }

        fn write(
            &self,
            service: &str,
            entry: &str,
            secret: &str,
        ) -> Result<(), IdentityVaultError> {
            self.entries
                .lock()
                .unwrap()
                .insert((service.to_owned(), entry.to_owned()), secret.to_owned());
            Ok(())
        }

        fn delete(&self, service: &str, entry: &str) -> Result<(), IdentityVaultError> {
            self.entries
                .lock()
                .unwrap()
                .remove(&(service.to_owned(), entry.to_owned()));
            Ok(())
        }
    }

    type TestTrustCoordinator =
        RemoteTrustCoordinator<MemoryVaultStore, IrohIdentityKeyProvider, LocalTrustStorage>;

    fn build_iroh_app(
        dir: &std::path::Path,
    ) -> (
        tauri::App<MockRuntime>,
        tauri::WebviewWindow<MockRuntime>,
        Arc<TestTrustCoordinator>,
    ) {
        let paths = AppPaths::new(dir.to_owned());
        let trust_paths =
            RemoteTrustPaths::new(paths.remote_trust_file(), paths.remote_deny_journal_file());
        let trust_store = TrustStore::new(trust_paths);
        let vault = IdentityVaultAdapter::new_remote_default(MemoryVaultStore::default());
        let coordinator = Arc::new(RemoteTrustCoordinator::new(
            vault,
            IrohIdentityKeyProvider,
            trust_store,
        ));
        let policy = ConnectivityPolicy::default();
        let transport = Arc::new(IrohTransport::new(policy.clone()));

        let app = tauri::test::mock_builder()
            .build(tauri::test::mock_context(tauri::test::noop_assets()))
            .unwrap();
        let mut state = AppState::new(paths).unwrap();
        let catalog = Arc::new(crate::app::remote::AppHostCatalogAdapter::new(
            state.server_configs.clone(),
            state.servers.clone(),
            state.supervisor.clone(),
        ));
        let stream_hub = Arc::new(HostStreamHub::new());
        let manager = RemoteManager::new(coordinator.clone(), transport, policy)
            .with_host_catalog_and_hub(catalog, stream_hub);
        state.remote = AppRemoteManager::from_manager(manager);
        app.manage(state);
        let window = tauri::WebviewWindowBuilder::new(&app, "main", Default::default())
            .build()
            .unwrap();
        (app, window, coordinator)
    }

    fn build_test_app<S, K, B, T>(
        dir: &std::path::Path,
        manager: RemoteManager<S, K, B, T>,
    ) -> (tauri::App<MockRuntime>, tauri::WebviewWindow<MockRuntime>)
    where
        S: IdentitySecretStore + 'static,
        K: ingot_remote::IdentityKeyProvider + 'static,
        B: ingot_remote::TrustStorageBackend + 'static,
        T: RemoteTransport + 'static,
    {
        let app = tauri::test::mock_builder()
            .build(tauri::test::mock_context(tauri::test::noop_assets()))
            .unwrap();
        let mut state = AppState::new(AppPaths::new(dir.to_owned())).unwrap();
        state.remote = AppRemoteManager::from_manager(manager);
        app.manage(state);
        let window = tauri::WebviewWindowBuilder::new(&app, "main", Default::default())
            .build()
            .unwrap();
        (app, window)
    }

    async fn setup_paired_host_and_client(
        host_dir: &std::path::Path,
        client_dir: &std::path::Path,
    ) -> (
        tauri::App<MockRuntime>,
        tauri::WebviewWindow<MockRuntime>,
        tauri::App<MockRuntime>,
        PeerId,
    ) {
        let (host_app, host_window, host_coord) = build_iroh_app(host_dir);
        let (client_app, _client_window, client_coord) = build_iroh_app(client_dir);

        let host_id = host_coord.ensure_local_identity().unwrap().local_peer_id;
        let client_id = client_coord.ensure_local_identity().unwrap().local_peer_id;
        host_coord
            .trust_store()
            .register_peer(client_id, Some("Viewer".to_owned()), Some(1_000))
            .unwrap();
        client_coord
            .trust_store()
            .register_peer(host_id.clone(), Some("Host".to_owned()), Some(1_000))
            .unwrap();

        let host_state = host_app.state::<AppState>();
        let client_state = client_app.state::<AppState>();

        let host_snapshot = host_state.remote.enable_host().await.unwrap();
        assert_eq!(host_snapshot.host_state, HostState::Listening);

        client_state
            .remote
            .set_peer_dial_hints(host_id.clone(), host_snapshot.host_direct_addrs)
            .unwrap();
        client_state
            .remote
            .connect_peer(host_id.clone())
            .await
            .unwrap();

        tokio::time::timeout(Duration::from_secs(5), async {
            loop {
                let snap = host_state.remote.snapshot().unwrap();
                if snap.active_inbound_sessions == 1 {
                    break;
                }
                tokio::time::sleep(Duration::from_millis(10)).await;
            }
        })
        .await
        .expect("inbound session should register on host");

        (host_app, host_window, client_app, host_id)
    }

    fn snapshot_with(
        host_state: HostState,
        active_inbound_sessions: usize,
        active_outbound_sessions: usize,
    ) -> RemoteRuntimeSnapshot {
        RemoteRuntimeSnapshot {
            host_state,
            requested_mode: ConnectivityMode::LanOnly,
            effective_mode: matches!(host_state, HostState::Listening)
                .then_some(ConnectivityMode::LanOnly),
            lan_scope: ingot_remote::LanBindScope::LocalInterfaces,
            lan_discovery_active: false,
            local_listen_addrs: Vec::new(),
            custom_relay_url: None,
            relay_policy: ingot_remote::RelayPolicy::Disabled,
            host_generation: 1,
            client_generation: 0,
            pairing_active: false,
            has_host_listener: matches!(host_state, HostState::Listening),
            host_relay_status: None,
            has_client_endpoint: active_outbound_sessions > 0,
            host_direct_addrs: Vec::new(),
            client_direct_addrs: Vec::new(),
            active_inbound_sessions,
            active_outbound_sessions,
        }
    }

    #[test]
    fn window_close_and_explicit_quit_decisions_respect_blockers_and_hosting_state() {
        let listening = snapshot_with(HostState::Listening, 2, 0);
        let starting = snapshot_with(HostState::Starting, 0, 0);
        let outbound_only = snapshot_with(HostState::Disabled, 0, 3);
        let unavailable = snapshot_with(
            HostState::Unavailable(HostUnavailableReason::EndpointBindFailed),
            0,
            1,
        );

        assert_eq!(
            decide_window_close_action(false, Some(&listening), true),
            CloseOrQuitAction::HideToTray
        );
        assert_eq!(
            decide_window_close_action(false, Some(&starting), true),
            CloseOrQuitAction::HideToTray
        );
        assert_eq!(
            decide_window_close_action(false, Some(&listening), false),
            CloseOrQuitAction::QuitNow
        );
        assert_eq!(
            decide_window_close_action(false, Some(&outbound_only), true),
            CloseOrQuitAction::QuitNow
        );
        assert_eq!(
            decide_window_close_action(false, Some(&unavailable), true),
            CloseOrQuitAction::QuitNow
        );
        assert_eq!(
            decide_window_close_action(false, None, true),
            CloseOrQuitAction::QuitNow
        );

        for snap in [&listening, &starting, &outbound_only, &unavailable] {
            assert_eq!(
                decide_window_close_action(true, Some(snap), true),
                CloseOrQuitAction::PromptQuit
            );
        }
        assert_eq!(
            decide_explicit_quit_action(true),
            CloseOrQuitAction::PromptQuit
        );
        assert_eq!(
            decide_explicit_quit_action(false),
            CloseOrQuitAction::QuitNow
        );
    }

    #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
    async fn active_inbound_hosting_survives_window_close_while_outbound_viewer_quits() {
        let host_dir = tempfile::tempdir().unwrap();
        let client_dir = tempfile::tempdir().unwrap();
        let (host_app, _host_window, client_app, _host_id) =
            setup_paired_host_and_client(host_dir.path(), client_dir.path()).await;

        let host_hidden = Arc::new(AtomicBool::new(false));
        let host_hidden_flag = host_hidden.clone();
        let host_exited = Arc::new(AtomicBool::new(false));
        let host_exited_flag = host_exited.clone();
        let host_action = execute_window_close_with_effects_async(
            host_app.handle(),
            move |handle| {
                #[cfg(desktop)]
                crate::tray::hide_main_window(handle);
                host_hidden_flag.store(true, Ordering::SeqCst);
            },
            move |_| {
                host_exited_flag.store(true, Ordering::SeqCst);
            },
        )
        .await;
        assert_eq!(host_action, CloseOrQuitAction::HideToTray);
        assert!(host_hidden.load(Ordering::SeqCst));
        assert!(!host_exited.load(Ordering::SeqCst));
        assert!(!is_quitting(host_app.handle()));

        let host_after = host_app.state::<AppState>().remote.snapshot().unwrap();
        assert_eq!(host_after.host_state, HostState::Listening);
        assert_eq!(host_after.active_inbound_sessions, 1);

        // Outbound-only viewer (`host_state == Disabled`, `active_outbound_sessions == 1`)
        // must never keep the app open on window close.
        let client_before = client_app.state::<AppState>().remote.snapshot().unwrap();
        assert_eq!(client_before.host_state, HostState::Disabled);
        assert_eq!(client_before.active_outbound_sessions, 1);

        let client_hidden = Arc::new(AtomicBool::new(false));
        let client_hidden_flag = client_hidden.clone();
        let client_exited = Arc::new(AtomicBool::new(false));
        let client_exited_flag = client_exited.clone();
        let client_action = execute_window_close_with_effects_async(
            client_app.handle(),
            move |_| {
                client_hidden_flag.store(true, Ordering::SeqCst);
            },
            move |_| {
                client_exited_flag.store(true, Ordering::SeqCst);
            },
        )
        .await;
        assert_eq!(client_action, CloseOrQuitAction::QuitNow);
        assert!(!client_hidden.load(Ordering::SeqCst));
        assert!(client_exited.load(Ordering::SeqCst));
        assert!(is_quitting(client_app.handle()));

        let client_after = client_app.state::<AppState>().remote.snapshot().unwrap();
        assert_eq!(client_after.active_outbound_sessions, 0);
        assert!(!client_after.has_client_endpoint);
    }

    #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
    async fn busy_server_blocker_remains_authoritative_and_cancelled_quit_preserves_remote_session()
    {
        let host_dir = tempfile::tempdir().unwrap();
        let client_dir = tempfile::tempdir().unwrap();
        let (host_app, _host_window, _client_app, _host_id) =
            setup_paired_host_and_client(host_dir.path(), client_dir.path()).await;

        let server_config = ingot_server::ServerConfig {
            id: "srv-1".to_owned(),
            name: "Alpha".to_owned(),
            core: ingot_server::ServerCoreType::Vanilla,
            game_version: "1.21.4".to_owned(),
            build_number: None,
            port: 25565,
            memory_min_mb: 1024,
            memory_max_mb: 2048,
            icon: None,
            java_path: None,
            jvm_args: None,
            auto_start: Some(false),
            sleep_enabled: None,
            idle_timeout_seconds: None,
            internal_port: None,
            playit_enabled: None,
            playit_secret_key: None,
            created_at: 0,
            last_run_at: None,
        };
        std::fs::write(
            host_dir.path().join("servers.json"),
            serde_json::to_vec(&vec![server_config]).unwrap(),
        )
        .unwrap();
        host_app
            .state::<AppState>()
            .servers
            .set_server_status("srv-1", ingot_server::ServerStatus::Sleeping)
            .await;

        let (prompt_tx, prompt_rx) = tokio::sync::oneshot::channel();
        let prompt_tx = Arc::new(Mutex::new(Some(prompt_tx)));
        let _listener = host_app.listen("TauRpc_event", move |event| {
            if let Ok(parsed) = serde_json::from_str::<serde_json::Value>(event.payload()) {
                if parsed["event_name"] == "events.on_quit_requested" {
                    if let Some(tx) = prompt_tx.lock().unwrap().take() {
                        let _ = tx.send(parsed["event"]["input_type"].clone());
                    }
                }
            }
        });

        let exited = Arc::new(AtomicBool::new(false));
        let exited_on_close = exited.clone();
        let hidden_on_close = Arc::new(AtomicBool::new(false));
        let hidden_flag = hidden_on_close.clone();
        // Both window close and explicit tray quit must hit PromptQuit due to busy server.
        assert_eq!(
            execute_window_close_with_effects_async(
                host_app.handle(),
                move |_| {
                    hidden_flag.store(true, Ordering::SeqCst);
                },
                move |_| {
                    exited_on_close.store(true, Ordering::SeqCst);
                },
            )
            .await,
            CloseOrQuitAction::PromptQuit
        );
        assert!(!hidden_on_close.load(Ordering::SeqCst));
        assert!(!exited.load(Ordering::SeqCst));
        let prompt_payload = tokio::time::timeout(Duration::from_secs(2), prompt_rx)
            .await
            .expect("quit prompt event")
            .unwrap();
        assert_eq!(prompt_payload["servers"][0]["serverId"], "srv-1");

        // User cancels quit (does not invoke stop_all_servers / quit_app):
        // hosting and active inbound session remain completely intact.
        assert!(!is_quitting(host_app.handle()));
        let after_cancel = host_app.state::<AppState>().remote.snapshot().unwrap();
        assert_eq!(after_cancel.host_state, HostState::Listening);
        assert_eq!(after_cancel.active_inbound_sessions, 1);

        // Explicit tray quit with busy server also prompts and preserves sessions until confirmed.
        let exited_on_quit = exited.clone();
        assert_eq!(
            execute_quit_request_with_exit_async(host_app.handle(), move |_| {
                exited_on_quit.store(true, Ordering::SeqCst);
            })
            .await,
            CloseOrQuitAction::PromptQuit
        );
        assert!(!exited.load(Ordering::SeqCst));
        assert!(!is_quitting(host_app.handle()));
        assert_eq!(
            host_app
                .state::<AppState>()
                .remote
                .snapshot()
                .unwrap()
                .active_inbound_sessions,
            1
        );

        // Actual exit via stop_all_servers stops the local server AND shuts down remote.
        stop_all_servers(host_app.handle()).await.unwrap();
        assert_eq!(
            host_app
                .state::<AppState>()
                .servers
                .get_server_status("srv-1")
                .await,
            ingot_server::ServerStatus::Stopped
        );
        let after_stop = host_app.state::<AppState>().remote.snapshot().unwrap();
        assert_eq!(after_stop.host_state, HostState::Disabled);
        assert_eq!(after_stop.active_inbound_sessions, 0);
        assert!(!after_stop.has_host_listener);
    }

    #[tokio::test]
    async fn shutdown_remote_with_timeout_bounds_stalled_shutdown() {
        tokio::time::pause();
        let task = tokio::spawn(shutdown_remote_with_timeout(
            std::future::pending::<Result<(), RemoteError>>(),
            Duration::from_secs(7),
        ));
        tokio::task::yield_now().await;
        assert!(!task.is_finished());

        tokio::time::advance(Duration::from_secs(7)).await;
        tokio::time::timeout(Duration::from_secs(1), task)
            .await
            .expect("paused timeout should complete immediately")
            .expect("shutdown wrapper should not panic");
    }

    struct StallingHostEndpoint {
        peer_id: PeerId,
    }

    impl RemoteHostEndpoint for StallingHostEndpoint {
        fn local_peer_id(&self) -> &PeerId {
            &self.peer_id
        }

        fn direct_addrs(&self) -> Vec<SocketAddr> {
            vec!["127.0.0.1:45555".parse().unwrap()]
        }

        fn set_alpns(&self, _alpns: Vec<Vec<u8>>) {}

        fn accept(&self) -> BoxFuture<'_, Option<Box<dyn PendingIncoming>>> {
            Box::pin(std::future::pending())
        }

        fn close(&self, _timeout: Duration) -> BoxFuture<'_, ()> {
            // Simulate a remote viewer / endpoint close that hangs indefinitely.
            Box::pin(std::future::pending())
        }
    }

    struct StallingClientEndpoint {
        peer_id: PeerId,
    }

    impl RemoteClientEndpoint for StallingClientEndpoint {
        fn local_peer_id(&self) -> &PeerId {
            &self.peer_id
        }

        fn direct_addrs(&self) -> Vec<SocketAddr> {
            Vec::new()
        }

        fn connect(
            &self,
            _target: PeerDialTarget,
            _alpn: Vec<u8>,
            _timeout: Duration,
        ) -> BoxFuture<'_, Result<Arc<dyn RemoteConnection>, TransportError>> {
            Box::pin(async { Err(TransportError::ConnectFailed("unused".into())) })
        }

        fn close(&self, _timeout: Duration) -> BoxFuture<'_, ()> {
            Box::pin(std::future::pending())
        }
    }

    struct StallingCloseTransport;

    impl RemoteTransport for StallingCloseTransport {
        type Host = StallingHostEndpoint;
        type Client = StallingClientEndpoint;

        fn bind_host(
            &self,
            seed: &DeviceSeed,
            _mode: ConnectivityMode,
            _alpns: Vec<Vec<u8>>,
        ) -> BoxFuture<'_, Result<Self::Host, TransportError>> {
            use ingot_remote::IdentityKeyProvider;
            let peer_id = IrohIdentityKeyProvider.derive_peer_id(seed).unwrap();
            Box::pin(async move { Ok(StallingHostEndpoint { peer_id }) })
        }

        fn bind_client(
            &self,
            seed: &DeviceSeed,
            _mode: ConnectivityMode,
        ) -> BoxFuture<'_, Result<Self::Client, TransportError>> {
            use ingot_remote::IdentityKeyProvider;
            let peer_id = IrohIdentityKeyProvider.derive_peer_id(seed).unwrap();
            Box::pin(async move { Ok(StallingClientEndpoint { peer_id }) })
        }
    }

    #[tokio::test]
    async fn actual_exit_stops_admission_and_finishes_bounded_when_remote_close_stalls() {
        tokio::time::pause();
        let dir = tempfile::tempdir().unwrap();
        let paths = AppPaths::new(dir.path().to_owned());
        let trust_paths =
            RemoteTrustPaths::new(paths.remote_trust_file(), paths.remote_deny_journal_file());
        let trust_store = TrustStore::new(trust_paths);
        let vault = IdentityVaultAdapter::new_remote_default(MemoryVaultStore::default());
        let coordinator = Arc::new(RemoteTrustCoordinator::new(
            vault,
            IrohIdentityKeyProvider,
            trust_store,
        ));
        let policy = ConnectivityPolicy {
            shutdown_timeout: Duration::from_millis(50),
            ..ConnectivityPolicy::default()
        };
        let manager = RemoteManager::new(coordinator, Arc::new(StallingCloseTransport), policy);
        let (app, _window) = build_test_app(dir.path(), manager);

        let enabled = app.state::<AppState>().remote.enable_host().await.unwrap();
        assert_eq!(enabled.host_state, HostState::Listening);
        assert!(enabled.has_host_listener);

        let exited = Arc::new(AtomicBool::new(false));
        let exited_flag = exited.clone();
        let handle = app.handle().clone();
        let exit_task = tokio::spawn(async move {
            execute_quit_request_with_exit_async(&handle, move |_| {
                exited_flag.store(true, Ordering::SeqCst);
            })
            .await
        });

        tokio::task::yield_now().await;
        // Admission stops immediately even before the stalled close future times out.
        let during_shutdown = app.state::<AppState>().remote.snapshot().unwrap();
        assert_eq!(during_shutdown.host_state, HostState::Disabled);
        assert!(!during_shutdown.has_host_listener);
        assert!(!exit_task.is_finished());

        let expected_bound = remote_shutdown_timeout(app.state::<AppState>().remote.policy());
        tokio::time::advance(expected_bound).await;
        let action = tokio::time::timeout(Duration::from_secs(1), exit_task)
            .await
            .expect("actual exit must not hang on stalled remote shutdown")
            .unwrap();
        assert_eq!(action, CloseOrQuitAction::QuitNow);
        assert!(exited.load(Ordering::SeqCst));
        assert!(is_quitting(app.handle()));
    }
}
