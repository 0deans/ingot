use std::collections::BTreeMap;
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use ingot_remote::identity::{IdentitySecretStore, IdentityVaultAdapter, IdentityVaultError};
use ingot_remote::{
    read_bounded_frame, write_bounded_frame, ActionCategory, AuditLog, BoxFuture, CancelToken,
    CatalogCursor, ConnectivityPolicy, ControlCapability, ControlChannelHandler,
    ControlClientError, ControlRequest, ControlRequestEnvelope, ControlResponse,
    ControlResponseEnvelope, ControlResponseResult, CoordinatorPolicySource,
    EffectExecutionContext, EffectOutcome, GrantLevel, HostCatalogSource,
    HostControlChannelHandler, HostReadError, HostServerRecord, HostStreamHub,
    IrohIdentityKeyProvider, IrohTransport, LocalTrustStorage, MutationAction,
    OperationCoordinator, OperationEffectExecutor, OperationHmacKey, OperationId, OperationStatus,
    OperationStore, OperationTicket, PeerDialTarget, PeerId, RemoteBiStream, RemoteConnection,
    RemoteControlClient, RemoteManager, RemoteProtocol, RemoteRecvStream, RemoteSendStream,
    RemoteServerStatus, RemoteTrustCoordinator, RemoteTrustPaths, RemoteWireError, RequestId,
    ServerId, ServerMetrics, SessionContext, SessionId, SupportedActions, TransportError,
    TrustStore, WireGrantRevision, CONTROL_PROTOCOL_VERSION, DEFAULT_CONTROL_DEADLINE_MS,
    MAX_CATALOG_PAGE_LIMIT, MAX_FRAME_BYTES,
};

const TEST_TIMEOUT: Duration = Duration::from_secs(5);

#[derive(Clone, Default)]
struct MemorySecretStore(Arc<Mutex<std::collections::HashMap<(String, String), String>>>);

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

impl RemoteSendStream for DuplexSend {
    fn finish(&mut self) -> Result<(), TransportError> {
        Ok(())
    }
}

struct SharedCloseState {
    closed: AtomicBool,
    notify: tokio::sync::Notify,
}

struct DuplexConnection {
    peer_id: PeerId,
    incoming_rx: tokio::sync::Mutex<tokio::sync::mpsc::UnboundedReceiver<RemoteBiStream>>,
    outgoing_tx: tokio::sync::mpsc::UnboundedSender<RemoteBiStream>,
    close_state: Arc<SharedCloseState>,
}

impl DuplexConnection {
    fn pair(host_peer: PeerId, client_peer: PeerId) -> (Arc<Self>, Arc<Self>) {
        let (c2h_tx, c2h_rx) = tokio::sync::mpsc::unbounded_channel();
        let (h2c_tx, h2c_rx) = tokio::sync::mpsc::unbounded_channel();
        let close_state = Arc::new(SharedCloseState {
            closed: AtomicBool::new(false),
            notify: tokio::sync::Notify::new(),
        });
        let host = Arc::new(Self {
            peer_id: client_peer,
            incoming_rx: tokio::sync::Mutex::new(c2h_rx),
            outgoing_tx: h2c_tx,
            close_state: close_state.clone(),
        });
        let client = Arc::new(Self {
            peer_id: host_peer,
            incoming_rx: tokio::sync::Mutex::new(h2c_rx),
            outgoing_tx: c2h_tx,
            close_state,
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
        Err(TransportError::KeyingMaterialExportFailed(
            "not used in control test".into(),
        ))
    }

    fn open_bi(&self) -> BoxFuture<'_, Result<RemoteBiStream, TransportError>> {
        Box::pin(async move {
            if self.is_closed() {
                return Err(TransportError::StreamClosed);
            }
            let (a, b) = tokio::io::duplex(MAX_FRAME_BYTES * 2);
            let (a_read, a_write) = tokio::io::split(a);
            let (b_read, b_write) = tokio::io::split(b);
            let server_stream = RemoteBiStream {
                send: Box::new(DuplexSend(b_write)),
                recv: Box::new(b_read) as Box<dyn RemoteRecvStream>,
            };
            self.outgoing_tx
                .send(server_stream)
                .map_err(|_| TransportError::StreamClosed)?;
            Ok(RemoteBiStream {
                send: Box::new(DuplexSend(a_write)),
                recv: Box::new(a_read) as Box<dyn RemoteRecvStream>,
            })
        })
    }

    fn accept_bi(&self) -> BoxFuture<'_, Result<RemoteBiStream, TransportError>> {
        Box::pin(async move {
            if self.is_closed() {
                return Err(TransportError::StreamClosed);
            }
            let mut rx = self.incoming_rx.lock().await;
            rx.recv().await.ok_or(TransportError::StreamClosed)
        })
    }

    fn close(&self, _code: u32, _reason: &[u8]) {
        self.close_state.closed.store(true, Ordering::SeqCst);
        self.close_state.notify.notify_waiters();
    }

    fn closed(&self) -> BoxFuture<'_, ()> {
        Box::pin(async move {
            loop {
                let notified = self.close_state.notify.notified();
                if self.is_closed() {
                    return;
                }
                notified.await;
            }
        })
    }

    fn is_closed(&self) -> bool {
        self.close_state.closed.load(Ordering::SeqCst)
    }
}

#[derive(Default)]
struct FakeCatalog {
    records: Mutex<BTreeMap<ServerId, HostServerRecord>>,
    metrics: Mutex<BTreeMap<ServerId, Result<ServerMetrics, HostReadError>>>,
    list_error: Mutex<Option<HostReadError>>,
    summary_calls: AtomicUsize,
    metrics_calls: AtomicUsize,
}

impl FakeCatalog {
    fn insert_server(
        &self,
        record: HostServerRecord,
        metrics: Result<ServerMetrics, HostReadError>,
    ) {
        self.records
            .lock()
            .unwrap()
            .insert(record.server_id.clone(), record.clone());
        self.metrics
            .lock()
            .unwrap()
            .insert(record.server_id, metrics);
    }

    fn set_list_error(&self, err: Option<HostReadError>) {
        *self.list_error.lock().unwrap() = err;
    }
}

impl HostCatalogSource for FakeCatalog {
    fn list_servers(&self) -> BoxFuture<'_, Result<Vec<HostServerRecord>, HostReadError>> {
        let res = match *self.list_error.lock().unwrap() {
            Some(err) => Err(err),
            None => Ok(self.records.lock().unwrap().values().cloned().collect()),
        };
        Box::pin(async move { res })
    }

    fn get_server_summary(
        &self,
        server_id: &ServerId,
    ) -> BoxFuture<'_, Result<HostServerRecord, HostReadError>> {
        self.summary_calls.fetch_add(1, Ordering::SeqCst);
        let res = self
            .records
            .lock()
            .unwrap()
            .get(server_id)
            .cloned()
            .ok_or(HostReadError::NotFound);
        Box::pin(async move { res })
    }

    fn get_server_metrics(
        &self,
        server_id: &ServerId,
    ) -> BoxFuture<'_, Result<ServerMetrics, HostReadError>> {
        self.metrics_calls.fetch_add(1, Ordering::SeqCst);
        let res = self
            .metrics
            .lock()
            .unwrap()
            .get(server_id)
            .cloned()
            .unwrap_or(Err(HostReadError::NotFound));
        Box::pin(async move { res })
    }
}

fn peer(fill: char) -> PeerId {
    let raw: String = std::iter::repeat_n(fill, PeerId::HEX_LEN).collect();
    PeerId::new(raw).unwrap()
}

fn sid(raw: &str) -> ServerId {
    ServerId::new(raw).unwrap()
}

fn setup_coordinator(
    dir: &tempfile::TempDir,
    local_peer: PeerId,
    remote_peer: PeerId,
) -> Arc<RemoteTrustCoordinator<MemorySecretStore, IrohIdentityKeyProvider, LocalTrustStorage>> {
    let trust_store = TrustStore::new(RemoteTrustPaths::from_data_dir(dir.path()));
    trust_store.bind_local_peer_id(local_peer).unwrap();
    trust_store
        .register_peer(remote_peer, Some("Viewer".into()), Some(1_700_000_000_000))
        .unwrap();
    let vault = IdentityVaultAdapter::new_remote_default(MemorySecretStore::default());
    Arc::new(RemoteTrustCoordinator::new(
        vault,
        IrohIdentityKeyProvider,
        trust_store,
    ))
}

#[tokio::test]
async fn catalog_summary_and_metrics_enforce_allowlist_and_distinguish_zero_vs_null() {
    let dir = tempfile::tempdir().unwrap();
    let host_peer = peer('a');
    let client_peer = peer('b');
    let coord = setup_coordinator(&dir, host_peer.clone(), client_peer.clone());

    let visible_running = sid("srv-1-running");
    let visible_sleeping = sid("srv-2-sleeping");
    let visible_stopped = sid("srv-3-stopped");
    let hidden_explicit_none = sid("srv-4-hidden");
    let hidden_ungranted = sid("srv-5-ungranted");
    let absent_server = sid("srv-9-nonexistent");

    coord
        .trust_store()
        .set_grant(&client_peer, visible_running.clone(), GrantLevel::Operate)
        .unwrap();
    coord
        .trust_store()
        .set_grant(&client_peer, visible_sleeping.clone(), GrantLevel::View)
        .unwrap();
    coord
        .trust_store()
        .set_grant(&client_peer, visible_stopped.clone(), GrantLevel::Admin)
        .unwrap();
    coord
        .trust_store()
        .set_grant(&client_peer, hidden_explicit_none.clone(), GrantLevel::None)
        .unwrap();

    let catalog = Arc::new(FakeCatalog::default());
    let read_actions = SupportedActions::from_actions([
        ActionCategory::List,
        ActionCategory::ViewStatus,
        ActionCategory::SubscribeMetrics,
    ]);
    catalog.insert_server(
        HostServerRecord {
            server_id: visible_running.clone(),
            display_name: "Survival".into(),
            lifecycle_state: RemoteServerStatus::Running,
            supported_actions: read_actions.clone(),
        },
        Ok(ServerMetrics {
            sample_time_unix_ms: 1_700_000_123_456,
            cpu_percent: 12.34,
            memory_mb: 1536.75,
            tps: None,
            online_players: Some(0),
        }),
    );
    catalog.insert_server(
        HostServerRecord {
            server_id: visible_sleeping.clone(),
            display_name: "Skyblock".into(),
            lifecycle_state: RemoteServerStatus::Sleeping,
            supported_actions: read_actions.clone(),
        },
        Err(HostReadError::Unavailable),
    );
    catalog.insert_server(
        HostServerRecord {
            server_id: visible_stopped.clone(),
            display_name: "Creative".into(),
            lifecycle_state: RemoteServerStatus::Stopped,
            supported_actions: read_actions.clone(),
        },
        Ok(ServerMetrics {
            sample_time_unix_ms: 1_700_000_123_999,
            cpu_percent: 0.0,
            memory_mb: 256.25,
            tps: Some(0.0),
            online_players: None,
        }),
    );
    catalog.insert_server(
        HostServerRecord {
            server_id: hidden_explicit_none.clone(),
            display_name: "Secret One".into(),
            lifecycle_state: RemoteServerStatus::Running,
            supported_actions: read_actions.clone(),
        },
        Ok(ServerMetrics {
            sample_time_unix_ms: 1_700_000_123_456,
            cpu_percent: 1.0,
            memory_mb: 512.0,
            tps: Some(20.0),
            online_players: Some(5),
        }),
    );
    catalog.insert_server(
        HostServerRecord {
            server_id: hidden_ungranted.clone(),
            display_name: "Secret Two".into(),
            lifecycle_state: RemoteServerStatus::Running,
            supported_actions: read_actions,
        },
        Ok(ServerMetrics {
            sample_time_unix_ms: 1_700_000_123_456,
            cpu_percent: 1.0,
            memory_mb: 512.0,
            tps: Some(0.0),
            online_players: None,
        }),
    );

    let host_enabled = Arc::new(AtomicBool::new(true));
    let handler = HostControlChannelHandler::new(
        Arc::new(CoordinatorPolicySource(coord)),
        {
            let flag = host_enabled.clone();
            Arc::new(move || flag.load(Ordering::SeqCst))
        },
        catalog.clone(),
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

    // 1. Capability negotiation.
    let caps = client
        .negotiate(vec![
            "catalog".into(),
            "metrics".into(),
            "futureLogs".into(),
        ])
        .await
        .expect("negotiate capabilities");
    assert_eq!(
        caps.supported_capabilities,
        vec![ControlCapability::Catalog, ControlCapability::Metrics]
    );
    assert_eq!(caps.max_frame_bytes, MAX_FRAME_BYTES as u32);
    assert_eq!(caps.max_page_limit, MAX_CATALOG_PAGE_LIMIT);

    // 2. Inspect raw JSON bytes of ListServers to confirm excluded fields & hidden servers are absent.
    let list_req = ControlRequestEnvelope::new(
        RequestId::new("raw-list").unwrap(),
        DEFAULT_CONTROL_DEADLINE_MS,
        ControlRequest::ListServers {
            cursor: None,
            limit: None,
        },
    );
    let raw_list_bytes = client
        .send_raw_frame(&list_req.encode().unwrap(), TEST_TIMEOUT)
        .await
        .unwrap();
    let raw_list_json = String::from_utf8(raw_list_bytes.clone()).unwrap();
    for forbidden in [
        "Secret One",
        "Secret Two",
        "srv-4-hidden",
        "srv-5-ungranted",
        "\"pid\"",
        "totalMemory",
        "\"path\"",
        "\"port\"",
        "address",
        "roster",
        "players",
        "password",
        "config",
        "javaPath",
        "jvmArgs",
    ] {
        assert!(
            !raw_list_json.contains(forbidden),
            "forbidden field or hidden server '{forbidden}' leaked into wire JSON: {raw_list_json}"
        );
    }

    let decoded_list = ControlResponseEnvelope::decode(&raw_list_bytes).unwrap();
    match decoded_list.result {
        ControlResponseResult::Ok {
            response:
                ControlResponse::ServersPage {
                    servers,
                    next_cursor,
                    ..
                },
        } => {
            assert_eq!(next_cursor, None);
            assert_eq!(servers.len(), 3);
            assert_eq!(servers[0].server_id, visible_running);
            assert_eq!(servers[0].lifecycle_state, RemoteServerStatus::Running);
            assert_eq!(servers[0].effective_grant, GrantLevel::Operate);
            assert_eq!(servers[1].server_id, visible_sleeping);
            assert_eq!(servers[1].lifecycle_state, RemoteServerStatus::Sleeping);
            assert_eq!(servers[1].effective_grant, GrantLevel::View);
            assert_eq!(servers[2].server_id, visible_stopped);
            assert_eq!(servers[2].lifecycle_state, RemoteServerStatus::Stopped);
            assert_eq!(servers[2].effective_grant, GrantLevel::Admin);
        }
        other => panic!("unexpected list response: {other:?}"),
    }

    // 3. Inspect raw JSON bytes of GetServerMetrics: tps: null (not 0.0) and onlinePlayers: 0 (not null).
    let metrics_req = ControlRequestEnvelope::new(
        RequestId::new("raw-metrics").unwrap(),
        DEFAULT_CONTROL_DEADLINE_MS,
        ControlRequest::GetServerMetrics {
            server_id: visible_running.clone(),
        },
    );
    let raw_metrics_bytes = client
        .send_raw_frame(&metrics_req.encode().unwrap(), TEST_TIMEOUT)
        .await
        .unwrap();
    let raw_metrics_json = String::from_utf8(raw_metrics_bytes.clone()).unwrap();
    assert!(
        raw_metrics_json.contains("\"tps\":null"),
        "{raw_metrics_json}"
    );
    assert!(
        raw_metrics_json.contains("\"onlinePlayers\":0"),
        "{raw_metrics_json}"
    );
    assert!(
        raw_metrics_json.contains("\"memoryMb\":1536.75"),
        "{raw_metrics_json}"
    );
    assert!(
        raw_metrics_json.contains("\"cpuPercent\":12.34"),
        "{raw_metrics_json}"
    );
    // Also verify real 0.0 TPS and unavailable (null) onlinePlayers serialize distinctly.
    let zero_tps_req = ControlRequestEnvelope::new(
        RequestId::new("raw-zero-tps").unwrap(),
        DEFAULT_CONTROL_DEADLINE_MS,
        ControlRequest::GetServerMetrics {
            server_id: visible_stopped.clone(),
        },
    );
    let raw_zero_tps_bytes = client
        .send_raw_frame(&zero_tps_req.encode().unwrap(), TEST_TIMEOUT)
        .await
        .unwrap();
    let raw_zero_tps_json = String::from_utf8(raw_zero_tps_bytes).unwrap();
    assert!(
        raw_zero_tps_json.contains("\"tps\":0.0"),
        "{raw_zero_tps_json}"
    );
    assert!(
        raw_zero_tps_json.contains("\"onlinePlayers\":null"),
        "{raw_zero_tps_json}"
    );
    for forbidden in [
        "\"pid\"",
        "totalMemory",
        "systemMemory",
        "\"path\"",
        "\"port\"",
        "address",
        "roster",
        "\"players\"",
        "password",
        "config",
    ] {
        assert!(
            !raw_metrics_json.contains(forbidden),
            "forbidden field '{forbidden}' leaked into metrics JSON: {raw_metrics_json}"
        );
    }

    // 4. Hidden (`None`), ungranted, and nonexistent servers return identical `Unavailable`
    //    without even querying the host catalog.
    let before_summary_calls = catalog.summary_calls.load(Ordering::SeqCst);
    let before_metrics_calls = catalog.metrics_calls.load(Ordering::SeqCst);

    for target in [&hidden_explicit_none, &hidden_ungranted, &absent_server] {
        let sum_env = client
            .send_envelope(&ControlRequestEnvelope::new(
                RequestId::new("s-check").unwrap(),
                DEFAULT_CONTROL_DEADLINE_MS,
                ControlRequest::GetServerSummary {
                    server_id: target.clone(),
                },
            ))
            .await
            .unwrap();
        assert_eq!(
            sum_env.result,
            ControlResponseResult::Err {
                error: RemoteWireError::Unavailable
            }
        );

        let met_env = client
            .send_envelope(&ControlRequestEnvelope::new(
                RequestId::new("m-check").unwrap(),
                DEFAULT_CONTROL_DEADLINE_MS,
                ControlRequest::GetServerMetrics {
                    server_id: target.clone(),
                },
            ))
            .await
            .unwrap();
        assert_eq!(
            met_env.result,
            ControlResponseResult::Err {
                error: RemoteWireError::Unavailable
            }
        );
    }

    assert_eq!(
        catalog.summary_calls.load(Ordering::SeqCst),
        before_summary_calls
    );
    assert_eq!(
        catalog.metrics_calls.load(Ordering::SeqCst),
        before_metrics_calls
    );

    // 5. Failed repository read returns explicit StorageFailure (never empty success).
    catalog.set_list_error(Some(HostReadError::StorageFailure));
    let list_err = client
        .list_servers(None, None)
        .await
        .expect_err("storage failure must surface explicitly");
    assert!(matches!(
        list_err,
        ControlClientError::Remote(RemoteWireError::StorageFailure)
    ));
    catalog.set_list_error(None);

    cancel.cancel();
    let _ = tokio::time::timeout(TEST_TIMEOUT, handler_task).await;
}

#[tokio::test]
async fn pagination_and_permission_changes_between_pages_never_leak_revoked_servers() {
    let dir = tempfile::tempdir().unwrap();
    let host_peer = peer('c');
    let client_peer = peer('d');
    let coord = setup_coordinator(&dir, host_peer.clone(), client_peer.clone());

    let s1 = sid("srv-01");
    let s2 = sid("srv-02");
    let s3 = sid("srv-03");
    let s4 = sid("srv-04");

    let catalog = Arc::new(FakeCatalog::default());
    let supported = SupportedActions::from_actions([
        ActionCategory::List,
        ActionCategory::ViewStatus,
        ActionCategory::SubscribeMetrics,
    ]);
    for id in [&s1, &s2, &s3, &s4] {
        coord
            .trust_store()
            .set_grant(&client_peer, id.clone(), GrantLevel::View)
            .unwrap();
        catalog.insert_server(
            HostServerRecord {
                server_id: id.clone(),
                display_name: id.to_string(),
                lifecycle_state: RemoteServerStatus::Stopped,
                supported_actions: supported.clone(),
            },
            Err(HostReadError::Unavailable),
        );
    }

    let handler = HostControlChannelHandler::new(
        Arc::new(CoordinatorPolicySource(coord.clone())),
        Arc::new(|| true),
        catalog,
    );
    let (host_conn, client_conn) = DuplexConnection::pair(host_peer, client_peer.clone());
    let cancel = CancelToken::new();
    let handler_task = tokio::spawn(handler.handle_connection(
        SessionContext {
            session_id: SessionId::new(2),
            generation: 1,
            peer_id: client_peer.clone(),
            protocol: RemoteProtocol::Control,
            cancel: cancel.clone(),
        },
        host_conn,
    ));

    let client = RemoteControlClient::new(client_conn.as_ref());

    // Fetch page 1 with limit=2 -> returns s1, s2 and cursor after s2.
    let page1 = client.list_servers(None, Some(2)).await.expect("page 1");
    assert_eq!(
        page1
            .servers
            .iter()
            .map(|s| s.server_id.clone())
            .collect::<Vec<_>>(),
        vec![s1.clone(), s2.clone()]
    );
    let cursor1 = page1.next_cursor.expect("page 1 has cursor");

    // Between page 1 and page 2: downgrade s3 to None!
    coord
        .trust_store()
        .set_grant(&client_peer, s3.clone(), GrantLevel::None)
        .unwrap();

    let page2 = client
        .list_servers(Some(cursor1), Some(2))
        .await
        .expect("page 2");
    assert_eq!(
        page2
            .servers
            .iter()
            .map(|s| s.server_id.clone())
            .collect::<Vec<_>>(),
        vec![s4.clone()],
        "revoked srv-03 must never appear on page 2"
    );
    assert_eq!(page2.next_cursor, None);
    assert!(
        page2.grant_revision > page1.grant_revision,
        "grant_revision must advance across policy edit ({} vs {})",
        page1.grant_revision,
        page2.grant_revision
    );

    cancel.cancel();
    let _ = tokio::time::timeout(TEST_TIMEOUT, handler_task).await;
}

#[tokio::test]
async fn incompatible_version_malformed_and_oversized_frames_are_rejected_before_dispatch() {
    let dir = tempfile::tempdir().unwrap();
    let host_peer = peer('e');
    let client_peer = peer('f');
    let coord = setup_coordinator(&dir, host_peer.clone(), client_peer.clone());
    let catalog = Arc::new(FakeCatalog::default());

    let handler = HostControlChannelHandler::new(
        Arc::new(CoordinatorPolicySource(coord)),
        Arc::new(|| true),
        catalog.clone(),
    );
    let (host_conn, client_conn) = DuplexConnection::pair(host_peer, client_peer.clone());
    let cancel = CancelToken::new();
    let handler_task = tokio::spawn(handler.handle_connection(
        SessionContext {
            session_id: SessionId::new(3),
            generation: 1,
            peer_id: client_peer,
            protocol: RemoteProtocol::Control,
            cancel: cancel.clone(),
        },
        host_conn,
    ));

    let client = RemoteControlClient::new(client_conn.as_ref());

    // 1. Unsupported version (even with unknown future payload fields) -> IncompatibleVersion.
    let v2_payload = br#"{"version":2,"requestId":"req-v2","deadlineMs":5000,"payload":{"type":"futureCommand","x":1}}"#;
    let v2_reply_bytes = client
        .send_raw_frame(v2_payload, TEST_TIMEOUT)
        .await
        .expect("v2 rejection reply");
    let v2_reply = ControlResponseEnvelope::decode(&v2_reply_bytes).unwrap();
    assert_eq!(v2_reply.version, CONTROL_PROTOCOL_VERSION);
    assert_eq!(v2_reply.request_id, Some(RequestId::new("req-v2").unwrap()));
    assert_eq!(
        v2_reply.result,
        ControlResponseResult::Err {
            error: RemoteWireError::IncompatibleVersion
        }
    );

    // 2. Unknown required capability -> Unsupported on client encode AND server decode before dispatch.
    let cap_req = ControlRequestEnvelope::new(
        RequestId::new("req-cap").unwrap(),
        DEFAULT_CONTROL_DEADLINE_MS,
        ControlRequest::ListServers {
            cursor: None,
            limit: None,
        },
    )
    .with_required_capabilities(vec!["fileTransfer".into()]);
    assert_eq!(cap_req.encode(), Err(RemoteWireError::Unsupported));
    let cap_raw = br#"{"version":1,"requestId":"req-cap","deadlineMs":5000,"requiredCapabilities":["fileTransfer"],"payload":{"type":"listServers"}}"#;
    let cap_reply_bytes = client.send_raw_frame(cap_raw, TEST_TIMEOUT).await.unwrap();
    let cap_reply = ControlResponseEnvelope::decode(&cap_reply_bytes).unwrap();
    assert_eq!(
        cap_reply.result,
        ControlResponseResult::Err {
            error: RemoteWireError::Unsupported
        }
    );

    // 3. Malformed JSON -> InvalidInput with no internal serde text leaked.
    let malformed_bytes = client
        .send_raw_frame(b"{not valid json", TEST_TIMEOUT)
        .await
        .expect("malformed rejection reply");
    let malformed_text = String::from_utf8(malformed_bytes.clone()).unwrap();
    assert!(!malformed_text.contains("expected"));
    let malformed_reply = ControlResponseEnvelope::decode(&malformed_bytes).unwrap();
    assert_eq!(
        malformed_reply.result,
        ControlResponseResult::Err {
            error: RemoteWireError::InvalidInput
        }
    );

    // 4. Invalid pagination limit (0 or > MAX_CATALOG_PAGE_LIMIT) -> InvalidInput before dispatch.
    let bad_limit = client
        .send_raw_frame(
            br#"{"version":1,"requestId":"bad-lim","deadlineMs":5000,"payload":{"type":"listServers","limit":0}}"#,
            TEST_TIMEOUT,
        )
        .await
        .unwrap();
    assert_eq!(
        ControlResponseEnvelope::decode(&bad_limit).unwrap().result,
        ControlResponseResult::Err {
            error: RemoteWireError::InvalidInput
        }
    );

    // 5. Oversized frame length prefix closes connection at frame reader before allocation/dispatch.
    use tokio::io::AsyncWriteExt;
    let mut bad_stream = client_conn.open_bi().await.unwrap();
    let oversized = (MAX_FRAME_BYTES as u32) + 1;
    bad_stream
        .send
        .write_all(&oversized.to_be_bytes())
        .await
        .unwrap();
    bad_stream.send.flush().await.unwrap();
    tokio::time::timeout(TEST_TIMEOUT, client_conn.closed())
        .await
        .expect("oversized frame prefix closes control connection");

    assert_eq!(catalog.summary_calls.load(Ordering::SeqCst), 0);
    assert_eq!(catalog.metrics_calls.load(Ordering::SeqCst), 0);

    cancel.cancel();
    let _ = tokio::time::timeout(TEST_TIMEOUT, handler_task).await;
}

#[test]
fn wire_grant_revision_and_metrics_validation_reject_invalid_values() {
    assert_eq!(WireGrantRevision::parse_decimal("0").unwrap().as_u64(), 0);
    assert_eq!(
        WireGrantRevision::parse_decimal("18446744073709551615")
            .unwrap()
            .as_u64(),
        u64::MAX
    );
    assert!(WireGrantRevision::parse_decimal("01").is_err());
    assert!(WireGrantRevision::parse_decimal("").is_err());
    assert!(WireGrantRevision::parse_decimal("-1").is_err());

    assert!(CatalogCursor::try_from("v1:srv-1".to_owned()).is_ok());
    assert!(CatalogCursor::try_from("srv-1".to_owned()).is_err());
    assert!(CatalogCursor::try_from("v1:../bad".to_owned()).is_err());

    let valid_metrics = ServerMetrics {
        sample_time_unix_ms: 123,
        cpu_percent: 0.25,
        memory_mb: 128.5,
        tps: Some(0.0),
        online_players: None,
    };
    assert!(valid_metrics.validate().is_ok());

    let nan_metrics = ServerMetrics {
        sample_time_unix_ms: 123,
        cpu_percent: f64::NAN,
        memory_mb: 128.5,
        tps: None,
        online_players: Some(0),
    };
    assert!(nan_metrics.validate().is_err());
}

#[test]
fn ticket_wire_envelopes_encode_decode_and_reject_invalid_ticket_fields() {
    let issue_req = ControlRequestEnvelope::new(
        RequestId::new("req-ticket").unwrap(),
        DEFAULT_CONTROL_DEADLINE_MS,
        ControlRequest::IssueOperationTicket,
    );
    let encoded_issue = issue_req.encode().expect("encode issue ticket request");
    let decoded_issue = ControlRequestEnvelope::decode(&encoded_issue).expect("decode issue req");
    assert_eq!(decoded_issue, issue_req);

    // RunAction without required `ticket` field must fail wire decoding.
    let missing_ticket_raw = br#"{"version":1,"requestId":"req-no-ticket","deadlineMs":5000,"payload":{"type":"runAction","serverId":"srv-op","operationId":"op-1","action":{"type":"start"},"issuedAtUnixMs":1000}}"#;
    assert_eq!(
        ControlRequestEnvelope::decode(missing_ticket_raw),
        Err((
            Some(RequestId::new("req-no-ticket").unwrap()),
            RemoteWireError::InvalidInput
        ))
    );

    let key = OperationHmacKey::from_bytes([0x11; 32]);
    let ticket = OperationTicket::issue(
        &key,
        peer('1'),
        OperationId::new("op-1-abcdef0123456789").unwrap(),
        1,
        1_000,
        6_000,
    );
    let resp_env = ControlResponseEnvelope::ok(
        RequestId::new("req-ticket").unwrap(),
        ControlResponse::OperationTicket {
            ticket: ticket.clone(),
        },
    );
    let encoded_resp = resp_env.encode().expect("encode ticket response");
    let decoded_resp = ControlResponseEnvelope::decode(&encoded_resp).expect("decode ticket resp");
    assert_eq!(decoded_resp, resp_env);

    // Zero ticket_seq in OperationTicket response fails validation.
    let mut zero_seq_ticket = ticket;
    zero_seq_ticket.ticket_seq = 0;
    let bad_resp = ControlResponseEnvelope::ok(
        RequestId::new("req-bad-ticket").unwrap(),
        ControlResponse::OperationTicket {
            ticket: zero_seq_ticket,
        },
    );
    assert_eq!(bad_resp.encode(), Err(RemoteWireError::InvalidInput));
}

#[tokio::test]
async fn iroh_loopback_control_protocol_fetches_paginated_catalog_and_metrics() {
    let dir_a = tempfile::tempdir().unwrap();
    let dir_b = tempfile::tempdir().unwrap();

    let build = |dir: &tempfile::TempDir| {
        let trust_store = TrustStore::new(RemoteTrustPaths::from_data_dir(dir.path()));
        let vault = IdentityVaultAdapter::new_remote_default(MemorySecretStore::default());
        let coord = Arc::new(RemoteTrustCoordinator::new(
            vault,
            IrohIdentityKeyProvider,
            trust_store,
        ));
        let peer_id = coord.ensure_local_identity().unwrap().local_peer_id;
        let mgr = RemoteManager::new(
            coord,
            Arc::new(IrohTransport::loopback()),
            ConnectivityPolicy::loopback_only(),
        );
        (mgr, peer_id)
    };

    let (host_mgr, host_peer) = build(&dir_a);
    let (client_mgr, client_peer) = build(&dir_b);

    let s1 = sid("alpha-1");
    let s2 = sid("beta-2");
    let hidden = sid("gamma-hidden");

    host_mgr
        .coordinator()
        .trust_store()
        .register_peer(client_peer.clone(), Some("Client".into()), Some(10))
        .unwrap();
    host_mgr
        .coordinator()
        .trust_store()
        .set_grant(&client_peer, s1.clone(), GrantLevel::View)
        .unwrap();
    host_mgr
        .coordinator()
        .trust_store()
        .set_grant(&client_peer, s2.clone(), GrantLevel::Operate)
        .unwrap();

    let catalog = Arc::new(FakeCatalog::default());
    let supported = SupportedActions::from_actions([
        ActionCategory::List,
        ActionCategory::ViewStatus,
        ActionCategory::SubscribeMetrics,
    ]);
    catalog.insert_server(
        HostServerRecord {
            server_id: s1.clone(),
            display_name: "Alpha".into(),
            lifecycle_state: RemoteServerStatus::Running,
            supported_actions: supported.clone(),
        },
        Ok(ServerMetrics {
            sample_time_unix_ms: 99_999,
            cpu_percent: 4.5,
            memory_mb: 768.25,
            tps: Some(19.95),
            online_players: Some(2),
        }),
    );
    catalog.insert_server(
        HostServerRecord {
            server_id: s2.clone(),
            display_name: "Beta".into(),
            lifecycle_state: RemoteServerStatus::Sleeping,
            supported_actions: supported.clone(),
        },
        Err(HostReadError::Unavailable),
    );
    catalog.insert_server(
        HostServerRecord {
            server_id: hidden.clone(),
            display_name: "Gamma".into(),
            lifecycle_state: RemoteServerStatus::Running,
            supported_actions: supported,
        },
        Ok(ServerMetrics {
            sample_time_unix_ms: 99_999,
            cpu_percent: 1.0,
            memory_mb: 100.0,
            tps: None,
            online_players: Some(0),
        }),
    );

    let host_mgr = host_mgr.with_host_catalog(catalog);
    let snap = host_mgr.enable_host().await.expect("host listens");

    let session = client_mgr
        .connect_peer(
            PeerDialTarget::new(host_peer, snap.host_direct_addrs),
            RemoteProtocol::Control,
        )
        .await
        .expect("client connects to ingot/remote/1");

    let client = RemoteControlClient::new(session.connection.as_ref());
    let p1 = client.list_servers(None, Some(1)).await.expect("page 1");
    assert_eq!(p1.servers.len(), 1);
    assert_eq!(p1.servers[0].server_id, s1);
    let p2 = client
        .list_servers(p1.next_cursor, Some(1))
        .await
        .expect("page 2");
    assert_eq!(p2.servers.len(), 1);
    assert_eq!(p2.servers[0].server_id, s2);
    assert_eq!(p2.next_cursor, None);

    let metrics = client.get_server_metrics(&s1).await.expect("metrics");
    assert_eq!(metrics.tps, Some(19.95));
    assert_eq!(metrics.online_players, Some(2));
    assert_eq!(metrics.memory_mb, 768.25);

    let hidden_err = client.get_server_summary(&hidden).await.unwrap_err();
    assert!(matches!(
        hidden_err,
        ControlClientError::Remote(RemoteWireError::Unavailable)
    ));

    host_mgr.shutdown().await.unwrap();
    client_mgr.shutdown().await.unwrap();
}

struct RecordingMutationExecutor {
    calls: Arc<AtomicUsize>,
}

impl OperationEffectExecutor for RecordingMutationExecutor {
    fn execute(&self, _ctx: EffectExecutionContext) -> BoxFuture<'_, EffectOutcome> {
        self.calls.fetch_add(1, Ordering::SeqCst);
        Box::pin(async { EffectOutcome::Succeeded })
    }
}

#[tokio::test]
async fn wire_mutations_run_action_get_operation_capabilities_and_closed_guard() {
    let dir = tempfile::tempdir().unwrap();
    let host_peer = peer('1');
    let client_peer = peer('2');
    let srv_op = sid("srv-op");
    let srv_view = sid("srv-view");

    let trust_store = TrustStore::new(RemoteTrustPaths::from_data_dir(dir.path()));
    trust_store.bind_local_peer_id(host_peer.clone()).unwrap();
    trust_store
        .register_peer(client_peer.clone(), Some("Controller".into()), Some(1))
        .unwrap();
    trust_store
        .set_grant(&client_peer, srv_op.clone(), GrantLevel::Operate)
        .unwrap();
    trust_store
        .set_grant(&client_peer, srv_view.clone(), GrantLevel::View)
        .unwrap();

    let trust_coord = Arc::new(RemoteTrustCoordinator::new(
        IdentityVaultAdapter::new_remote_default(MemorySecretStore::default()),
        IrohIdentityKeyProvider,
        trust_store,
    ));
    let policy_source = Arc::new(CoordinatorPolicySource(trust_coord));
    let catalog = Arc::new(FakeCatalog::default());
    let stream_hub = Arc::new(HostStreamHub::new());
    let op_store = Arc::new(OperationStore::new_default(
        dir.path().join("remote_operations.json"),
    ));
    let audit_log = Arc::new(AuditLog::new_default(dir.path().join("remote_audit.json")));
    let exec_calls = Arc::new(AtomicUsize::new(0));
    let executor = Arc::new(RecordingMutationExecutor {
        calls: Arc::clone(&exec_calls),
    });
    let supported = SupportedActions::from_actions([
        ActionCategory::List,
        ActionCategory::ViewStatus,
        ActionCategory::Start,
        ActionCategory::Stop,
        ActionCategory::Sleep,
    ]);
    catalog.insert_server(
        HostServerRecord {
            server_id: srv_op.clone(),
            display_name: "Operable".into(),
            lifecycle_state: RemoteServerStatus::Stopped,
            supported_actions: supported.clone(),
        },
        Err(HostReadError::Unavailable),
    );
    catalog.insert_server(
        HostServerRecord {
            server_id: srv_view.clone(),
            display_name: "ViewOnly".into(),
            lifecycle_state: RemoteServerStatus::Stopped,
            supported_actions: supported.clone(),
        },
        Err(HostReadError::Unavailable),
    );
    let supported_clone = supported;
    let host_enabled: Arc<dyn Fn() -> bool + Send + Sync> = Arc::new(|| true);
    let op_coord = Arc::new(OperationCoordinator::new(
        op_store,
        Arc::clone(&audit_log),
        policy_source.clone(),
        Arc::clone(&host_enabled),
        Arc::new(move |_| supported_clone.clone()),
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

    let caps = client.negotiate(Vec::new()).await.unwrap();
    assert!(caps
        .supported_capabilities
        .contains(&ControlCapability::Mutations));

    let t1 = client.issue_operation_ticket().await.unwrap();
    let op_id = t1.operation_id.clone();
    let snapshot = client
        .run_action(
            &srv_op,
            op_id.clone(),
            MutationAction::Start,
            t1.issued_at_unix_ms,
            t1,
        )
        .await
        .unwrap();
    assert_eq!(snapshot.status, OperationStatus::Succeeded);
    assert_eq!(exec_calls.load(Ordering::SeqCst), 1);

    let fetched = client.get_operation(&op_id).await.unwrap();
    assert_eq!(fetched.operation_id, op_id);
    assert_eq!(fetched.status, OperationStatus::Succeeded);

    let t_denied = client.issue_operation_ticket().await.unwrap();
    let denied_err = client
        .run_action(
            &srv_view,
            t_denied.operation_id.clone(),
            MutationAction::Start,
            t_denied.issued_at_unix_ms,
            t_denied,
        )
        .await
        .unwrap_err();
    assert!(matches!(
        denied_err,
        ControlClientError::Remote(RemoteWireError::Denied)
    ));
    assert_eq!(exec_calls.load(Ordering::SeqCst), 1);

    let t_unsupported = client.issue_operation_ticket().await.unwrap();
    let unsupported_err = client
        .run_action(
            &srv_op,
            t_unsupported.operation_id.clone(),
            MutationAction::Restart,
            t_unsupported.issued_at_unix_ms,
            t_unsupported,
        )
        .await
        .unwrap_err();
    assert!(matches!(
        unsupported_err,
        ControlClientError::Remote(RemoteWireError::Unsupported)
    ));

    // Closed connection rejects issue_operation_ticket, run_action, and get_operation before opening a stream.
    let closed_ticket = client.issue_operation_ticket().await.unwrap();
    client_conn.close(0, b"closed");
    let closed_issue_err = client.issue_operation_ticket().await.unwrap_err();
    assert!(matches!(
        closed_issue_err,
        ControlClientError::Remote(RemoteWireError::Disconnected)
    ));
    let closed_err = client
        .run_action(
            &srv_op,
            closed_ticket.operation_id.clone(),
            MutationAction::Stop,
            closed_ticket.issued_at_unix_ms,
            closed_ticket,
        )
        .await
        .unwrap_err();
    assert!(matches!(
        closed_err,
        ControlClientError::Remote(RemoteWireError::Disconnected)
    ));
    let closed_get_err = client.get_operation(&op_id).await.unwrap_err();
    assert!(matches!(
        closed_get_err,
        ControlClientError::Remote(RemoteWireError::Disconnected)
    ));

    cancel.cancel();
    let _ = tokio::time::timeout(TEST_TIMEOUT, handler_task).await;
}

// Keep unused import check quiet if RemoteBiStream / read/write helpers are used across tests.
#[allow(dead_code)]
fn _framing_refs() {
    let _ = (
        read_bounded_frame::<tokio::io::DuplexStream>,
        write_bounded_frame::<tokio::io::DuplexStream>,
    );
}
