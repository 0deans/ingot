use std::collections::HashMap;
use std::future::Future;
use std::path::Path;
use std::pin::Pin;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use ingot_core::metadata::MetadataRepository;
use ingot_remote::identity::{IdentitySecretStore, IdentityVaultAdapter, IdentityVaultError};
use ingot_remote::{
    ActionCategory, AuditLog, BoxFuture, CancelToken, ControlChannelHandler, ControlClientError,
    ControlRequest, ControlRequestEnvelope, ControlResponse, ControlResponseEnvelope,
    ControlResponseResult, CoordinatorPolicySource, EffectFailureKind, GrantLevel,
    HostCatalogSource, HostControlChannelHandler, HostReadError, HostStreamHub,
    IrohIdentityKeyProvider, LogDrainItem, MutationAction, OperationCoordinator, OperationId,
    OperationStatus, OperationStore, PeerId, QueuedLogLine, ReconciliationResolution,
    RemoteBiStream, RemoteConnection, RemoteControlClient, RemoteLogSeverity, RemoteProtocol,
    RemoteRecvStream, RemoteSendStream, RemoteServerStatus, RemoteTrustCoordinator,
    RemoteTrustPaths, RemoteWireError, RequestId, ServerId, SessionContext, SessionId,
    SupportedActions, TransportError, TrustStore, DEFAULT_CONTROL_DEADLINE_MS, MAX_FRAME_BYTES,
    MAX_LOG_QUEUE_LINES,
};
use ingot_server::process::{
    claim_server_launch, launch_claimed_server, ProcessError, ServerCommandBuilder,
    ServerLaunchContext, ServerLifecycleHooks,
};
use ingot_server::{
    ServerConfig, ServerCoreType, ServerLogEvent, ServerProcessManager, ServerStatus,
    ServerStatusEvent, ServerSupervisorManager,
};

use super::catalog::AppHostCatalogAdapter;

const TEST_TIMEOUT: Duration = Duration::from_secs(10);

#[test]
#[ignore = "child process fixture spawned by app::remote::tests"]
fn fixture_ready_child() {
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
#[ignore = "child process fixture spawned by app::remote::tests"]
fn fixture_booting_child() {
    println!("[12:00:00 INFO]: Loading libraries, please wait...");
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
#[ignore = "child process fixture spawned by app::remote::tests"]
fn fixture_echo_command_child() {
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

struct ChildTestCommand(&'static str);

impl ServerCommandBuilder for ChildTestCommand {
    fn build_command(
        &self,
        _data_dir: &Path,
        _client: &reqwest::Client,
        _config: &ServerConfig,
        _server_dir: &Path,
        _step: Arc<dyn Fn(&str) + Send + Sync>,
    ) -> Pin<Box<dyn Future<Output = Result<tokio::process::Command, ProcessError>> + Send>> {
        let test_name = self.0;
        Box::pin(async move {
            let mut command = tokio::process::Command::new(std::env::current_exe()?);
            command.args(["--ignored", "--exact", test_name, "--nocapture"]);
            Ok(command)
        })
    }
}

struct NoopHooks;

impl ServerLifecycleHooks for NoopHooks {
    fn on_process_started(&self, _server_id: &str, _pid: u32, _started_at: u64) {}
    fn on_process_exited(&self, _server_id: &str, _pid: u32) {}
    fn on_crash(&self, _crash: ingot_artifacts::crash::CrashReport) {}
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

    fn write(&self, service: &str, entry: &str, secret: &str) -> Result<(), IdentityVaultError> {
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

struct DuplexSend(tokio::io::WriteHalf<tokio::io::DuplexStream>);

impl tokio::io::AsyncWrite for DuplexSend {
    fn poll_write(
        mut self: Pin<&mut Self>,
        cx: &mut std::task::Context<'_>,
        buf: &[u8],
    ) -> std::task::Poll<Result<usize, std::io::Error>> {
        Pin::new(&mut self.0).poll_write(cx, buf)
    }

    fn poll_flush(
        mut self: Pin<&mut Self>,
        cx: &mut std::task::Context<'_>,
    ) -> std::task::Poll<Result<(), std::io::Error>> {
        Pin::new(&mut self.0).poll_flush(cx)
    }

    fn poll_shutdown(
        mut self: Pin<&mut Self>,
        cx: &mut std::task::Context<'_>,
    ) -> std::task::Poll<Result<(), std::io::Error>> {
        Pin::new(&mut self.0).poll_shutdown(cx)
    }
}

impl RemoteSendStream for DuplexSend {
    fn finish(&mut self) -> Result<(), TransportError> {
        Ok(())
    }
}

struct DuplexConnection {
    peer_id: PeerId,
    incoming_rx: tokio::sync::Mutex<tokio::sync::mpsc::UnboundedReceiver<RemoteBiStream>>,
    outgoing_tx: tokio::sync::mpsc::UnboundedSender<RemoteBiStream>,
    closed: AtomicBool,
    close_notify: tokio::sync::Notify,
}

impl DuplexConnection {
    fn pair(host_peer: PeerId, client_peer: PeerId) -> (Arc<Self>, Arc<Self>) {
        let (c2h_tx, c2h_rx) = tokio::sync::mpsc::unbounded_channel();
        let (h2c_tx, h2c_rx) = tokio::sync::mpsc::unbounded_channel();
        let host = Arc::new(Self {
            peer_id: client_peer,
            incoming_rx: tokio::sync::Mutex::new(c2h_rx),
            outgoing_tx: h2c_tx,
            closed: AtomicBool::new(false),
            close_notify: tokio::sync::Notify::new(),
        });
        let client = Arc::new(Self {
            peer_id: host_peer,
            incoming_rx: tokio::sync::Mutex::new(h2c_rx),
            outgoing_tx: c2h_tx,
            closed: AtomicBool::new(false),
            close_notify: tokio::sync::Notify::new(),
        });
        (host, client)
    }
}

impl RemoteConnection for DuplexConnection {
    fn remote_peer_id(&self) -> &PeerId {
        &self.peer_id
    }

    fn alpn(&self) -> &[u8] {
        ingot_remote::CONTROL_ALPN
    }

    fn export_keying_material(
        &self,
        _label: &[u8],
        _context: &[u8],
        _out: &mut [u8],
    ) -> Result<(), TransportError> {
        Err(TransportError::KeyingMaterialExportFailed("unused".into()))
    }

    fn open_bi(&self) -> BoxFuture<'_, Result<RemoteBiStream, TransportError>> {
        Box::pin(async move {
            let (a, b) = tokio::io::duplex(MAX_FRAME_BYTES * 2);
            let (a_read, a_write) = tokio::io::split(a);
            let (b_read, b_write) = tokio::io::split(b);
            self.outgoing_tx
                .send(RemoteBiStream {
                    send: Box::new(DuplexSend(b_write)),
                    recv: Box::new(b_read) as Box<dyn RemoteRecvStream>,
                })
                .map_err(|_| TransportError::StreamClosed)?;
            Ok(RemoteBiStream {
                send: Box::new(DuplexSend(a_write)),
                recv: Box::new(a_read) as Box<dyn RemoteRecvStream>,
            })
        })
    }

    fn accept_bi(&self) -> BoxFuture<'_, Result<RemoteBiStream, TransportError>> {
        Box::pin(async move {
            let mut rx = self.incoming_rx.lock().await;
            rx.recv().await.ok_or(TransportError::StreamClosed)
        })
    }

    fn close(&self, _code: u32, _reason: &[u8]) {
        self.closed.store(true, Ordering::SeqCst);
        self.close_notify.notify_waiters();
    }

    fn closed(&self) -> BoxFuture<'_, ()> {
        Box::pin(async move {
            loop {
                let notified = self.close_notify.notified();
                if self.is_closed() {
                    return;
                }
                notified.await;
            }
        })
    }

    fn is_closed(&self) -> bool {
        self.closed.load(Ordering::SeqCst)
    }
}

fn sample_config(id: &str, name: &str, core: ServerCoreType, port: u16) -> ServerConfig {
    ServerConfig {
        id: id.to_owned(),
        name: name.to_owned(),
        core,
        game_version: "1.21.4".to_owned(),
        build_number: None,
        port,
        memory_min_mb: 1024,
        memory_max_mb: 2048,
        icon: None,
        java_path: Some("/secret/java/bin/java".to_owned()),
        jvm_args: Some(vec!["-DsecretToken=topsecret".to_owned()]),
        auto_start: None,
        sleep_enabled: Some(true),
        idle_timeout_seconds: Some(600),
        internal_port: Some(if port <= 55000 {
            port + 10000
        } else {
            port - 10000
        }),
        playit_enabled: Some(false),
        playit_secret_key: Some("playit-secret-xyz".to_owned()),
        created_at: 100,
        last_run_at: None,
    }
}

fn peer(fill: char) -> PeerId {
    let raw: String = std::iter::repeat_n(fill, PeerId::HEX_LEN).collect();
    PeerId::new(raw).unwrap()
}

fn sid(raw: &str) -> ServerId {
    ServerId::new(raw).unwrap()
}

async fn launch_fixture_server(
    root: &Path,
    repo: &Arc<MetadataRepository<ServerConfig>>,
    pm: &ServerProcessManager,
    server_id: &str,
    child_test: &'static str,
) -> u32 {
    let server_dir = root.join("servers").join(server_id);
    std::fs::create_dir_all(&server_dir).unwrap();
    let claimed = claim_server_launch(repo, pm, server_id).await.unwrap();
    let context = ServerLaunchContext {
        repository: repo.clone(),
        server_dir,
        data_dir: root.to_path_buf(),
        processes: pm.clone(),
        client: reqwest::Client::new(),
        hooks: Arc::new(NoopHooks),
        command_builder: Arc::new(ChildTestCommand(child_test)),
        on_log: Arc::new(|_: ServerLogEvent| {}),
        on_status: Arc::new(|_: ServerStatusEvent| {}),
        publication: Default::default(),
    };
    launch_claimed_server(&context, &claimed).await.unwrap()
}

#[tokio::test]
async fn app_host_catalog_adapter_covers_statuses_metrics_filtering_and_storage_failure() {
    let dir = tempfile::tempdir().unwrap();
    let servers_file = dir.path().join("servers.json");
    let servers_dir = dir.path().join("servers");
    let repo = Arc::new(MetadataRepository::with_deletion_directory(
        servers_file.clone(),
        servers_dir,
        |s: &ServerConfig| &s.id,
    ));

    let running_id = "srv-running";
    let booting_id = "srv-booting";
    let starting_id = "srv-starting";
    let sleeping_id = "srv-sleeping";
    let stopped_id = "srv-stopped";
    let hidden_id = "srv-hidden";
    let ungranted_id = "srv-ungranted";

    repo.update(|records| {
        records.push(sample_config(
            running_id,
            "Visible Running",
            ServerCoreType::Vanilla,
            25565,
        ));
        records.push(sample_config(
            booting_id,
            "Visible Booting",
            ServerCoreType::Vanilla,
            25566,
        ));
        records.push(sample_config(
            starting_id,
            "Visible Starting",
            ServerCoreType::Paper,
            25571,
        ));
        records.push(sample_config(
            sleeping_id,
            "Visible Sleeping",
            ServerCoreType::Paper,
            25567,
        ));
        records.push(sample_config(
            stopped_id,
            "Visible Stopped",
            ServerCoreType::Paper,
            25568,
        ));
        records.push(sample_config(
            hidden_id,
            "Hidden None",
            ServerCoreType::Paper,
            25569,
        ));
        records.push(sample_config(
            ungranted_id,
            "Hidden Ungranted",
            ServerCoreType::Paper,
            25570,
        ));
        Ok(())
    })
    .unwrap();

    let pm = ServerProcessManager::new();
    let supervisor = ServerSupervisorManager::new();
    let _starting_guard = pm.try_claim_starting(starting_id).unwrap();
    pm.set_server_status(sleeping_id, ServerStatus::Sleeping)
        .await;

    // Launch real child processes for `running_id` (becomes ready) and `booting_id` (stays !ready).
    let running_pid = launch_fixture_server(
        dir.path(),
        &repo,
        &pm,
        running_id,
        "app::remote::tests::fixture_ready_child",
    )
    .await;
    assert!(running_pid > 0);
    let _booting_pid = launch_fixture_server(
        dir.path(),
        &repo,
        &pm,
        booting_id,
        "app::remote::tests::fixture_booting_child",
    )
    .await;

    // Wait briefly until `fixture_ready_child` prints its "Done (...)" line and marks `ready`.
    tokio::time::timeout(TEST_TIMEOUT, async {
        loop {
            if let Ok(Some(obs)) = pm.running_process_observation(running_id).await {
                if obs.online_player_count == Some(0) {
                    break;
                }
            }
            tokio::time::sleep(Duration::from_millis(25)).await;
        }
    })
    .await
    .expect("running fixture becomes ready with 0 online players");

    let adapter = Arc::new(AppHostCatalogAdapter::new(
        repo.clone(),
        pm.clone(),
        supervisor.clone(),
    ));

    // Direct adapter checks:
    let running_metrics = adapter
        .get_server_metrics(&sid(running_id))
        .await
        .expect("metrics for running ready server");
    assert!(running_metrics.sample_time_unix_ms > 0);
    assert!(running_metrics.memory_mb > 0.0);
    assert_eq!(running_metrics.tps, None);
    assert_eq!(running_metrics.online_players, Some(0));

    let booting_metrics = adapter
        .get_server_metrics(&sid(booting_id))
        .await
        .expect("metrics for running unready server");
    assert_eq!(booting_metrics.online_players, None);
    assert_eq!(booting_metrics.tps, None);

    assert_eq!(
        adapter.get_server_metrics(&sid(sleeping_id)).await,
        Err(HostReadError::Unavailable)
    );
    assert_eq!(
        adapter.get_server_metrics(&sid(stopped_id)).await,
        Err(HostReadError::Unavailable)
    );

    // Wire through HostControlChannelHandler with per-server grants:
    let host_peer = peer('1');
    let client_peer = peer('2');
    let trust_store = TrustStore::new(RemoteTrustPaths::from_data_dir(dir.path()));
    trust_store.bind_local_peer_id(host_peer.clone()).unwrap();
    trust_store
        .register_peer(client_peer.clone(), Some("Controller".into()), Some(1))
        .unwrap();
    trust_store
        .set_grant(&client_peer, sid(running_id), GrantLevel::View)
        .unwrap();
    trust_store
        .set_grant(&client_peer, sid(booting_id), GrantLevel::View)
        .unwrap();
    trust_store
        .set_grant(&client_peer, sid(starting_id), GrantLevel::View)
        .unwrap();
    trust_store
        .set_grant(&client_peer, sid(sleeping_id), GrantLevel::Operate)
        .unwrap();
    trust_store
        .set_grant(&client_peer, sid(stopped_id), GrantLevel::Admin)
        .unwrap();
    trust_store
        .set_grant(&client_peer, sid(hidden_id), GrantLevel::None)
        .unwrap();

    let coord = Arc::new(RemoteTrustCoordinator::new(
        IdentityVaultAdapter::new_remote_default(MemorySecretStore::default()),
        IrohIdentityKeyProvider,
        trust_store,
    ));

    let handler = HostControlChannelHandler::new(
        Arc::new(CoordinatorPolicySource(coord)),
        Arc::new(|| true),
        adapter.clone(),
    );
    let (host_conn, client_conn) = DuplexConnection::pair(host_peer, client_peer.clone());
    let cancel = CancelToken::new();
    let handler_task = tokio::spawn(handler.handle_connection(
        SessionContext {
            session_id: SessionId::new(1),
            generation: 1,
            peer_id: client_peer,
            protocol: RemoteProtocol::Control,
            cancel: cancel.clone(),
        },
        host_conn,
    ));

    let client = RemoteControlClient::new(client_conn.as_ref());

    // Raw catalog inspection: only 4 visible servers, zero hidden servers, zero secret/config/path/port fields.
    let raw_list_bytes = client
        .send_raw_frame(
            &ControlRequestEnvelope::new(
                RequestId::new("list-1").unwrap(),
                DEFAULT_CONTROL_DEADLINE_MS,
                ControlRequest::ListServers {
                    cursor: None,
                    limit: None,
                },
            )
            .encode()
            .unwrap(),
            TEST_TIMEOUT,
        )
        .await
        .unwrap();
    let raw_list_json = String::from_utf8(raw_list_bytes.clone()).unwrap();
    for forbidden in [
        "Hidden None",
        "Hidden Ungranted",
        "srv-hidden",
        "srv-ungranted",
        "/secret/java",
        "topsecret",
        "playit-secret-xyz",
        "25565",
        "35565",
        "\"port\"",
        "\"pid\"",
        "javaPath",
        "jvmArgs",
        "totalMemory",
        "\"path\"",
        "address",
        "roster",
    ] {
        assert!(
            !raw_list_json.contains(forbidden),
            "forbidden value '{forbidden}' leaked into list JSON: {raw_list_json}"
        );
    }

    let ControlResponseResult::Ok {
        response: ControlResponse::ServersPage { servers, .. },
    } = ControlResponseEnvelope::decode(&raw_list_bytes)
        .unwrap()
        .result
    else {
        panic!("expected ServersPage");
    };
    assert_eq!(servers.len(), 5);
    let by_id: HashMap<_, _> = servers
        .into_iter()
        .map(|s| (s.server_id.as_str().to_owned(), s))
        .collect();
    assert_eq!(
        by_id[running_id].lifecycle_state,
        RemoteServerStatus::Running
    );
    assert_eq!(
        by_id[booting_id].lifecycle_state,
        RemoteServerStatus::Running
    );
    assert_eq!(
        by_id[starting_id].lifecycle_state,
        RemoteServerStatus::Starting
    );
    assert_eq!(
        by_id[sleeping_id].lifecycle_state,
        RemoteServerStatus::Sleeping
    );
    assert_eq!(
        by_id[stopped_id].lifecycle_state,
        RemoteServerStatus::Stopped
    );
    assert!(by_id[stopped_id]
        .supported_actions
        .contains(ActionCategory::SubscribeLogs));
    assert!(by_id[stopped_id]
        .supported_actions
        .contains(ActionCategory::Start));
    assert!(by_id[stopped_id]
        .supported_actions
        .contains(ActionCategory::Stop));
    assert!(by_id[stopped_id]
        .supported_actions
        .contains(ActionCategory::Sleep));
    assert!(by_id[stopped_id]
        .supported_actions
        .contains(ActionCategory::ConsoleCommand));
    assert!(by_id[stopped_id]
        .supported_actions
        .contains(ActionCategory::PlayerAdmin));

    // Hidden vs nonexistent return identical Unavailable on summary and metrics.
    for target in [hidden_id, ungranted_id, "does-not-exist"] {
        assert!(matches!(
            client.get_server_summary(&sid(target)).await,
            Err(ControlClientError::Remote(RemoteWireError::Unavailable))
        ));
        assert!(matches!(
            client.get_server_metrics(&sid(target)).await,
            Err(ControlClientError::Remote(RemoteWireError::Unavailable))
        ));
    }

    // Corrupt servers.json -> explicit StorageFailure (never empty list or Stopped).
    std::fs::write(&servers_file, b"{corrupt json").unwrap();
    assert!(matches!(
        client.list_servers(None, None).await,
        Err(ControlClientError::Remote(RemoteWireError::StorageFailure))
    ));
    assert!(matches!(
        client.get_server_summary(&sid(running_id)).await,
        Err(ControlClientError::Remote(RemoteWireError::StorageFailure))
    ));
    assert!(matches!(
        client.get_server_metrics(&sid(running_id)).await,
        Err(ControlClientError::Remote(RemoteWireError::StorageFailure))
    ));

    cancel.cancel();
    let _ = tokio::time::timeout(TEST_TIMEOUT, handler_task).await;
    let _ = pm.kill_server_typed(running_id).await;
    let _ = pm.kill_server_typed(booting_id).await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn events_publish_to_remote_stream_hub_without_webview_listener_and_never_block_log_readers()
{
    use tauri::Manager;

    let dir = tempfile::tempdir().unwrap();
    let app = tauri::test::mock_builder()
        .build(tauri::test::mock_context(tauri::test::noop_assets()))
        .unwrap();
    let state =
        crate::app::AppState::new(crate::app::AppPaths::new(dir.path().to_owned())).unwrap();

    let server_id = sid("srv-app-events");
    state
        .server_configs
        .update(|records| {
            records.push(sample_config(
                server_id.as_str(),
                "Events Server",
                ServerCoreType::Paper,
                25580,
            ));
            Ok(())
        })
        .unwrap();

    let catalog = AppHostCatalogAdapter::new(
        state.server_configs.clone(),
        state.servers.clone(),
        state.supervisor.clone(),
    );
    let summary = catalog.get_server_summary(&server_id).await.unwrap();
    assert!(summary.supported_actions.contains(ActionCategory::List));
    assert!(summary
        .supported_actions
        .contains(ActionCategory::ViewStatus));
    assert!(summary
        .supported_actions
        .contains(ActionCategory::SubscribeMetrics));
    assert!(summary
        .supported_actions
        .contains(ActionCategory::SubscribeLogs));
    for d2_to_d4 in [
        ActionCategory::Start,
        ActionCategory::Stop,
        ActionCategory::Sleep,
        ActionCategory::Restart,
        ActionCategory::ConsoleCommand,
        ActionCategory::PlayerAdmin,
    ] {
        assert!(
            summary.supported_actions.contains(d2_to_d4),
            "D2-D4 action {d2_to_d4:?} must be enabled on Paper with sleep_enabled"
        );
    }

    let hub = state.remote.stream_hub().clone();
    let (status_handle, status_cursor) = hub.register_status_subscription(&server_id).unwrap();
    let (log_handle, _) = hub.register_log_subscription(&server_id).unwrap();

    app.manage(state);

    // Emit status and logs via app/events.rs with ZERO WebView windows or TauRPC listeners.
    crate::app::events::server_status(
        app.handle(),
        ServerStatusEvent {
            server_id: server_id.as_str().to_owned(),
            status: ServerStatus::Running,
            pid: Some(4242),
        },
    );

    let start = std::time::Instant::now();
    for idx in 0..200u64 {
        crate::app::events::server_log(
            app.handle(),
            ServerLogEvent {
                server_id: server_id.as_str().to_owned(),
                line: format!("local-line-{idx}"),
                level: if idx == 199 {
                    "warn".to_owned()
                } else {
                    "info".to_owned()
                },
            },
        );
    }
    assert!(
        start.elapsed() < Duration::from_millis(200),
        "app/events.rs log publication must never block local log readers"
    );

    let drained_statuses = status_handle.drain_after_cursor(status_cursor);
    assert_eq!(drained_statuses, vec![(RemoteServerStatus::Running, false)]);

    assert_eq!(log_handle.queued_len(), MAX_LOG_QUEUE_LINES);
    assert_eq!(
        log_handle.drain_next(),
        Some(LogDrainItem::Gap { dropped_count: 72 })
    );
    let mut last_line = None;
    while let Some(item) = log_handle.drain_next() {
        last_line = Some(item);
    }
    assert_eq!(
        last_line,
        Some(LogDrainItem::Line(QueuedLogLine {
            severity: RemoteLogSeverity::Warn,
            text: "local-line-199".to_owned(),
            truncated: false,
        }))
    );
}

struct BarrierChildTestCommand {
    test_name: &'static str,
    entered: Arc<tokio::sync::Notify>,
    entered_flag: Arc<AtomicBool>,
    release: Arc<tokio::sync::Notify>,
    released_flag: Arc<AtomicBool>,
}

impl BarrierChildTestCommand {
    fn new(test_name: &'static str) -> Self {
        Self {
            test_name,
            entered: Arc::new(tokio::sync::Notify::new()),
            entered_flag: Arc::new(AtomicBool::new(false)),
            release: Arc::new(tokio::sync::Notify::new()),
            released_flag: Arc::new(AtomicBool::new(false)),
        }
    }

    async fn wait_until_entered(&self) {
        while !self.entered_flag.load(Ordering::SeqCst) {
            let notified = self.entered.notified();
            if self.entered_flag.load(Ordering::SeqCst) {
                break;
            }
            notified.await;
        }
    }

    fn release(&self) {
        self.released_flag.store(true, Ordering::SeqCst);
        self.release.notify_waiters();
    }
}

impl ServerCommandBuilder for BarrierChildTestCommand {
    fn build_command(
        &self,
        _data_dir: &Path,
        _client: &reqwest::Client,
        _config: &ServerConfig,
        _server_dir: &Path,
        _step: Arc<dyn Fn(&str) + Send + Sync>,
    ) -> Pin<Box<dyn Future<Output = Result<tokio::process::Command, ProcessError>> + Send>> {
        let test_name = self.test_name;
        let release = Arc::clone(&self.release);
        let released_flag = Arc::clone(&self.released_flag);
        self.entered_flag.store(true, Ordering::SeqCst);
        self.entered.notify_waiters();
        Box::pin(async move {
            while !released_flag.load(Ordering::SeqCst) {
                let notified = release.notified();
                if released_flag.load(Ordering::SeqCst) {
                    break;
                }
                notified.await;
            }
            let mut command = tokio::process::Command::new(std::env::current_exe()?);
            command.args(["--ignored", "--exact", test_name, "--nocapture"]);
            Ok(command)
        })
    }
}

async fn run_ticketed_action(
    client: &RemoteControlClient<'_>,
    server_id: &ServerId,
    action: MutationAction,
) -> Result<ingot_remote::OperationSnapshot, ControlClientError> {
    let ticket = client.issue_operation_ticket().await?;
    let op_id = ticket.operation_id.clone();
    let issued_at = ticket.issued_at_unix_ms;
    client
        .run_action(server_id, op_id, action, issued_at, ticket)
        .await
}

async fn wait_until_server_running(servers: &ServerProcessManager, server_id: &str) {
    tokio::time::timeout(TEST_TIMEOUT, async {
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

fn free_tcp_port() -> u16 {
    let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
    listener.local_addr().unwrap().port()
}

fn current_unix_ms() -> u64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap()
        .as_millis() as u64
}

fn safe_test_config(id: &str, name: &str, core: ServerCoreType, port: u16) -> ServerConfig {
    let mut cfg = sample_config(id, name, core, port.min(50000));
    cfg.port = port;
    cfg.internal_port = Some(free_tcp_port());
    cfg
}

fn d2_supported_actions_fn(
    repo: Arc<MetadataRepository<ServerConfig>>,
) -> Arc<dyn Fn(&ServerId) -> SupportedActions + Send + Sync> {
    Arc::new(move |server_id: &ServerId| {
        let Ok(configs) = repo.load() else {
            return SupportedActions::empty();
        };
        let Some(config) = configs.iter().find(|entry| entry.id == server_id.as_str()) else {
            return SupportedActions::empty();
        };
        super::catalog::supported_actions_for_config(config)
    })
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn remote_d2_race_start_allows_one_process_and_enforces_lifecycle_guards() {
    let dir = tempfile::tempdir().unwrap();
    let paths = crate::app::AppPaths::new(dir.path().to_owned());
    let state = Arc::new(crate::app::AppState::new(paths).unwrap());

    let port_a = free_tcp_port();
    let port_b = free_tcp_port();
    let srv_race_local_wins = "srv-race-local";
    let srv_race_remote_wins = "srv-race-remote";
    state
        .server_configs
        .update(|records| {
            records.push(safe_test_config(
                srv_race_local_wins,
                "Race Local",
                ServerCoreType::Paper,
                port_a,
            ));
            records.push(safe_test_config(
                srv_race_remote_wins,
                "Race Remote",
                ServerCoreType::Paper,
                port_b,
            ));
            Ok(())
        })
        .unwrap();
    std::fs::create_dir_all(dir.path().join("servers").join(srv_race_local_wins)).unwrap();
    std::fs::create_dir_all(dir.path().join("servers").join(srv_race_remote_wins)).unwrap();

    let barrier_builder = Arc::new(BarrierChildTestCommand::new(
        "app::remote::tests::fixture_ready_child",
    ));
    state
        .server_lifecycle
        .set_command_builder_for_test(barrier_builder.clone());

    let client_peer = peer('2');
    let host_peer = peer('1');
    let trust_store = TrustStore::new(RemoteTrustPaths::from_data_dir(dir.path()));
    trust_store.bind_local_peer_id(host_peer.clone()).unwrap();
    trust_store
        .register_peer(client_peer.clone(), Some("Controller".into()), Some(1))
        .unwrap();
    for id in [srv_race_local_wins, srv_race_remote_wins] {
        trust_store
            .set_grant(&client_peer, sid(id), GrantLevel::Operate)
            .unwrap();
    }
    let trust_coord = Arc::new(RemoteTrustCoordinator::new(
        IdentityVaultAdapter::new_remote_default(MemorySecretStore::default()),
        IrohIdentityKeyProvider,
        trust_store,
    ));
    let policy_source = Arc::new(CoordinatorPolicySource(trust_coord));
    let catalog = Arc::new(AppHostCatalogAdapter::new(
        state.server_configs.clone(),
        state.servers.clone(),
        state.supervisor.clone(),
    ));
    let stream_hub = Arc::new(HostStreamHub::new());
    state
        .server_lifecycle
        .set_stream_hub_for_test(stream_hub.clone());
    let op_store = Arc::new(OperationStore::new_default(
        dir.path().join("remote_operations.json"),
    ));
    let audit_log = Arc::new(AuditLog::new_default(dir.path().join("remote_audit.json")));
    let executor = Arc::new(super::AppHostMutationAdapter::new(
        state.server_configs.clone(),
        state.server_lifecycle.clone(),
    ));
    let host_enabled: Arc<dyn Fn() -> bool + Send + Sync> = Arc::new(|| true);
    let op_coord = Arc::new(OperationCoordinator::new(
        Arc::clone(&op_store),
        Arc::clone(&audit_log),
        policy_source.clone(),
        Arc::clone(&host_enabled),
        d2_supported_actions_fn(state.server_configs.clone()),
        executor,
    ));
    let handler = HostControlChannelHandler::with_operations(
        policy_source,
        host_enabled,
        catalog,
        stream_hub,
        op_coord.clone(),
    );
    let (host_conn, client_conn) = DuplexConnection::pair(host_peer, client_peer.clone());
    let cancel = CancelToken::new();
    let host_ctx = SessionContext {
        session_id: SessionId::new(1),
        generation: 1,
        peer_id: client_peer.clone(),
        protocol: RemoteProtocol::Control,
        cancel: cancel.clone(),
    };
    let handler_task = tokio::spawn(handler.handle_connection(host_ctx, host_conn));
    let client = RemoteControlClient::new(client_conn.as_ref());

    // 1. Local start claims launch first; remote Start races and receives typed Busy.
    let local_state = Arc::clone(&state);
    let local_task = tokio::spawn(async move {
        local_state
            .server_lifecycle
            .start_server(srv_race_local_wins)
            .await
    });
    tokio::time::timeout(TEST_TIMEOUT, barrier_builder.wait_until_entered())
        .await
        .expect("local start enters command builder");

    let remote_ticket = client.issue_operation_ticket().await.unwrap();
    let remote_op_id = remote_ticket.operation_id.clone();
    let remote_res = client
        .run_action(
            &sid(srv_race_local_wins),
            remote_op_id.clone(),
            MutationAction::Start,
            remote_ticket.issued_at_unix_ms,
            remote_ticket,
        )
        .await
        .unwrap();
    assert_eq!(
        remote_res.status,
        OperationStatus::Failed {
            reason: EffectFailureKind::Busy
        }
    );

    barrier_builder.release();
    let local_pid = tokio::time::timeout(TEST_TIMEOUT, local_task)
        .await
        .unwrap()
        .unwrap()
        .expect("local start wins");
    assert!(local_pid > 0);
    assert!(matches!(
        state.servers.get_server_status(srv_race_local_wins).await,
        ServerStatus::Running | ServerStatus::Starting
    ));

    // 2. Remote start claims launch first; local start_server races and gets AlreadyStarting.
    let barrier_builder_2 = Arc::new(BarrierChildTestCommand::new(
        "app::remote::tests::fixture_ready_child",
    ));
    state
        .server_lifecycle
        .set_command_builder_for_test(barrier_builder_2.clone());
    let remote_wins_sid = sid(srv_race_remote_wins);
    let remote_task = tokio::spawn({
        let conn = Arc::clone(&client_conn);
        async move {
            let client = RemoteControlClient::new(conn.as_ref());
            run_ticketed_action(&client, &remote_wins_sid, MutationAction::Start).await
        }
    });
    tokio::time::timeout(TEST_TIMEOUT, barrier_builder_2.wait_until_entered())
        .await
        .expect("remote start enters command builder");

    let local_loser = state
        .server_lifecycle
        .start_server(srv_race_remote_wins)
        .await;
    assert!(matches!(
        local_loser,
        Err(crate::app::server_lifecycle::ServerLaunchError::Process(
            ProcessError::AlreadyStarting
        ))
    ));
    barrier_builder_2.release();
    let remote_win_res = tokio::time::timeout(TEST_TIMEOUT, remote_task)
        .await
        .unwrap()
        .unwrap()
        .unwrap();
    assert_eq!(remote_win_res.status, OperationStatus::Succeeded);
    assert!(matches!(
        state.servers.get_server_status(srv_race_remote_wins).await,
        ServerStatus::Running | ServerStatus::Starting
    ));

    // 3. Maintenance reservation & port-in-use guards are never bypassed by remote Start.
    state
        .server_lifecycle
        .stop_server(srv_race_local_wins)
        .await
        .unwrap();
    assert!(
        state
            .servers
            .wait_stopped(srv_race_local_wins, TEST_TIMEOUT)
            .await
    );
    let maint_guard = state
        .servers
        .reserve_maintenance(srv_race_local_wins)
        .await
        .unwrap();
    let maint_res = run_ticketed_action(&client, &sid(srv_race_local_wins), MutationAction::Start)
        .await
        .unwrap();
    assert_eq!(
        maint_res.status,
        OperationStatus::Failed {
            reason: EffectFailureKind::Busy
        }
    );
    drop(maint_guard);

    let occupied_port = std::net::TcpListener::bind(("0.0.0.0", port_a)).unwrap();
    let port_res = run_ticketed_action(&client, &sid(srv_race_local_wins), MutationAction::Start)
        .await
        .unwrap();
    assert_eq!(
        port_res.status,
        OperationStatus::Failed {
            reason: EffectFailureKind::Conflict
        }
    );
    drop(occupied_port);

    // Durable audit & operations store recorded both failed & succeeded operations.
    let audit_page = audit_log.list_entries(None, Some(20)).unwrap();
    assert!(audit_page.entries.len() >= 3);
    let remote_lose_snapshot = client.get_operation(&remote_op_id).await.unwrap();
    assert_eq!(
        remote_lose_snapshot.status,
        OperationStatus::Failed {
            reason: EffectFailureKind::Busy
        }
    );

    cancel.cancel();
    let _ = tokio::time::timeout(TEST_TIMEOUT, handler_task).await;
    let _ = state.servers.kill_server_typed(srv_race_local_wins).await;
    let _ = state.servers.kill_server_typed(srv_race_remote_wins).await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn remote_d2_stop_sleep_grants_and_reconciliation() {
    let dir = tempfile::tempdir().unwrap();
    let paths = crate::app::AppPaths::new(dir.path().to_owned());
    let state = Arc::new(crate::app::AppState::new(paths).unwrap());
    state
        .server_lifecycle
        .set_command_builder_for_test(Arc::new(ChildTestCommand(
            "app::remote::tests::fixture_ready_child",
        )));

    let paper_id = "srv-paper";
    let bedrock_id = "srv-bedrock";
    let no_sleep_id = "srv-no-sleep";
    let view_only_id = "srv-view-only";

    let paper_port = free_tcp_port();
    let mut bedrock_cfg = safe_test_config(
        bedrock_id,
        "Bedrock",
        ServerCoreType::Bedrock,
        free_tcp_port(),
    );
    bedrock_cfg.sleep_enabled = Some(true);
    let mut no_sleep_cfg = safe_test_config(
        no_sleep_id,
        "No Sleep",
        ServerCoreType::Paper,
        free_tcp_port(),
    );
    no_sleep_cfg.sleep_enabled = Some(false);

    state
        .server_configs
        .update(|records| {
            records.push(safe_test_config(
                paper_id,
                "Paper",
                ServerCoreType::Paper,
                paper_port,
            ));
            records.push(bedrock_cfg.clone());
            records.push(no_sleep_cfg.clone());
            records.push(safe_test_config(
                view_only_id,
                "View Only",
                ServerCoreType::Paper,
                free_tcp_port(),
            ));
            Ok(())
        })
        .unwrap();

    for id in [paper_id, bedrock_id, no_sleep_id, view_only_id] {
        std::fs::create_dir_all(dir.path().join("servers").join(id)).unwrap();
    }

    let client_peer = peer('2');
    let host_peer = peer('1');
    let trust_store = TrustStore::new(RemoteTrustPaths::from_data_dir(dir.path()));
    trust_store.bind_local_peer_id(host_peer.clone()).unwrap();
    trust_store
        .register_peer(client_peer.clone(), Some("Controller".into()), Some(1))
        .unwrap();
    trust_store
        .set_grant(&client_peer, sid(paper_id), GrantLevel::Operate)
        .unwrap();
    trust_store
        .set_grant(&client_peer, sid(bedrock_id), GrantLevel::Operate)
        .unwrap();
    trust_store
        .set_grant(&client_peer, sid(no_sleep_id), GrantLevel::Operate)
        .unwrap();
    trust_store
        .set_grant(&client_peer, sid(view_only_id), GrantLevel::View)
        .unwrap();

    let trust_coord = Arc::new(RemoteTrustCoordinator::new(
        IdentityVaultAdapter::new_remote_default(MemorySecretStore::default()),
        IrohIdentityKeyProvider,
        trust_store,
    ));
    let policy_source = Arc::new(CoordinatorPolicySource(trust_coord));
    let catalog = Arc::new(AppHostCatalogAdapter::new(
        state.server_configs.clone(),
        state.servers.clone(),
        state.supervisor.clone(),
    ));
    let stream_hub = Arc::new(HostStreamHub::new());
    state
        .server_lifecycle
        .set_stream_hub_for_test(stream_hub.clone());
    let op_store = Arc::new(OperationStore::new_default(
        dir.path().join("remote_operations.json"),
    ));
    let audit_log = Arc::new(AuditLog::new_default(dir.path().join("remote_audit.json")));
    let executor = Arc::new(super::AppHostMutationAdapter::new(
        state.server_configs.clone(),
        state.server_lifecycle.clone(),
    ));
    let host_enabled: Arc<dyn Fn() -> bool + Send + Sync> = Arc::new(|| true);
    let op_coord = Arc::new(OperationCoordinator::new(
        Arc::clone(&op_store),
        Arc::clone(&audit_log),
        policy_source.clone(),
        Arc::clone(&host_enabled),
        d2_supported_actions_fn(state.server_configs.clone()),
        executor,
    ));
    let handler = HostControlChannelHandler::with_operations(
        policy_source,
        host_enabled,
        catalog,
        stream_hub,
        op_coord.clone(),
    );
    let (host_conn, client_conn) = DuplexConnection::pair(host_peer, client_peer.clone());
    let cancel = CancelToken::new();
    let host_ctx = SessionContext {
        session_id: SessionId::new(1),
        generation: 1,
        peer_id: client_peer.clone(),
        protocol: RemoteProtocol::Control,
        cancel: cancel.clone(),
    };
    let handler_task = tokio::spawn(handler.handle_connection(host_ctx, host_conn));
    let client = RemoteControlClient::new(client_conn.as_ref());

    // Capabilities negotiate "mutations".
    let caps = client.negotiate(Vec::new()).await.unwrap();
    assert!(caps
        .supported_capabilities
        .contains(&ingot_remote::ControlCapability::Mutations));

    // Start -> Sleep -> Stop on Paper (Operate grant).
    let start_res = run_ticketed_action(&client, &sid(paper_id), MutationAction::Start)
        .await
        .unwrap();
    assert_eq!(start_res.status, OperationStatus::Succeeded);
    assert!(matches!(
        state.servers.get_server_status(paper_id).await,
        ServerStatus::Running | ServerStatus::Starting
    ));
    wait_until_server_running(&state.servers, paper_id).await;

    let sleep_res = run_ticketed_action(&client, &sid(paper_id), MutationAction::Sleep)
        .await
        .unwrap();
    assert_eq!(sleep_res.status, OperationStatus::Succeeded);
    assert_eq!(
        state.servers.get_server_status(paper_id).await,
        ServerStatus::Sleeping
    );

    let stop_sleeping_res = run_ticketed_action(&client, &sid(paper_id), MutationAction::Stop)
        .await
        .unwrap();
    assert_eq!(stop_sleeping_res.status, OperationStatus::Succeeded);
    assert_eq!(
        state.servers.get_server_status(paper_id).await,
        ServerStatus::Stopped
    );

    // Sleep is unsupported on Bedrock and sleep_enabled=false servers.
    for target in [bedrock_id, no_sleep_id] {
        let summary = client.get_server_summary(&sid(target)).await.unwrap();
        assert!(!summary.supported_actions.contains(ActionCategory::Sleep));
        let err = run_ticketed_action(&client, &sid(target), MutationAction::Sleep)
            .await
            .unwrap_err();
        assert!(matches!(
            err,
            ControlClientError::Remote(RemoteWireError::Unsupported)
        ));
    }

    // View peer denied on Start / Stop / Sleep, with bounded audit denial recorded.
    for action in [
        MutationAction::Start,
        MutationAction::Stop,
        MutationAction::Sleep,
    ] {
        let err = run_ticketed_action(&client, &sid(view_only_id), action)
            .await
            .unwrap_err();
        assert!(matches!(
            err,
            ControlClientError::Remote(RemoteWireError::Denied)
        ));
    }

    // PlayerAdmin remains Unsupported on Bedrock even with Admin/Operate grant, while ConsoleCommand is supported.
    let mut bedrock_admin_cfg = sample_config(
        "srv-d4-check",
        "Bedrock Check",
        ServerCoreType::Bedrock,
        free_tcp_port(),
    );
    bedrock_admin_cfg.sleep_enabled = Some(false);
    let bedrock_actions = super::catalog::supported_actions_for_config(&bedrock_admin_cfg);
    assert!(bedrock_actions.contains(ActionCategory::ConsoleCommand));
    assert!(!bedrock_actions.contains(ActionCategory::PlayerAdmin));

    let err = run_ticketed_action(
        &client,
        &sid(bedrock_id),
        MutationAction::PlayerAdmin {
            verb: ingot_remote::PlayerAdminVerb::Kick,
            target: ingot_remote::ValidatedPlayerTarget::new("Steve").unwrap(),
        },
    )
    .await
    .unwrap_err();
    assert!(matches!(
        err,
        ControlClientError::Remote(RemoteWireError::Unsupported)
    ));

    // Unresolved operations reconciliation through AppRemoteManager.
    let stale_ticket = op_store.issue_operation_ticket(&client_peer).unwrap();
    let stale_op_id = stale_ticket.operation_id.clone();
    op_store
        .prepare_and_record_intent(
            &client_peer,
            &sid(paper_id),
            &stale_op_id,
            &MutationAction::Start,
            stale_ticket.issued_at_unix_ms,
            &stale_ticket,
        )
        .unwrap();
    let uncertain_err = op_store
        .record_completion(&client_peer, &stale_op_id, OperationStatus::Uncertain)
        .unwrap_err();
    assert!(matches!(
        uncertain_err,
        ingot_remote::OperationError::UncertainOutcome
    ));

    let manager_wrapper = crate::app::remote::AppRemoteManager::from_manager_with_services(
        ingot_remote::RemoteManager::new(
            Arc::new(RemoteTrustCoordinator::new(
                IdentityVaultAdapter::new_remote_default(MemorySecretStore::default()),
                IrohIdentityKeyProvider,
                TrustStore::new(RemoteTrustPaths::from_data_dir(dir.path())),
            )),
            Arc::new(ingot_remote::IrohTransport::new(Default::default())),
            Default::default(),
        ),
        Some(audit_log.clone()),
        Some(op_coord.clone()),
        None,
    );
    let unresolved = manager_wrapper.list_unresolved_operations().await.unwrap();
    assert_eq!(unresolved.len(), 1);
    assert_eq!(unresolved[0].operation_id, stale_op_id);
    let reconciled = manager_wrapper
        .reconcile_unresolved_operation(
            client_peer.clone(),
            stale_op_id,
            ReconciliationResolution::ConfirmedSucceeded,
        )
        .await
        .unwrap();
    assert_eq!(reconciled.status, OperationStatus::Succeeded);

    let audit_page = audit_log.list_entries(None, Some(50)).unwrap();
    assert!(audit_page
        .entries
        .iter()
        .any(|entry| entry.action_category == ActionCategory::Start
            && matches!(entry.outcome, ingot_remote::AuditOutcome::Denied)));
    assert!(audit_page
        .entries
        .iter()
        .any(|entry| entry.action_category == ActionCategory::Sleep
            && matches!(entry.outcome, ingot_remote::AuditOutcome::Succeeded)));

    cancel.cancel();
    let _ = tokio::time::timeout(TEST_TIMEOUT, handler_task).await;
    let _ = state.servers.kill_server_typed(paper_id).await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn remote_d3_guarded_restart_succeeds_and_rejects_non_running_stop_failure_and_timeout() {
    let dir = tempfile::tempdir().unwrap();
    let paths = crate::app::AppPaths::new(dir.path().to_owned());
    let state = Arc::new(crate::app::AppState::new(paths).unwrap());
    state
        .server_lifecycle
        .set_command_builder_for_test(Arc::new(ChildTestCommand(
            "app::remote::tests::fixture_ready_child",
        )));

    let server_id = "srv-d3-restart";
    state
        .server_configs
        .update(|records| {
            records.push(safe_test_config(
                server_id,
                "D3 Restart",
                ServerCoreType::Paper,
                free_tcp_port(),
            ));
            Ok(())
        })
        .unwrap();
    std::fs::create_dir_all(dir.path().join("servers").join(server_id)).unwrap();

    let client_peer = peer('2');
    let host_peer = peer('1');
    let trust_store = TrustStore::new(RemoteTrustPaths::from_data_dir(dir.path()));
    trust_store.bind_local_peer_id(host_peer.clone()).unwrap();
    trust_store
        .register_peer(client_peer.clone(), Some("Controller".into()), Some(1))
        .unwrap();
    trust_store
        .set_grant(&client_peer, sid(server_id), GrantLevel::Operate)
        .unwrap();
    let trust_coord = Arc::new(RemoteTrustCoordinator::new(
        IdentityVaultAdapter::new_remote_default(MemorySecretStore::default()),
        IrohIdentityKeyProvider,
        trust_store,
    ));
    let policy_source = Arc::new(CoordinatorPolicySource(trust_coord));
    let catalog = Arc::new(AppHostCatalogAdapter::new(
        state.server_configs.clone(),
        state.servers.clone(),
        state.supervisor.clone(),
    ));
    let stream_hub = Arc::new(HostStreamHub::new());
    state
        .server_lifecycle
        .set_stream_hub_for_test(stream_hub.clone());
    let op_store = Arc::new(OperationStore::new_default(
        dir.path().join("remote_operations.json"),
    ));
    let audit_log = Arc::new(AuditLog::new_default(dir.path().join("remote_audit.json")));
    let executor = Arc::new(super::AppHostMutationAdapter::new(
        state.server_configs.clone(),
        state.server_lifecycle.clone(),
    ));
    let host_enabled: Arc<dyn Fn() -> bool + Send + Sync> = Arc::new(|| true);
    let op_coord = Arc::new(OperationCoordinator::new(
        Arc::clone(&op_store),
        Arc::clone(&audit_log),
        policy_source.clone(),
        Arc::clone(&host_enabled),
        d2_supported_actions_fn(state.server_configs.clone()),
        executor,
    ));
    let handler = HostControlChannelHandler::with_operations(
        policy_source,
        host_enabled,
        catalog,
        stream_hub,
        op_coord,
    );
    let (host_conn, client_conn) = DuplexConnection::pair(host_peer, client_peer.clone());
    let cancel = CancelToken::new();
    let host_ctx = SessionContext {
        session_id: SessionId::new(1),
        generation: 1,
        peer_id: client_peer,
        protocol: RemoteProtocol::Control,
        cancel: cancel.clone(),
    };
    let handler_task = tokio::spawn(handler.handle_connection(host_ctx, host_conn));
    let client = RemoteControlClient::new(client_conn.as_ref());

    // 1. Stopped server rejects Restart cleanly as Conflict without starting.
    let stopped_res = run_ticketed_action(&client, &sid(server_id), MutationAction::Restart)
        .await
        .unwrap();
    assert_eq!(
        stopped_res.status,
        OperationStatus::Failed {
            reason: EffectFailureKind::Conflict
        }
    );
    assert_eq!(
        state.servers.get_server_status(server_id).await,
        ServerStatus::Stopped
    );

    // 2. Starting server rejects Restart cleanly as Conflict without cancelling launch.
    let starting_guard = state.servers.claim_launch(server_id).await.unwrap();
    let starting_res = run_ticketed_action(&client, &sid(server_id), MutationAction::Restart)
        .await
        .unwrap();
    assert_eq!(
        starting_res.status,
        OperationStatus::Failed {
            reason: EffectFailureKind::Conflict
        }
    );
    drop(starting_guard);

    // 3. Start server, transition to Sleeping -> Sleeping rejects Restart cleanly without waking.
    let start_res = run_ticketed_action(&client, &sid(server_id), MutationAction::Start)
        .await
        .unwrap();
    assert_eq!(start_res.status, OperationStatus::Succeeded);
    wait_until_server_running(&state.servers, server_id).await;
    let sleep_res = run_ticketed_action(&client, &sid(server_id), MutationAction::Sleep)
        .await
        .unwrap();
    assert_eq!(sleep_res.status, OperationStatus::Succeeded);

    let sleeping_restart = run_ticketed_action(&client, &sid(server_id), MutationAction::Restart)
        .await
        .unwrap();
    assert_eq!(
        sleeping_restart.status,
        OperationStatus::Failed {
            reason: EffectFailureKind::Conflict
        }
    );
    assert_eq!(
        state.servers.get_server_status(server_id).await,
        ServerStatus::Sleeping
    );

    // 4. Wake/start cleanly, then execute a successful guarded Restart (PID changes).
    let wake_start = run_ticketed_action(&client, &sid(server_id), MutationAction::Start)
        .await
        .unwrap();
    assert_eq!(wake_start.status, OperationStatus::Succeeded);
    wait_until_server_running(&state.servers, server_id).await;
    let original_obs = state
        .servers
        .running_process_observation(server_id)
        .await
        .unwrap()
        .expect("running process observation");
    assert_eq!(original_obs.status, ServerStatus::Running);

    let restart_ok = run_ticketed_action(&client, &sid(server_id), MutationAction::Restart)
        .await
        .unwrap();
    assert_eq!(restart_ok.status, OperationStatus::Succeeded);
    let restarted_obs = state
        .servers
        .running_process_observation(server_id)
        .await
        .unwrap()
        .expect("restarted running process");
    assert_eq!(restarted_obs.status, ServerStatus::Running);
    assert_ne!(restarted_obs.pid, original_obs.pid);
    assert!(!state.servers.owns(server_id, original_obs.pid).await);

    // 5. Stop failure keeps original process owned and returns Failed (not Partial).
    state
        .server_lifecycle
        .set_restart_stopper_for_test(Some(Arc::new(|_pm, _sup, _id| {
            Box::pin(async {
                Err(ProcessError::StdinWrite(std::io::Error::new(
                    std::io::ErrorKind::BrokenPipe,
                    "injected stop write failure",
                )))
            })
        })));
    let stop_fail_res = run_ticketed_action(&client, &sid(server_id), MutationAction::Restart)
        .await
        .unwrap();
    assert_eq!(
        stop_fail_res.status,
        OperationStatus::Failed {
            reason: EffectFailureKind::ExecutionFailed
        }
    );
    assert!(state.servers.owns(server_id, restarted_obs.pid).await);

    // 6. Exit timeout keeps original process owned and returns Failed { Timeout } (not Partial).
    state
        .server_lifecycle
        .set_restart_stopper_for_test(Some(Arc::new(|_pm, _sup, id| {
            let id = id.to_owned();
            Box::pin(async move {
                Err(ProcessError::ShutdownTimeout {
                    server_id: id,
                    timeout: Duration::from_secs(10),
                })
            })
        })));
    let timeout_res = run_ticketed_action(&client, &sid(server_id), MutationAction::Restart)
        .await
        .unwrap();
    assert_eq!(
        timeout_res.status,
        OperationStatus::Failed {
            reason: EffectFailureKind::Timeout
        }
    );
    assert!(state.servers.owns(server_id, restarted_obs.pid).await);
    state.server_lifecycle.set_restart_stopper_for_test(None);

    let audit_page = audit_log.list_entries(None, Some(20)).unwrap();
    assert!(audit_page
        .entries
        .iter()
        .any(|entry| entry.action_category == ActionCategory::Restart
            && matches!(entry.outcome, ingot_remote::AuditOutcome::Succeeded)));

    cancel.cancel();
    let _ = tokio::time::timeout(TEST_TIMEOUT, handler_task).await;
    let _ = state.servers.kill_server_typed(server_id).await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn remote_d3_restart_aborts_on_replacement_and_reports_partial_on_downgrade_or_failed_start()
{
    let dir = tempfile::tempdir().unwrap();
    let paths = crate::app::AppPaths::new(dir.path().to_owned());
    let state = Arc::new(crate::app::AppState::new(paths).unwrap());
    state
        .server_lifecycle
        .set_command_builder_for_test(Arc::new(ChildTestCommand(
            "app::remote::tests::fixture_ready_child",
        )));

    let server_id = "srv-d3-races";
    let server_port = free_tcp_port();
    state
        .server_configs
        .update(|records| {
            records.push(safe_test_config(
                server_id,
                "D3 Races",
                ServerCoreType::Paper,
                server_port,
            ));
            Ok(())
        })
        .unwrap();
    let server_dir = dir.path().join("servers").join(server_id);
    std::fs::create_dir_all(&server_dir).unwrap();

    let client_peer = peer('2');
    let host_peer = peer('1');
    let trust_store = TrustStore::new(RemoteTrustPaths::from_data_dir(dir.path()));
    trust_store.bind_local_peer_id(host_peer.clone()).unwrap();
    trust_store
        .register_peer(client_peer.clone(), Some("Controller".into()), Some(1))
        .unwrap();
    trust_store
        .set_grant(&client_peer, sid(server_id), GrantLevel::Operate)
        .unwrap();
    let trust_coord = Arc::new(RemoteTrustCoordinator::new(
        IdentityVaultAdapter::new_remote_default(MemorySecretStore::default()),
        IrohIdentityKeyProvider,
        trust_store,
    ));
    let policy_source = Arc::new(CoordinatorPolicySource(Arc::clone(&trust_coord)));
    let catalog = Arc::new(AppHostCatalogAdapter::new(
        state.server_configs.clone(),
        state.servers.clone(),
        state.supervisor.clone(),
    ));
    let stream_hub = Arc::new(HostStreamHub::new());
    state
        .server_lifecycle
        .set_stream_hub_for_test(stream_hub.clone());
    let op_store = Arc::new(OperationStore::new_default(
        dir.path().join("remote_operations.json"),
    ));
    let audit_log = Arc::new(AuditLog::new_default(dir.path().join("remote_audit.json")));
    let executor = Arc::new(super::AppHostMutationAdapter::new(
        state.server_configs.clone(),
        state.server_lifecycle.clone(),
    ));
    let host_enabled: Arc<dyn Fn() -> bool + Send + Sync> = Arc::new(|| true);
    let op_coord = Arc::new(OperationCoordinator::new(
        Arc::clone(&op_store),
        Arc::clone(&audit_log),
        policy_source.clone(),
        Arc::clone(&host_enabled),
        d2_supported_actions_fn(state.server_configs.clone()),
        executor,
    ));
    let handler = HostControlChannelHandler::with_operations(
        policy_source,
        host_enabled,
        catalog,
        stream_hub,
        op_coord.clone(),
    );
    let (host_conn, client_conn) = DuplexConnection::pair(host_peer, client_peer.clone());
    let cancel = CancelToken::new();
    let host_ctx = SessionContext {
        session_id: SessionId::new(1),
        generation: 1,
        peer_id: client_peer.clone(),
        protocol: RemoteProtocol::Control,
        cancel: cancel.clone(),
    };
    let handler_task = tokio::spawn(handler.handle_connection(host_ctx, host_conn));
    let client = RemoteControlClient::new(client_conn.as_ref());

    // Case A: Concurrent local start wins in the stop-to-start gap -> Conflict, NEVER kills replacement.
    let pid_1 = state
        .server_lifecycle
        .start_server(server_id)
        .await
        .unwrap();
    wait_until_server_running(&state.servers, server_id).await;
    let gap_entered = Arc::new(tokio::sync::Notify::new());
    let gap_release = Arc::new(tokio::sync::Notify::new());
    let gap_released = Arc::new(AtomicBool::new(false));
    state.server_lifecycle.set_restart_gap_hook_for_test(Some({
        let gap_entered = Arc::clone(&gap_entered);
        let gap_release = Arc::clone(&gap_release);
        let gap_released = Arc::clone(&gap_released);
        Arc::new(move |_| {
            let gap_entered = Arc::clone(&gap_entered);
            let gap_release = Arc::clone(&gap_release);
            let gap_released = Arc::clone(&gap_released);
            Box::pin(async move {
                gap_entered.notify_waiters();
                while !gap_released.load(Ordering::SeqCst) {
                    let notified = gap_release.notified();
                    if gap_released.load(Ordering::SeqCst) {
                        break;
                    }
                    notified.await;
                }
            })
        })
    }));

    let restart_a_fut = tokio::spawn({
        let conn = Arc::clone(&client_conn);
        async move {
            let client = RemoteControlClient::new(conn.as_ref());
            run_ticketed_action(&client, &sid(server_id), MutationAction::Restart).await
        }
    });
    tokio::time::timeout(TEST_TIMEOUT, gap_entered.notified())
        .await
        .expect("restart stopped original process and entered gap");
    assert!(!state.servers.owns(server_id, pid_1).await);

    let replacement_pid = state
        .server_lifecycle
        .start_server(server_id)
        .await
        .unwrap();
    assert_ne!(replacement_pid, pid_1);
    wait_until_server_running(&state.servers, server_id).await;
    gap_released.store(true, Ordering::SeqCst);
    gap_release.notify_waiters();

    let restart_a_res = tokio::time::timeout(TEST_TIMEOUT, restart_a_fut)
        .await
        .unwrap()
        .unwrap()
        .unwrap();
    assert_eq!(
        restart_a_res.status,
        OperationStatus::Failed {
            reason: EffectFailureKind::Conflict
        }
    );
    // Replacement process is still alive and owned!
    assert!(state.servers.owns(server_id, replacement_pid).await);
    assert_eq!(
        state.servers.get_server_status(server_id).await,
        ServerStatus::Running
    );

    // Case B: Grant downgrade (Operate -> View) in the stop-to-start gap -> Partial { Rejected }, server left Stopped.
    let gap_entered_b = Arc::new(tokio::sync::Notify::new());
    let gap_release_b = Arc::new(tokio::sync::Notify::new());
    let gap_released_b = Arc::new(AtomicBool::new(false));
    state.server_lifecycle.set_restart_gap_hook_for_test(Some({
        let gap_entered = Arc::clone(&gap_entered_b);
        let gap_release = Arc::clone(&gap_release_b);
        let gap_released = Arc::clone(&gap_released_b);
        Arc::new(move |_| {
            let gap_entered = Arc::clone(&gap_entered);
            let gap_release = Arc::clone(&gap_release);
            let gap_released = Arc::clone(&gap_released);
            Box::pin(async move {
                gap_entered.notify_waiters();
                while !gap_released.load(Ordering::SeqCst) {
                    let notified = gap_release.notified();
                    if gap_released.load(Ordering::SeqCst) {
                        break;
                    }
                    notified.await;
                }
            })
        })
    }));

    let restart_b_fut = tokio::spawn({
        let conn = Arc::clone(&client_conn);
        async move {
            let client = RemoteControlClient::new(conn.as_ref());
            run_ticketed_action(&client, &sid(server_id), MutationAction::Restart).await
        }
    });
    tokio::time::timeout(TEST_TIMEOUT, gap_entered_b.notified())
        .await
        .expect("restart stopped replacement and entered gap B");

    trust_coord
        .trust_store()
        .set_grant(&client_peer, sid(server_id), GrantLevel::View)
        .unwrap();
    gap_released_b.store(true, Ordering::SeqCst);
    gap_release_b.notify_waiters();

    let restart_b_res = tokio::time::timeout(TEST_TIMEOUT, restart_b_fut)
        .await
        .unwrap()
        .unwrap()
        .unwrap();
    assert_eq!(
        restart_b_res.status,
        OperationStatus::Partial {
            reason: EffectFailureKind::Rejected
        }
    );
    assert_eq!(
        state.servers.get_server_status(server_id).await,
        ServerStatus::Stopped
    );
    assert!(state.servers.process_ids().await.is_empty());

    // Case C: Failed new launch (incomplete version-change journal in the gap) -> Partial { Conflict }, server left Stopped.
    trust_coord
        .trust_store()
        .set_grant(&client_peer, sid(server_id), GrantLevel::Operate)
        .unwrap();
    state.server_lifecycle.set_restart_gap_hook_for_test(None);
    let _pid_3 = state
        .server_lifecycle
        .start_server(server_id)
        .await
        .unwrap();
    wait_until_server_running(&state.servers, server_id).await;

    // Write an incomplete version-change journal while running so the start phase of Restart blocks cleanly.
    std::fs::create_dir_all(ingot_version_change::models::backup_dir(&server_dir)).unwrap();
    ingot_version_change::write_journal_typed(
        &server_dir,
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

    let failed_launch_res = run_ticketed_action(&client, &sid(server_id), MutationAction::Restart)
        .await
        .unwrap();
    assert_eq!(
        failed_launch_res.status,
        OperationStatus::Partial {
            reason: EffectFailureKind::Conflict
        }
    );
    assert_eq!(
        state.servers.get_server_status(server_id).await,
        ServerStatus::Stopped
    );
    assert!(state.servers.process_ids().await.is_empty());

    let audit_page = audit_log.list_entries(None, Some(20)).unwrap();
    assert!(audit_page
        .entries
        .iter()
        .any(|entry| entry.action_category == ActionCategory::Restart
            && matches!(entry.outcome, ingot_remote::AuditOutcome::Partial)));

    cancel.cancel();
    let _ = tokio::time::timeout(TEST_TIMEOUT, handler_task).await;
    let _ = state.servers.kill_server_typed(server_id).await;
}

struct D4PauseAfterIntentHook {
    armed: AtomicBool,
    entered: tokio::sync::Notify,
    release: tokio::sync::Notify,
    released: AtomicBool,
}

impl D4PauseAfterIntentHook {
    fn new() -> Self {
        Self {
            armed: AtomicBool::new(false),
            entered: tokio::sync::Notify::new(),
            release: tokio::sync::Notify::new(),
            released: AtomicBool::new(false),
        }
    }

    fn arm(&self) {
        self.released.store(false, Ordering::SeqCst);
        self.armed.store(true, Ordering::SeqCst);
    }

    fn release_one(&self) {
        self.armed.store(false, Ordering::SeqCst);
        self.released.store(true, Ordering::SeqCst);
        self.release.notify_waiters();
    }
}

impl ingot_remote::OperationLifecycleHook for D4PauseAfterIntentHook {
    fn after_intent_recorded(
        &self,
        _peer_id: &PeerId,
        _operation_id: &OperationId,
    ) -> BoxFuture<'_, ()> {
        Box::pin(async move {
            if !self.armed.load(Ordering::SeqCst) {
                return;
            }
            self.entered.notify_waiters();
            while !self.released.load(Ordering::SeqCst) {
                let notified = self.release.notified();
                if self.released.load(Ordering::SeqCst) {
                    break;
                }
                notified.await;
            }
        })
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn remote_d4_admin_console_and_player_actions_enforce_core_validation_grants_dedup_and_audit_redaction(
) {
    let dir = tempfile::tempdir().unwrap();
    let paths = crate::app::AppPaths::new(dir.path().to_owned());
    let state = Arc::new(crate::app::AppState::new(paths).unwrap());
    state
        .server_lifecycle
        .set_command_builder_for_test(Arc::new(ChildTestCommand(
            "app::remote::tests::fixture_echo_command_child",
        )));

    let paper_id = "srv-d4-paper";
    let bedrock_id = "srv-d4-bedrock";
    let pumpkin_id = "srv-d4-pumpkin";
    state
        .server_configs
        .update(|records| {
            records.push(safe_test_config(
                paper_id,
                "D4 Paper",
                ServerCoreType::Paper,
                free_tcp_port(),
            ));
            records.push(safe_test_config(
                bedrock_id,
                "D4 Bedrock",
                ServerCoreType::Bedrock,
                free_tcp_port(),
            ));
            records.push(safe_test_config(
                pumpkin_id,
                "D4 Pumpkin",
                ServerCoreType::Pumpkin,
                free_tcp_port(),
            ));
            Ok(())
        })
        .unwrap();
    for id in [paper_id, bedrock_id, pumpkin_id] {
        std::fs::create_dir_all(dir.path().join("servers").join(id)).unwrap();
    }

    let host_peer = peer('1');
    let admin_peer = peer('2');
    let operate_peer = peer('3');
    let view_peer = peer('4');

    let trust_store = TrustStore::new(RemoteTrustPaths::from_data_dir(dir.path()));
    trust_store.bind_local_peer_id(host_peer.clone()).unwrap();
    for (p, name) in [
        (&admin_peer, "Admin"),
        (&operate_peer, "Operate"),
        (&view_peer, "View"),
    ] {
        trust_store
            .register_peer(p.clone(), Some(name.into()), Some(1))
            .unwrap();
    }
    for id in [paper_id, bedrock_id, pumpkin_id] {
        trust_store
            .set_grant(&admin_peer, sid(id), GrantLevel::Admin)
            .unwrap();
    }
    trust_store
        .set_grant(&operate_peer, sid(paper_id), GrantLevel::Operate)
        .unwrap();
    trust_store
        .set_grant(&view_peer, sid(paper_id), GrantLevel::View)
        .unwrap();

    let trust_coord = Arc::new(RemoteTrustCoordinator::new(
        IdentityVaultAdapter::new_remote_default(MemorySecretStore::default()),
        IrohIdentityKeyProvider,
        trust_store,
    ));
    let policy_source = Arc::new(CoordinatorPolicySource(Arc::clone(&trust_coord)));
    let catalog = Arc::new(AppHostCatalogAdapter::new(
        state.server_configs.clone(),
        state.servers.clone(),
        state.supervisor.clone(),
    ));
    let stream_hub = Arc::new(HostStreamHub::new());
    state
        .server_lifecycle
        .set_stream_hub_for_test(stream_hub.clone());
    let op_path = dir.path().join("remote_operations.json");
    let audit_path = dir.path().join("remote_audit.json");
    let op_store = Arc::new(OperationStore::new_default(op_path.clone()));
    let audit_log = Arc::new(AuditLog::new_default(audit_path.clone()));
    let executor = Arc::new(super::AppHostMutationAdapter::new(
        state.server_configs.clone(),
        state.server_lifecycle.clone(),
    ));
    let hook = Arc::new(D4PauseAfterIntentHook::new());
    let host_enabled: Arc<dyn Fn() -> bool + Send + Sync> = Arc::new(|| true);
    let op_coord = Arc::new(OperationCoordinator::with_hook(
        Arc::clone(&op_store),
        Arc::clone(&audit_log),
        policy_source.clone(),
        Arc::clone(&host_enabled),
        d2_supported_actions_fn(state.server_configs.clone()),
        executor,
        Arc::clone(&hook) as Arc<dyn ingot_remote::OperationLifecycleHook>,
    ));
    let handler = Arc::new(HostControlChannelHandler::with_operations(
        policy_source,
        host_enabled,
        catalog,
        stream_hub,
        op_coord,
    ));

    // Start all three servers so stdin echo children are running and ready.
    for id in [paper_id, bedrock_id, pumpkin_id] {
        state.server_lifecycle.start_server(id).await.unwrap();
        tokio::time::timeout(TEST_TIMEOUT, async {
            loop {
                if let Ok(Some(obs)) = state.servers.running_process_observation(id).await {
                    if obs.online_player_count == Some(0) {
                        break;
                    }
                }
                tokio::time::sleep(Duration::from_millis(20)).await;
            }
        })
        .await
        .expect("echo server becomes ready");
    }

    let cancel = CancelToken::new();
    let spawn_peer_client = |peer_id: PeerId, session_num: u64| {
        let (host_conn, client_conn) = DuplexConnection::pair(host_peer.clone(), peer_id.clone());
        let ctx = SessionContext {
            session_id: SessionId::new(session_num),
            generation: 1,
            peer_id,
            protocol: RemoteProtocol::Control,
            cancel: cancel.clone(),
        };
        let task = tokio::spawn({
            let handler = Arc::clone(&handler);
            async move { handler.handle_connection(ctx, host_conn).await }
        });
        (client_conn, task)
    };

    let (admin_conn, admin_task) = spawn_peer_client(admin_peer.clone(), 1);
    let (operate_conn, operate_task) = spawn_peer_client(operate_peer.clone(), 2);
    let (view_conn, view_task) = spawn_peer_client(view_peer.clone(), 3);

    let admin_client = RemoteControlClient::new(admin_conn.as_ref());
    let operate_client = RemoteControlClient::new(operate_conn.as_ref());
    let view_client = RemoteControlClient::new(view_conn.as_ref());

    let base_ms = current_unix_ms();

    // 1. View and Operate cannot subscribe to logs or execute ConsoleCommand / PlayerAdmin.
    for (label, peer_client) in [("view", &view_client), ("operate", &operate_client)] {
        let logs_err = match peer_client.subscribe_logs(&sid(paper_id)).await {
            Ok(_) => panic!("{label} must not subscribe to logs"),
            Err(err) => err,
        };
        assert!(
            matches!(
                logs_err,
                ControlClientError::Remote(RemoteWireError::Denied)
            ),
            "expected Denied on subscribe_logs for {label}, got {logs_err:?}"
        );

        let cmd_err = run_ticketed_action(
            peer_client,
            &sid(paper_id),
            MutationAction::ConsoleCommand {
                command: ingot_remote::ValidatedConsoleCommand::new("say denied").unwrap(),
            },
        )
        .await
        .unwrap_err();
        assert!(matches!(
            cmd_err,
            ControlClientError::Remote(RemoteWireError::Denied)
        ));

        let player_err = run_ticketed_action(
            peer_client,
            &sid(paper_id),
            MutationAction::PlayerAdmin {
                verb: ingot_remote::PlayerAdminVerb::Kick,
                target: ingot_remote::ValidatedPlayerTarget::new("Steve").unwrap(),
            },
        )
        .await
        .unwrap_err();
        assert!(matches!(
            player_err,
            ControlClientError::Remote(RemoteWireError::Denied)
        ));
    }

    // 2. Malformed console commands and player targets on the wire are rejected BEFORE dispatch.
    for (idx, bad_payload) in [
        serde_json::json!({ "kind": "consoleCommand", "command": "/say slash" }),
        serde_json::json!({ "kind": "consoleCommand", "command": "say\nnewline" }),
        serde_json::json!({ "kind": "consoleCommand", "command": "   " }),
        serde_json::json!({ "kind": "playerAdmin", "verb": "kick", "target": "Steve;op" }),
        serde_json::json!({ "kind": "playerAdmin", "verb": "kick", "target": "Steve&&op" }),
        serde_json::json!({ "kind": "playerAdmin", "verb": "kick", "target": "Steve||op" }),
        serde_json::json!({ "kind": "playerAdmin", "verb": "kick", "target": "Steve/Alex" }),
        serde_json::json!({ "kind": "playerAdmin", "verb": "kick", "target": "Steve\\Alex" }),
        serde_json::json!({ "kind": "playerAdmin", "verb": "kick", "target": "Steve\nAlex" }),
        serde_json::json!({ "kind": "playerAdmin", "verb": "kick", "target": "Steve Alex" }),
        serde_json::json!({ "kind": "playerAdmin", "verb": "kick", "target": "/Steve" }),
        serde_json::json!({ "kind": "playerAdmin", "verb": "kick", "target": "@a" }),
        serde_json::json!({ "kind": "playerAdmin", "verb": "kick", "target": "" }),
        serde_json::json!({ "kind": "playerAdmin", "verb": "kick", "target": "a".repeat(33) }),
    ]
    .into_iter()
    .enumerate()
    {
        let raw_req = serde_json::json!({
            "version": ingot_remote::CONTROL_PROTOCOL_VERSION,
            "requestId": format!("bad-d4-{idx}"),
            "deadlineMs": DEFAULT_CONTROL_DEADLINE_MS,
            "requiredCapabilities": ["mutations"],
            "payload": {
                "type": "runAction",
                "serverId": paper_id,
                "operationId": format!("op-bad-d4-{idx}"),
                "action": bad_payload,
                "issuedAtUnixMs": base_ms,
            }
        });
        let raw_bytes = serde_json::to_vec(&raw_req).unwrap();
        let resp_bytes = admin_client
            .send_raw_frame(&raw_bytes, TEST_TIMEOUT)
            .await
            .unwrap();
        let decoded = ControlResponseEnvelope::decode(&resp_bytes).unwrap();
        assert!(
            matches!(
                decoded.result,
                ControlResponseResult::Err {
                    error: RemoteWireError::InvalidInput
                }
            ),
            "expected InvalidInput for malformed payload #{idx}, got {decoded:?}"
        );
    }

    // UUID target is rejected on Java Paper because standard Java console commands require usernames.
    let uuid_res = run_ticketed_action(
        &admin_client,
        &sid(paper_id),
        MutationAction::PlayerAdmin {
            verb: ingot_remote::PlayerAdminVerb::Kick,
            target: ingot_remote::ValidatedPlayerTarget::new(
                "550e8400-e29b-41d4-a716-446655440000",
            )
            .unwrap(),
        },
    )
    .await
    .unwrap();
    assert_eq!(
        uuid_res.status,
        OperationStatus::Failed {
            reason: EffectFailureKind::Rejected
        }
    );

    // 3. Valid ConsoleCommand succeeds with CommandDelivered and deduplicates identical operationId.
    let cmd_ticket = admin_client.issue_operation_ticket().await.unwrap();
    let cmd_op_id = cmd_ticket.operation_id.clone();
    let cmd_issued_ms = cmd_ticket.issued_at_unix_ms;
    let secret_cmd = "say hello_secret_d4";
    let cmd_res_1 = admin_client
        .run_action(
            &sid(paper_id),
            cmd_op_id.clone(),
            MutationAction::ConsoleCommand {
                command: ingot_remote::ValidatedConsoleCommand::new(secret_cmd).unwrap(),
            },
            cmd_issued_ms,
            cmd_ticket.clone(),
        )
        .await
        .unwrap();
    assert_eq!(cmd_res_1.status, OperationStatus::Succeeded);
    assert_eq!(
        cmd_res_1.outcome_detail,
        Some(ingot_remote::OperationOutcomeDetail::CommandDelivered)
    );

    let cmd_res_dup = admin_client
        .run_action(
            &sid(paper_id),
            cmd_op_id.clone(),
            MutationAction::ConsoleCommand {
                command: ingot_remote::ValidatedConsoleCommand::new(secret_cmd).unwrap(),
            },
            cmd_issued_ms,
            cmd_ticket.clone(),
        )
        .await
        .unwrap();
    assert_eq!(cmd_res_dup.status, OperationStatus::Succeeded);
    assert_eq!(
        cmd_res_dup.outcome_detail,
        Some(ingot_remote::OperationOutcomeDetail::CommandDelivered)
    );

    // Reusing same operationId with different command is rejected.
    let mismatch_err = admin_client
        .run_action(
            &sid(paper_id),
            cmd_op_id,
            MutationAction::ConsoleCommand {
                command: ingot_remote::ValidatedConsoleCommand::new("say different_cmd").unwrap(),
            },
            cmd_issued_ms,
            cmd_ticket,
        )
        .await
        .unwrap_err();
    assert!(matches!(
        mismatch_err,
        ControlClientError::Remote(RemoteWireError::InvalidInput)
    ));

    // 4. All 7 PlayerAdmin verbs deliver exact commands on Java Paper with CommandDelivered detail.
    let target_name = "Steve_1";
    let verbs = [
        (ingot_remote::PlayerAdminVerb::Kick, "kick Steve_1"),
        (ingot_remote::PlayerAdminVerb::Ban, "ban Steve_1"),
        (ingot_remote::PlayerAdminVerb::Pardon, "pardon Steve_1"),
        (
            ingot_remote::PlayerAdminVerb::WhitelistAdd,
            "whitelist add Steve_1",
        ),
        (
            ingot_remote::PlayerAdminVerb::WhitelistRemove,
            "whitelist remove Steve_1",
        ),
        (ingot_remote::PlayerAdminVerb::Op, "op Steve_1"),
        (ingot_remote::PlayerAdminVerb::Deop, "deop Steve_1"),
    ];
    for (verb, _expected) in verbs.iter() {
        let res = run_ticketed_action(
            &admin_client,
            &sid(paper_id),
            MutationAction::PlayerAdmin {
                verb: *verb,
                target: ingot_remote::ValidatedPlayerTarget::new(target_name).unwrap(),
            },
        )
        .await
        .unwrap();
        assert_eq!(res.status, OperationStatus::Succeeded);
        assert_eq!(
            res.outcome_detail,
            Some(ingot_remote::OperationOutcomeDetail::CommandDelivered)
        );
    }

    // Verify all commands were echoed cleanly and deduplicated command executed exactly once.
    tokio::time::timeout(TEST_TIMEOUT, async {
        loop {
            let logs = state.servers.get_server_logs(paper_id).await;
            if logs.iter().any(|l| l.contains("[cmd] deop Steve_1")) {
                break;
            }
            tokio::time::sleep(Duration::from_millis(20)).await;
        }
    })
    .await
    .expect("echoed player admin commands reach stdout log");
    let paper_logs = state.servers.get_server_logs(paper_id).await;
    let secret_echo_count = paper_logs
        .iter()
        .filter(|line| line.contains(&format!("[cmd] {secret_cmd}")))
        .count();
    assert_eq!(
        secret_echo_count, 1,
        "duplicate operationId must execute send_command_typed exactly once"
    );
    for (_, expected_cmd) in verbs {
        assert!(
            paper_logs
                .iter()
                .any(|line| line.contains(&format!("[cmd] {expected_cmd}"))),
            "missing echoed command '{expected_cmd}' in {paper_logs:?}"
        );
    }

    // 5. Bedrock and Pumpkin: ConsoleCommand works, PlayerAdmin is Unsupported cleanly.
    for core_id in [bedrock_id, pumpkin_id] {
        let summary = admin_client
            .get_server_summary(&sid(core_id))
            .await
            .unwrap();
        assert!(summary
            .supported_actions
            .contains(ActionCategory::ConsoleCommand));
        assert!(!summary
            .supported_actions
            .contains(ActionCategory::PlayerAdmin));

        let unsupported_err = run_ticketed_action(
            &admin_client,
            &sid(core_id),
            MutationAction::PlayerAdmin {
                verb: ingot_remote::PlayerAdminVerb::Ban,
                target: ingot_remote::ValidatedPlayerTarget::new("Steve_1").unwrap(),
            },
        )
        .await
        .unwrap_err();
        assert!(matches!(
            unsupported_err,
            ControlClientError::Remote(RemoteWireError::Unsupported)
        ));

        let ok_cmd = run_ticketed_action(
            &admin_client,
            &sid(core_id),
            MutationAction::ConsoleCommand {
                command: ingot_remote::ValidatedConsoleCommand::new("say core_ok").unwrap(),
            },
        )
        .await
        .unwrap();
        assert_eq!(ok_cmd.status, OperationStatus::Succeeded);
        assert_eq!(
            ok_cmd.outcome_detail,
            Some(ingot_remote::OperationOutcomeDetail::CommandDelivered)
        );
    }

    // 6. Revoking Admin -> Operate mid-flight after intent recording blocks dispatch cleanly.
    hook.arm();
    let revoked_cmd_task = tokio::spawn({
        let conn = Arc::clone(&admin_conn);
        async move {
            let client = RemoteControlClient::new(conn.as_ref());
            run_ticketed_action(
                &client,
                &sid(paper_id),
                MutationAction::ConsoleCommand {
                    command: ingot_remote::ValidatedConsoleCommand::new("say secret_after_revoke")
                        .unwrap(),
                },
            )
            .await
        }
    });
    tokio::time::timeout(TEST_TIMEOUT, hook.entered.notified())
        .await
        .expect("paused after intent recorded");
    trust_coord
        .trust_store()
        .set_grant(&admin_peer, sid(paper_id), GrantLevel::Operate)
        .unwrap();
    hook.release_one();

    let revoked_err = tokio::time::timeout(TEST_TIMEOUT, revoked_cmd_task)
        .await
        .unwrap()
        .unwrap()
        .unwrap_err();
    assert!(matches!(
        revoked_err,
        ControlClientError::Remote(RemoteWireError::Denied)
    ));
    let logs_after_revoke = state.servers.get_server_logs(paper_id).await;
    assert!(!logs_after_revoke
        .iter()
        .any(|line| line.contains("secret_after_revoke")));

    // 7. Persisted audit.json and operations.json never contain raw command text or player targets.
    let audit_raw = std::fs::read_to_string(&audit_path).unwrap();
    let ops_raw = std::fs::read_to_string(&op_path).unwrap();
    for forbidden in [
        "hello_secret_d4",
        "say hello_secret_d4",
        "secret_after_revoke",
        "Steve_1",
        "kick Steve_1",
        "whitelist add",
        "core_ok",
    ] {
        assert!(
            !audit_raw.contains(forbidden),
            "audit.json must never contain '{forbidden}'"
        );
        assert!(
            !ops_raw.contains(forbidden),
            "operations.json must never contain '{forbidden}'"
        );
    }

    cancel.cancel();
    let _ = tokio::time::timeout(TEST_TIMEOUT, admin_task).await;
    let _ = tokio::time::timeout(TEST_TIMEOUT, operate_task).await;
    let _ = tokio::time::timeout(TEST_TIMEOUT, view_task).await;
    for id in [paper_id, bedrock_id, pumpkin_id] {
        let _ = state.servers.kill_server_typed(id).await;
    }
}

#[tokio::test]
async fn f1_outbound_ticket_index_survives_restart_and_retains_old_operations() {
    let dir = tempfile::tempdir().unwrap();
    let ticket_index_path = dir.path().join("client-operation-tickets.json");
    let registry =
        super::sessions::OutboundControlRegistry::with_durable_index(ticket_index_path.clone());
    let peer_a = peer('a');
    let peer_b = peer('b');
    let hmac_key = ingot_remote::OperationHmacKey::from_bytes([7u8; 32]);

    let make_ticket = |p: &PeerId, seq: u64| {
        ingot_remote::OperationTicket::issue(
            &hmac_key,
            p.clone(),
            OperationId::new(format!("host-op-{seq}")).unwrap(),
            seq,
            1_700_000_000_000 + seq,
            1_700_000_300_000 + seq,
        )
    };

    let client_op_1 = OperationId::new("client-op-1").unwrap();
    let first_ticket = make_ticket(&peer_a, 1);
    let stored = registry
        .remember_ticket(peer_a.clone(), client_op_1.clone(), first_ticket.clone())
        .await
        .unwrap();
    assert_eq!(stored, first_ticket);

    // Retrying the same client_operation_id keeps the originally cached signed ticket.
    let second_ticket = make_ticket(&peer_a, 2);
    let reused = registry
        .remember_ticket(peer_a.clone(), client_op_1.clone(), second_ticket)
        .await
        .unwrap();
    assert_eq!(reused, first_ticket);
    assert_eq!(
        registry
            .existing_ticket(&peer_a, &client_op_1)
            .await
            .unwrap(),
        Some(first_ticket.clone())
    );

    // The mapping remains available after exceeding the former 512-entry hot cache limit.
    let peer_b_op = OperationId::new("peer-b-op").unwrap();
    let peer_b_ticket = make_ticket(&peer_b, 999);
    registry
        .remember_ticket(peer_b.clone(), peer_b_op.clone(), peer_b_ticket.clone())
        .await
        .unwrap();
    for seq in 2..=512u64 {
        let cid = OperationId::new(format!("client-op-{seq}")).unwrap();
        registry
            .remember_ticket(peer_a.clone(), cid, make_ticket(&peer_a, seq))
            .await
            .unwrap();
    }
    assert_eq!(
        registry
            .existing_ticket(&peer_a, &client_op_1)
            .await
            .unwrap(),
        Some(first_ticket.clone())
    );
    assert_eq!(
        registry.existing_ticket(&peer_b, &peer_b_op).await.unwrap(),
        Some(peer_b_ticket.clone())
    );

    assert_eq!(
        registry
            .existing_ticket(&peer_a, &OperationId::new("client-op-512").unwrap())
            .await
            .unwrap(),
        Some(make_ticket(&peer_a, 512))
    );
    assert_eq!(
        registry.existing_ticket(&peer_b, &peer_b_op).await.unwrap(),
        Some(peer_b_ticket.clone())
    );

    // Shutdown leaves durable identities available for reconnect reconciliation.
    registry.shutdown_sync();
    drop(registry);
    let restarted = super::sessions::OutboundControlRegistry::with_durable_index(ticket_index_path);
    assert_eq!(
        restarted
            .existing_ticket(&peer_a, &client_op_1)
            .await
            .unwrap(),
        Some(first_ticket)
    );
    assert_eq!(
        restarted
            .existing_ticket(&peer_b, &peer_b_op)
            .await
            .unwrap(),
        Some(peer_b_ticket)
    );
}

#[tokio::test]
async fn f2_app_remote_manager_cleans_stale_pending_pairing_on_startup() {
    let dir = tempfile::tempdir().unwrap();
    let trust_store = TrustStore::new(RemoteTrustPaths::from_data_dir(dir.path()));
    let local_peer = peer('1');
    let remote_peer = peer('2');
    trust_store.bind_local_peer_id(local_peer).unwrap();
    trust_store
        .set_pending_pairing(ingot_remote::PendingPairingRecord {
            attempt_id: "stale-attempt-1".to_owned(),
            peer_id: remote_peer,
            display_name: Some("Stale".to_owned()),
            expires_at_unix_ms: u64::MAX / 2,
            local_confirmed: true,
            peer_acknowledged: false,
        })
        .unwrap();

    let coord = Arc::new(RemoteTrustCoordinator::new(
        IdentityVaultAdapter::new_remote_default(MemorySecretStore::default()),
        IrohIdentityKeyProvider,
        trust_store,
    ));
    let manager = ingot_remote::RemoteManager::new(
        coord,
        Arc::new(ingot_remote::IrohTransport::new(Default::default())),
        Default::default(),
    );
    let app_remote = super::AppRemoteManager::from_manager(manager);

    assert!(app_remote
        .cleanup_stale_pending_pairing_on_startup()
        .await
        .unwrap());
    assert!(!app_remote
        .cleanup_stale_pending_pairing_on_startup()
        .await
        .unwrap());
    let loaded = app_remote.load_trust_state().await.unwrap();
    assert!(loaded.state.pending_pairing.is_none());
}

#[tokio::test]
async fn f3_app_remote_manager_set_peer_addresses_validates_and_persists() {
    let dir = tempfile::tempdir().unwrap();
    let trust_store = TrustStore::new(RemoteTrustPaths::from_data_dir(dir.path()));
    let local_peer = peer('1');
    let remote_peer = peer('2');
    trust_store.bind_local_peer_id(local_peer).unwrap();
    trust_store
        .register_peer(remote_peer.clone(), Some("Host".to_owned()), Some(1_000))
        .unwrap();

    let coord = Arc::new(RemoteTrustCoordinator::new(
        IdentityVaultAdapter::new_remote_default(MemorySecretStore::default()),
        IrohIdentityKeyProvider,
        trust_store,
    ));
    let manager = ingot_remote::RemoteManager::new(
        coord,
        Arc::new(ingot_remote::IrohTransport::new(Default::default())),
        Default::default(),
    );
    let app_remote = super::AppRemoteManager::from_manager(manager);

    for bad in [
        vec!["".to_owned()],
        vec!["   ".to_owned()],
        vec!["not-a-socket".to_owned()],
        vec!["127.0.0.1:0".to_owned()],
        vec!["0.0.0.0:41000".to_owned()],
        vec!["239.255.1.1:41000".to_owned()],
        (1..=9)
            .map(|i| format!("10.0.0.{i}:41000"))
            .collect::<Vec<_>>(),
    ] {
        let err = app_remote
            .set_peer_addresses(remote_peer.clone(), bad)
            .await
            .unwrap_err();
        assert!(
            matches!(err, ingot_remote::RemoteError::Trust(_)),
            "expected validation error, got {err:?}"
        );
    }

    let updated = app_remote
        .set_peer_addresses(
            remote_peer.clone(),
            vec![
                " 127.0.0.1:41234 ".to_owned(),
                "192.168.1.25:41234".to_owned(),
                "127.0.0.1:41234".to_owned(),
            ],
        )
        .await
        .unwrap();
    assert_eq!(
        updated.manual_addrs,
        vec![
            "127.0.0.1:41234".parse().unwrap(),
            "192.168.1.25:41234".parse().unwrap(),
        ]
    );
}
