use std::collections::BTreeMap;
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use ingot_remote::identity::{IdentitySecretStore, IdentityVaultAdapter, IdentityVaultError};
use ingot_remote::{
    reconcile_events_after_cursor, sanitize_and_truncate_log_line, write_bounded_frame,
    ActionCategory, BoxFuture, CancelToken, ConnectivityPolicy, ControlCapability,
    ControlChannelHandler, ControlClientError, ControlRequest, ControlResponse,
    ControlResponseEnvelope, CoordinatorPolicySource, GrantLevel, HostCatalogSource,
    HostControlChannelHandler, HostReadError, HostServerRecord, HostStreamHub, HostStreamHubConfig,
    IrohIdentityKeyProvider, IrohTransport, LocalTrustStorage, LogStreamUpdate,
    MetricsStreamUpdate, PeerDialTarget, PeerId, RemoteBiStream, RemoteConnection,
    RemoteControlClient, RemoteLogSeverity, RemoteManager, RemoteProtocol, RemoteRecvStream,
    RemoteSendStream, RemoteServerStatus, RemoteTrustCoordinator, RemoteTrustPaths,
    RemoteWireError, ServerId, ServerMetrics, ServerSummary, SessionContext, SessionId,
    StatusStreamUpdate, StreamEvent, StreamFrameEnvelope, SubscriptionBaseline, SubscriptionId,
    SupportedActions, TransportError, TrustStore, LOG_TRUNCATION_MARKER, MAX_FRAME_BYTES,
    MAX_LOG_LINE_BYTES, MAX_LOG_QUEUE_LINES, MAX_SUBSCRIPTIONS_PER_PEER,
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
    duplex_buffer: usize,
}

impl DuplexConnection {
    fn pair(host_peer: PeerId, client_peer: PeerId) -> (Arc<Self>, Arc<Self>) {
        Self::pair_with_buf(host_peer, client_peer, MAX_FRAME_BYTES * 2)
    }

    fn pair_with_buf(
        host_peer: PeerId,
        client_peer: PeerId,
        duplex_buffer: usize,
    ) -> (Arc<Self>, Arc<Self>) {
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
            duplex_buffer,
        });
        let client = Arc::new(Self {
            peer_id: host_peer,
            incoming_rx: tokio::sync::Mutex::new(h2c_rx),
            outgoing_tx: c2h_tx,
            close_state,
            duplex_buffer,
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
            if self.is_closed() {
                return Err(TransportError::StreamClosed);
            }
            let (a, b) = tokio::io::duplex(self.duplex_buffer);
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

struct SummaryBarrier {
    entered: tokio::sync::Notify,
    release: tokio::sync::Notify,
}

impl SummaryBarrier {
    fn new() -> Arc<Self> {
        Arc::new(Self {
            entered: tokio::sync::Notify::new(),
            release: tokio::sync::Notify::new(),
        })
    }
}

#[derive(Default)]
struct FakeCatalog {
    records: Mutex<BTreeMap<ServerId, HostServerRecord>>,
    metrics: Mutex<BTreeMap<ServerId, Result<ServerMetrics, HostReadError>>>,
    summary_barrier: Mutex<Option<Arc<SummaryBarrier>>>,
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

    fn set_status(&self, server_id: &ServerId, status: RemoteServerStatus) {
        if let Some(rec) = self.records.lock().unwrap().get_mut(server_id) {
            rec.lifecycle_state = status;
        }
    }

    fn set_summary_barrier(&self, barrier: Option<Arc<SummaryBarrier>>) {
        *self.summary_barrier.lock().unwrap() = barrier;
    }
}

impl HostCatalogSource for FakeCatalog {
    fn list_servers(&self) -> BoxFuture<'_, Result<Vec<HostServerRecord>, HostReadError>> {
        let records = self.records.lock().unwrap().values().cloned().collect();
        Box::pin(async move { Ok(records) })
    }

    fn get_server_summary(
        &self,
        server_id: &ServerId,
    ) -> BoxFuture<'_, Result<HostServerRecord, HostReadError>> {
        let server_id = server_id.clone();
        let barrier = self.summary_barrier.lock().unwrap().take();
        Box::pin(async move {
            if let Some(b) = barrier {
                b.entered.notify_waiters();
                b.release.notified().await;
            }
            self.records
                .lock()
                .unwrap()
                .get(&server_id)
                .cloned()
                .ok_or(HostReadError::NotFound)
        })
    }

    fn get_server_metrics(
        &self,
        server_id: &ServerId,
    ) -> BoxFuture<'_, Result<ServerMetrics, HostReadError>> {
        let count = self.metrics_calls.fetch_add(1, Ordering::SeqCst) + 1;
        let res = self
            .metrics
            .lock()
            .unwrap()
            .get(server_id)
            .cloned()
            .unwrap_or(Err(HostReadError::NotFound))
            .map(|mut m| {
                m.sample_time_unix_ms += count as u64;
                m
            });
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

fn c2_supported_actions() -> SupportedActions {
    SupportedActions::from_actions([
        ActionCategory::List,
        ActionCategory::ViewStatus,
        ActionCategory::SubscribeMetrics,
        ActionCategory::SubscribeLogs,
    ])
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
async fn cursor_before_baseline_reconciles_status_change_during_snapshot_with_zero_lost_updates() {
    let dir = tempfile::tempdir().unwrap();
    let host_peer = peer('1');
    let client_peer = peer('2');
    let coord = setup_coordinator(&dir, host_peer.clone(), client_peer.clone());

    let srv = sid("srv-race");
    coord
        .trust_store()
        .set_grant(&client_peer, srv.clone(), GrantLevel::View)
        .unwrap();

    let catalog = Arc::new(FakeCatalog::default());
    catalog.insert_server(
        HostServerRecord {
            server_id: srv.clone(),
            display_name: "Race Server".into(),
            lifecycle_state: RemoteServerStatus::Starting,
            supported_actions: c2_supported_actions(),
        },
        Err(HostReadError::Unavailable),
    );
    let barrier = SummaryBarrier::new();
    catalog.set_summary_barrier(Some(barrier.clone()));

    let hub = Arc::new(HostStreamHub::new());
    let handler = HostControlChannelHandler::with_stream_hub(
        Arc::new(CoordinatorPolicySource(coord)),
        Arc::new(|| true),
        catalog.clone(),
        hub.clone(),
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
    let subscribe_fut = client.subscribe_status(&srv);
    let barrier_driver = async {
        // Wait until host handler has registered the cursor and entered get_server_summary().
        tokio::time::timeout(TEST_TIMEOUT, barrier.entered.notified())
            .await
            .expect("handler reached baseline summary barrier");

        // Trigger status transitions WHILE baseline snapshot is paused at the barrier!
        hub.publish_server_status(&srv, RemoteServerStatus::Running);
        hub.publish_server_status(&srv, RemoteServerStatus::Stopping);

        // Release barrier: get_server_summary returns pre-transition `Starting`.
        barrier.release.notify_waiters();
    };

    let (sub_res, ()) = tokio::join!(subscribe_fut, barrier_driver);
    let mut sub = sub_res.expect("status subscription succeeds");
    assert_eq!(sub.current().lifecycle_state, RemoteServerStatus::Starting);

    let first = tokio::time::timeout(TEST_TIMEOUT, sub.next_event())
        .await
        .unwrap()
        .unwrap()
        .unwrap();
    assert_eq!(
        first,
        StatusStreamUpdate::Changed {
            sequence: 1,
            lifecycle_state: RemoteServerStatus::Running,
            coalesced: false,
        }
    );

    let second = tokio::time::timeout(TEST_TIMEOUT, sub.next_event())
        .await
        .unwrap()
        .unwrap()
        .unwrap();
    assert_eq!(
        second,
        StatusStreamUpdate::Changed {
            sequence: 2,
            lifecycle_state: RemoteServerStatus::Stopping,
            coalesced: false,
        }
    );
    assert_eq!(sub.current().lifecycle_state, RemoteServerStatus::Stopping);

    // Also verify pure cursor reconciliation helper discards <= baseline_cursor and keeps > baseline_cursor.
    let reconciled = reconcile_events_after_cursor(10, [(9, "old"), (10, "at"), (11, "new")]);
    assert_eq!(reconciled, vec![(11, "new")]);

    sub.unsubscribe().await.unwrap();
    cancel.cancel();
    let _ = tokio::time::timeout(TEST_TIMEOUT, handler_task).await;
}

#[tokio::test]
async fn client_detects_stream_sequence_gap_and_reconciles_fresh_baseline() {
    let host_peer = peer('3');
    let client_peer = peer('4');
    let (host_conn, client_conn) = DuplexConnection::pair(host_peer, client_peer);
    let srv = sid("srv-gap");
    let sub_id = SubscriptionId::new("sub-gap-1").unwrap();

    let server_task = tokio::spawn({
        let host_conn = host_conn.clone();
        let srv = srv.clone();
        let sub_id = sub_id.clone();
        async move {
            let mut sub_stream = host_conn.accept_bi().await.unwrap();
            let req_bytes = ingot_remote::read_bounded_frame(&mut sub_stream.recv, MAX_FRAME_BYTES)
                .await
                .unwrap();
            let req = ingot_remote::ControlRequestEnvelope::decode(&req_bytes).unwrap();
            let accepted = ControlResponseEnvelope::ok(
                req.request_id,
                ControlResponse::SubscriptionAccepted {
                    subscription_id: sub_id.clone(),
                    baseline_cursor: 0,
                    baseline: SubscriptionBaseline::Status {
                        summary: ServerSummary {
                            server_id: srv.clone(),
                            display_name: "Gap".into(),
                            lifecycle_state: RemoteServerStatus::Starting,
                            effective_grant: GrantLevel::View,
                            supported_actions: c2_supported_actions(),
                        },
                    },
                },
            );
            write_bounded_frame(
                &mut sub_stream.send,
                &accepted.encode().unwrap(),
                MAX_FRAME_BYTES,
            )
            .await
            .unwrap();

            // Send seq=1 normally, then skip seq=2..4 and send seq=5 (gap!).
            let f1 = StreamFrameEnvelope::new(
                sub_id.clone(),
                1,
                StreamEvent::StatusChanged {
                    lifecycle_state: RemoteServerStatus::Running,
                    coalesced: false,
                },
            );
            write_bounded_frame(&mut sub_stream.send, &f1.encode().unwrap(), MAX_FRAME_BYTES)
                .await
                .unwrap();

            let f5 = StreamFrameEnvelope::new(
                sub_id.clone(),
                5,
                StreamEvent::StatusChanged {
                    lifecycle_state: RemoteServerStatus::Stopping,
                    coalesced: false,
                },
            );
            write_bounded_frame(&mut sub_stream.send, &f5.encode().unwrap(), MAX_FRAME_BYTES)
                .await
                .unwrap();

            // Expect client to open a fresh GetServerSummary stream to reconcile!
            let mut sum_stream = host_conn.accept_bi().await.unwrap();
            let sum_bytes = ingot_remote::read_bounded_frame(&mut sum_stream.recv, MAX_FRAME_BYTES)
                .await
                .unwrap();
            let sum_req = ingot_remote::ControlRequestEnvelope::decode(&sum_bytes).unwrap();
            assert!(matches!(
                sum_req.payload,
                ControlRequest::GetServerSummary { .. }
            ));
            let sum_reply = ControlResponseEnvelope::ok(
                sum_req.request_id,
                ControlResponse::ServerSummary {
                    server: ServerSummary {
                        server_id: srv,
                        display_name: "Gap".into(),
                        lifecycle_state: RemoteServerStatus::Stopped,
                        effective_grant: GrantLevel::View,
                        supported_actions: c2_supported_actions(),
                    },
                },
            );
            write_bounded_frame(
                &mut sum_stream.send,
                &sum_reply.encode().unwrap(),
                MAX_FRAME_BYTES,
            )
            .await
            .unwrap();
        }
    });

    let client = RemoteControlClient::new(client_conn.as_ref());
    let mut sub = client.subscribe_status(&srv).await.unwrap();
    let ev1 = sub.next_event().await.unwrap().unwrap();
    assert_eq!(
        ev1,
        StatusStreamUpdate::Changed {
            sequence: 1,
            lifecycle_state: RemoteServerStatus::Running,
            coalesced: false,
        }
    );

    let ev_reconciled = sub.next_event().await.unwrap().unwrap();
    assert_eq!(
        ev_reconciled,
        StatusStreamUpdate::Reconciled {
            sequence: 5,
            summary: ServerSummary {
                server_id: srv,
                display_name: "Gap".into(),
                lifecycle_state: RemoteServerStatus::Stopped,
                effective_grant: GrantLevel::View,
                supported_actions: c2_supported_actions(),
            },
        }
    );
    assert_eq!(sub.current().lifecycle_state, RemoteServerStatus::Stopped);

    tokio::time::timeout(TEST_TIMEOUT, server_task)
        .await
        .unwrap()
        .unwrap();
}

#[test]
fn oversized_utf8_log_line_truncates_cleanly_on_char_boundary_with_marker() {
    // 8175 ASCII bytes + 4-byte emoji (crosses 8177 prefix limit) + extra bytes.
    let mut raw = "a".repeat(MAX_LOG_LINE_BYTES - LOG_TRUNCATION_MARKER.len() - 2);
    raw.push('🦀'); // 4 bytes
    raw.push_str(&"b".repeat(500));
    assert!(raw.len() > MAX_LOG_LINE_BYTES);

    let (truncated, was_truncated) = sanitize_and_truncate_log_line(&raw);
    assert!(was_truncated);
    assert!(truncated.len() <= MAX_LOG_LINE_BYTES);
    assert!(truncated.ends_with(LOG_TRUNCATION_MARKER));
    assert!(std::str::from_utf8(truncated.as_bytes()).is_ok());
    // Ensure the 4-byte emoji wasn't split (prefix is strictly the 'a's before '🦀').
    let prefix = truncated.strip_suffix(LOG_TRUNCATION_MARKER).unwrap();
    assert!(prefix.chars().all(|ch| ch == 'a'));

    // Exact boundary line stays untruncated.
    let exact = "x".repeat(MAX_LOG_LINE_BYTES);
    let (kept, flag) = sanitize_and_truncate_log_line(&exact);
    assert!(!flag);
    assert_eq!(kept.len(), MAX_LOG_LINE_BYTES);
}

#[tokio::test]
async fn slow_log_subscriber_overflow_caps_queue_emits_log_gap_never_blocks_and_disconnects_persistently_slow_reader(
) {
    let dir = tempfile::tempdir().unwrap();
    let host_peer = peer('5');
    let client_peer = peer('6');
    let coord = setup_coordinator(&dir, host_peer.clone(), client_peer.clone());

    let srv = sid("srv-logs");
    coord
        .trust_store()
        .set_grant(&client_peer, srv.clone(), GrantLevel::Admin)
        .unwrap();

    let catalog = Arc::new(FakeCatalog::default());
    catalog.insert_server(
        HostServerRecord {
            server_id: srv.clone(),
            display_name: "Log Server".into(),
            lifecycle_state: RemoteServerStatus::Running,
            supported_actions: c2_supported_actions(),
        },
        Err(HostReadError::Unavailable),
    );

    // Part A: Burst 200 lines while reader hasn't drained -> bounded 128 queue + explicit LogGap(72).
    let hub = Arc::new(HostStreamHub::with_config(HostStreamHubConfig {
        max_consecutive_dropped_logs: 500,
        ..HostStreamHubConfig::default()
    }));

    // Verify hub directly bounds memory to <= 128 lines and never blocks producer.
    let (raw_handle, _) = hub.register_log_subscription(&srv).unwrap();
    let start = Instant::now();
    for i in 0..200u64 {
        hub.publish_server_log(&srv, "info", &format!("line-{i}"));
    }
    assert!(
        start.elapsed() < Duration::from_millis(200),
        "producer must never block"
    );
    assert_eq!(raw_handle.queued_len(), MAX_LOG_QUEUE_LINES);
    match raw_handle.drain_next().unwrap() {
        ingot_remote::LogDrainItem::Gap { dropped_count } => assert_eq!(dropped_count, 72),
        other => panic!("expected Gap(72), got {other:?}"),
    }
    let first_kept = raw_handle.drain_next().unwrap();
    assert_eq!(
        first_kept,
        ingot_remote::LogDrainItem::Line(ingot_remote::QueuedLogLine {
            severity: RemoteLogSeverity::Info,
            text: "line-72".into(),
            truncated: false,
        })
    );
    drop(raw_handle);

    // Part B: End-to-end stream overflow + truncation + persistent slow-reader disconnect.
    let handler = HostControlChannelHandler::with_stream_hub(
        Arc::new(CoordinatorPolicySource(coord)),
        Arc::new(|| true),
        catalog,
        hub.clone(),
    );
    let (host_conn, client_conn) = DuplexConnection::pair(host_peer, client_peer.clone());
    let cancel = CancelToken::new();
    let handler_task = tokio::spawn(handler.handle_connection(
        SessionContext {
            session_id: SessionId::new(2),
            generation: 1,
            peer_id: client_peer,
            protocol: RemoteProtocol::Control,
            cancel: cancel.clone(),
        },
        host_conn,
    ));

    let client = RemoteControlClient::new(client_conn.as_ref());
    // Publish a historical line BEFORE subscribing -> live-only v1 must NOT replay it.
    hub.publish_server_log(&srv, "warn", "historical-before-subscribe");

    let mut log_sub = client.subscribe_logs(&srv).await.unwrap();

    // Oversized UTF-8 line arrives live and truncated cleanly.
    let huge = format!("{}🦀tail", "z".repeat(MAX_LOG_LINE_BYTES + 100));
    hub.publish_server_log(&srv, "error", &huge);
    let first_ev = tokio::time::timeout(TEST_TIMEOUT, log_sub.next_event())
        .await
        .unwrap()
        .unwrap()
        .unwrap();
    match first_ev {
        LogStreamUpdate::Line {
            sequence,
            severity,
            text,
            truncated,
        } => {
            assert_eq!(sequence, 1);
            assert_eq!(severity, RemoteLogSeverity::Error);
            assert!(truncated);
            assert!(text.len() <= MAX_LOG_LINE_BYTES);
            assert!(text.ends_with(LOG_TRUNCATION_MARKER));
            assert!(!text.contains("historical-before-subscribe"));
        }
        other => panic!("expected truncated Line, got {other:?}"),
    }

    // Flood beyond max_consecutive_dropped_logs (500) without draining -> slow reader disconnects cleanly.
    for i in 0..700u64 {
        hub.publish_server_log(&srv, "info", &format!("flood-{i}"));
    }

    // Drain until we see either Gap or the terminal Busy disconnect (and zero infinite hangs).
    let mut saw_disconnect = false;
    let mut saw_gap = false;
    for _ in 0..200 {
        match tokio::time::timeout(TEST_TIMEOUT, log_sub.next_event())
            .await
            .expect("reader must not hang")
        {
            Ok(Some(LogStreamUpdate::Gap { dropped_count, .. })) => {
                assert!(dropped_count > 0);
                saw_gap = true;
            }
            Ok(Some(LogStreamUpdate::Line { .. })) => {}
            Ok(None) => {
                saw_disconnect = true;
                break;
            }
            Err(ControlClientError::Remote(RemoteWireError::Busy)) => {
                saw_disconnect = true;
                break;
            }
            Err(other) => panic!("unexpected error on slow disconnect: {other:?}"),
        }
    }
    assert!(
        saw_disconnect,
        "persistently slow reader must be disconnected cleanly (saw_gap={saw_gap})"
    );

    cancel.cancel();
    let _ = tokio::time::timeout(TEST_TIMEOUT, handler_task).await;
}

#[tokio::test]
async fn stalled_log_stream_write_disconnects_slow_reader_without_blocking_producer() {
    tokio::time::pause();

    let dir = tempfile::tempdir().unwrap();
    let host_peer = peer('a');
    let client_peer = peer('b');
    let coord = setup_coordinator(&dir, host_peer.clone(), client_peer.clone());

    let srv = sid("srv-stall");
    coord
        .trust_store()
        .set_grant(&client_peer, srv.clone(), GrantLevel::Admin)
        .unwrap();

    let catalog = Arc::new(FakeCatalog::default());
    catalog.insert_server(
        HostServerRecord {
            server_id: srv.clone(),
            display_name: "Stall".into(),
            lifecycle_state: RemoteServerStatus::Running,
            supported_actions: c2_supported_actions(),
        },
        Err(HostReadError::Unavailable),
    );

    let write_stall_timeout = Duration::from_millis(200);
    let hub = Arc::new(HostStreamHub::with_config(HostStreamHubConfig {
        write_stall_timeout,
        ..HostStreamHubConfig::default()
    }));
    let handler = HostControlChannelHandler::with_stream_hub(
        Arc::new(CoordinatorPolicySource(coord)),
        Arc::new(|| true),
        catalog,
        hub.clone(),
    );

    // Small 512-byte duplex buffer so a non-reading consumer stalls writes quickly.
    let (host_conn, client_conn) =
        DuplexConnection::pair_with_buf(host_peer, client_peer.clone(), 512);
    let cancel = CancelToken::new();
    let h_task = tokio::spawn(handler.handle_connection(
        SessionContext {
            session_id: SessionId::new(40),
            generation: 1,
            peer_id: client_peer.clone(),
            protocol: RemoteProtocol::Control,
            cancel: cancel.clone(),
        },
        host_conn,
    ));

    let client = RemoteControlClient::new(client_conn.as_ref());
    let _stalled_sub = client.subscribe_logs(&srv).await.unwrap();
    assert_eq!(hub.active_subscription_count_for_peer(&client_peer), 1);

    // Publish enough 400-byte lines to fill the 512-byte duplex buffer without ever reading.
    let start = Instant::now();
    for i in 0..20 {
        hub.publish_server_log(&srv, "info", &format!("{i:04}-{}", "x".repeat(380)));
    }
    assert!(
        start.elapsed() < Duration::from_millis(50),
        "producer must never block even on a stalled transport"
    );

    // Advance paused clock past write_stall_timeout -> host disconnects slow reader cleanly!
    tokio::time::sleep(write_stall_timeout + Duration::from_millis(100)).await;
    for _ in 0..10 {
        if hub.active_subscription_count_for_peer(&client_peer) == 0 {
            break;
        }
        tokio::task::yield_now().await;
    }
    assert_eq!(
        hub.active_subscription_count_for_peer(&client_peer),
        0,
        "stalled slow reader subscription must be cleaned up after write_stall_timeout"
    );

    cancel.cancel();
    let _ = tokio::time::timeout(TEST_TIMEOUT, h_task).await;
}

#[tokio::test]
async fn shared_metrics_sampler_runs_once_for_two_viewers_and_stops_when_last_disconnects() {
    tokio::time::pause();

    let dir = tempfile::tempdir().unwrap();
    let host_peer = peer('7');
    let viewer_a = peer('8');
    let viewer_b = peer('9');

    let trust_store = TrustStore::new(RemoteTrustPaths::from_data_dir(dir.path()));
    trust_store.bind_local_peer_id(host_peer.clone()).unwrap();
    trust_store
        .register_peer(viewer_a.clone(), Some("A".into()), Some(1))
        .unwrap();
    trust_store
        .register_peer(viewer_b.clone(), Some("B".into()), Some(1))
        .unwrap();

    let srv = sid("srv-metrics");
    trust_store
        .set_grant(&viewer_a, srv.clone(), GrantLevel::View)
        .unwrap();
    trust_store
        .set_grant(&viewer_b, srv.clone(), GrantLevel::Operate)
        .unwrap();

    let coord = Arc::new(RemoteTrustCoordinator::new(
        IdentityVaultAdapter::new_remote_default(MemorySecretStore::default()),
        IrohIdentityKeyProvider,
        trust_store,
    ));

    let catalog = Arc::new(FakeCatalog::default());
    catalog.insert_server(
        HostServerRecord {
            server_id: srv.clone(),
            display_name: "Metrics".into(),
            lifecycle_state: RemoteServerStatus::Running,
            supported_actions: c2_supported_actions(),
        },
        Ok(ServerMetrics {
            sample_time_unix_ms: 1000,
            cpu_percent: 25.5,
            memory_mb: 1024.0,
            tps: Some(20.0),
            online_players: Some(3),
        }),
    );

    let interval = Duration::from_secs(2);
    let hub = Arc::new(HostStreamHub::with_config(HostStreamHubConfig {
        metrics_sample_interval: interval,
        ..HostStreamHubConfig::default()
    }));

    let handler = Arc::new(HostControlChannelHandler::with_stream_hub(
        Arc::new(CoordinatorPolicySource(coord)),
        Arc::new(|| true),
        catalog.clone(),
        hub.clone(),
    ));

    let (host_conn_a, client_conn_a) = DuplexConnection::pair(host_peer.clone(), viewer_a.clone());
    let (host_conn_b, client_conn_b) = DuplexConnection::pair(host_peer, viewer_b.clone());
    let cancel_a = CancelToken::new();
    let cancel_b = CancelToken::new();

    let task_a = tokio::spawn(handler.handle_connection(
        SessionContext {
            session_id: SessionId::new(10),
            generation: 1,
            peer_id: viewer_a,
            protocol: RemoteProtocol::Control,
            cancel: cancel_a.clone(),
        },
        host_conn_a,
    ));
    let task_b = tokio::spawn(handler.handle_connection(
        SessionContext {
            session_id: SessionId::new(11),
            generation: 1,
            peer_id: viewer_b,
            protocol: RemoteProtocol::Control,
            cancel: cancel_b.clone(),
        },
        host_conn_b,
    ));

    let client_a = RemoteControlClient::new(client_conn_a.as_ref());
    let client_b = RemoteControlClient::new(client_conn_b.as_ref());

    // Zero samplers before any subscriber connects.
    assert_eq!(hub.active_metrics_sampler_count(), 0);
    assert_eq!(catalog.metrics_calls.load(Ordering::SeqCst), 0);

    let mut sub_a = client_a.subscribe_metrics(&srv).await.unwrap();
    let mut sub_b = client_b.subscribe_metrics(&srv).await.unwrap();

    assert_eq!(hub.active_metrics_sampler_count(), 1);
    assert!(hub.has_active_metrics_sampler(&srv));
    let after_baseline_calls = catalog.metrics_calls.load(Ordering::SeqCst);
    assert_eq!(after_baseline_calls, 2); // 1 baseline read per subscribe

    // Advance 1 sample interval -> shared sampler executes ONLY 1 sample for both viewers!
    tokio::time::advance(interval + Duration::from_millis(50)).await;
    tokio::task::yield_now().await;

    let sample_a = sub_a.next_event().await.unwrap().unwrap();
    let sample_b = sub_b.next_event().await.unwrap().unwrap();
    assert!(matches!(sample_a, MetricsStreamUpdate::Sample { .. }));
    assert!(matches!(sample_b, MetricsStreamUpdate::Sample { .. }));
    assert_eq!(
        catalog.metrics_calls.load(Ordering::SeqCst),
        after_baseline_calls + 1,
        "2 concurrent viewers must share 1 sampler tick"
    );

    // Disconnect viewer A -> sampler stays alive for viewer B.
    sub_a.unsubscribe().await.unwrap();
    tokio::task::yield_now().await;
    assert_eq!(hub.active_metrics_sampler_count(), 1);

    tokio::time::advance(interval + Duration::from_millis(50)).await;
    tokio::task::yield_now().await;
    let sample_b2 = sub_b.next_event().await.unwrap().unwrap();
    assert!(matches!(sample_b2, MetricsStreamUpdate::Sample { .. }));
    assert_eq!(
        catalog.metrics_calls.load(Ordering::SeqCst),
        after_baseline_calls + 2
    );

    // Disconnect last viewer B -> sampler stops promptly and sample_count stops advancing!
    sub_b.unsubscribe().await.unwrap();
    for _ in 0..10 {
        tokio::task::yield_now().await;
        if hub.active_metrics_sampler_count() == 0 {
            break;
        }
    }
    assert_eq!(hub.active_metrics_sampler_count(), 0);

    let final_sample_count = catalog.metrics_calls.load(Ordering::SeqCst);
    tokio::time::advance(interval * 5).await;
    tokio::task::yield_now().await;
    assert_eq!(
        catalog.metrics_calls.load(Ordering::SeqCst),
        final_sample_count,
        "sample_count must stop advancing once last viewer disconnects"
    );

    cancel_a.cancel();
    cancel_b.cancel();
    let _ = tokio::time::timeout(TEST_TIMEOUT, task_a).await;
    let _ = tokio::time::timeout(TEST_TIMEOUT, task_b).await;
}

#[tokio::test]
async fn admin_revocation_mid_log_stream_terminates_logs_immediately_while_metrics_survive_downgrade_only(
) {
    let dir = tempfile::tempdir().unwrap();
    let host_peer = peer('a');
    let admin_peer = peer('b');
    let view_peer = peer('c');
    let operate_peer = peer('d');

    let trust_store = TrustStore::new(RemoteTrustPaths::from_data_dir(dir.path()));
    trust_store.bind_local_peer_id(host_peer.clone()).unwrap();
    trust_store
        .register_peer(admin_peer.clone(), Some("Admin".into()), Some(1))
        .unwrap();
    trust_store
        .register_peer(view_peer.clone(), Some("View".into()), Some(1))
        .unwrap();
    trust_store
        .register_peer(operate_peer.clone(), Some("Operate".into()), Some(1))
        .unwrap();

    let srv = sid("srv-auth");
    trust_store
        .set_grant(&admin_peer, srv.clone(), GrantLevel::Admin)
        .unwrap();
    trust_store
        .set_grant(&view_peer, srv.clone(), GrantLevel::View)
        .unwrap();
    trust_store
        .set_grant(&operate_peer, srv.clone(), GrantLevel::Operate)
        .unwrap();

    let coord = Arc::new(RemoteTrustCoordinator::new(
        IdentityVaultAdapter::new_remote_default(MemorySecretStore::default()),
        IrohIdentityKeyProvider,
        trust_store,
    ));

    let catalog = Arc::new(FakeCatalog::default());
    catalog.insert_server(
        HostServerRecord {
            server_id: srv.clone(),
            display_name: "Auth Server".into(),
            lifecycle_state: RemoteServerStatus::Running,
            supported_actions: c2_supported_actions(),
        },
        Ok(ServerMetrics {
            sample_time_unix_ms: 5000,
            cpu_percent: 10.0,
            memory_mb: 512.0,
            tps: Some(20.0),
            online_players: Some(1),
        }),
    );

    let hub = Arc::new(HostStreamHub::with_config(HostStreamHubConfig {
        metrics_sample_interval: Duration::from_millis(50),
        ..HostStreamHubConfig::default()
    }));
    let handler = Arc::new(HostControlChannelHandler::with_stream_hub(
        Arc::new(CoordinatorPolicySource(coord.clone())),
        Arc::new(|| true),
        catalog,
        hub.clone(),
    ));

    // 1. View & Operate peers cannot subscribe to logs even while subscribed to metrics.
    for low_peer in [&view_peer, &operate_peer] {
        let (h_conn, c_conn) = DuplexConnection::pair(host_peer.clone(), low_peer.clone());
        let cancel = CancelToken::new();
        let h_task = tokio::spawn(handler.handle_connection(
            SessionContext {
                session_id: SessionId::new(20),
                generation: 1,
                peer_id: low_peer.clone(),
                protocol: RemoteProtocol::Control,
                cancel: cancel.clone(),
            },
            h_conn,
        ));
        let client = RemoteControlClient::new(c_conn.as_ref());
        let metrics_sub = client.subscribe_metrics(&srv).await.unwrap();
        let log_err = match client.subscribe_logs(&srv).await {
            Ok(_) => panic!("view/operate peer must be denied log subscription"),
            Err(err) => err,
        };
        assert!(
            matches!(log_err, ControlClientError::Remote(RemoteWireError::Denied)),
            "expected Denied for {low_peer}, got {log_err:?}"
        );
        metrics_sub.unsubscribe().await.unwrap();
        cancel.cancel();
        let _ = tokio::time::timeout(TEST_TIMEOUT, h_task).await;
    }

    // 2. Admin peer subscribes to BOTH metrics and logs, then gets downgraded to Operate.
    let (h_conn, c_conn) = DuplexConnection::pair(host_peer.clone(), admin_peer.clone());
    let cancel = CancelToken::new();
    let h_task = tokio::spawn(handler.handle_connection(
        SessionContext {
            session_id: SessionId::new(21),
            generation: 1,
            peer_id: admin_peer.clone(),
            protocol: RemoteProtocol::Control,
            cancel: cancel.clone(),
        },
        h_conn,
    ));
    let client = RemoteControlClient::new(c_conn.as_ref());

    let mut metrics_sub = client.subscribe_metrics(&srv).await.unwrap();
    let mut logs_sub = client.subscribe_logs(&srv).await.unwrap();

    hub.publish_server_log(&srv, "info", "before-downgrade");
    let before = tokio::time::timeout(TEST_TIMEOUT, logs_sub.next_event())
        .await
        .unwrap()
        .unwrap()
        .unwrap();
    assert!(matches!(
        before,
        LogStreamUpdate::Line { ref text, .. } if text == "before-downgrade"
    ));

    // Downgrade Admin -> Operate: log stream terminates immediately and delivers ZERO subsequent lines!
    coord
        .trust_store()
        .set_grant(&admin_peer, srv.clone(), GrantLevel::Operate)
        .unwrap();
    // Publish a line right after downgrade; it must NEVER reach logs_sub!
    hub.publish_server_log(&srv, "info", "secret-after-downgrade");

    let after_downgrade = tokio::time::timeout(TEST_TIMEOUT, logs_sub.next_event())
        .await
        .expect("log stream must terminate immediately on Admin downgrade");
    assert!(
        matches!(
            after_downgrade,
            Err(ControlClientError::Remote(RemoteWireError::Denied))
        ),
        "expected Denied termination on log stream, got {after_downgrade:?}"
    );

    // Metrics stream survives downgrade to Operate and continues receiving samples!
    let metric_ev = tokio::time::timeout(TEST_TIMEOUT, metrics_sub.next_event())
        .await
        .expect("metrics stream survives Admin->Operate downgrade")
        .unwrap()
        .unwrap();
    assert!(matches!(metric_ev, MetricsStreamUpdate::Sample { .. }));

    // 3. Full peer revocation terminates the surviving metrics stream too!
    coord.trust_store().revoke_peer(&admin_peer).unwrap();
    let after_revoke = tokio::time::timeout(TEST_TIMEOUT, metrics_sub.next_event())
        .await
        .expect("metrics stream must terminate on full peer revocation");
    assert!(
        after_revoke.is_err() || matches!(after_revoke, Ok(None)),
        "revoked peer metrics stream must terminate, got {after_revoke:?}"
    );

    cancel.cancel();
    let _ = tokio::time::timeout(TEST_TIMEOUT, h_task).await;
}

#[tokio::test]
async fn max_subscriptions_per_peer_enforced_and_reclaimed_on_unsubscribe() {
    let dir = tempfile::tempdir().unwrap();
    let host_peer = peer('e');
    let client_peer = peer('f');
    let coord = setup_coordinator(&dir, host_peer.clone(), client_peer.clone());

    let srv = sid("srv-limit");
    coord
        .trust_store()
        .set_grant(&client_peer, srv.clone(), GrantLevel::Admin)
        .unwrap();

    let catalog = Arc::new(FakeCatalog::default());
    catalog.insert_server(
        HostServerRecord {
            server_id: srv.clone(),
            display_name: "Limit".into(),
            lifecycle_state: RemoteServerStatus::Stopped,
            supported_actions: c2_supported_actions(),
        },
        Err(HostReadError::Unavailable),
    );

    let hub = Arc::new(HostStreamHub::new());
    let handler = HostControlChannelHandler::with_stream_hub(
        Arc::new(CoordinatorPolicySource(coord)),
        Arc::new(|| true),
        catalog,
        hub.clone(),
    );
    let (host_conn, client_conn) = DuplexConnection::pair(host_peer, client_peer.clone());
    let cancel = CancelToken::new();
    let h_task = tokio::spawn(handler.handle_connection(
        SessionContext {
            session_id: SessionId::new(30),
            generation: 1,
            peer_id: client_peer.clone(),
            protocol: RemoteProtocol::Control,
            cancel: cancel.clone(),
        },
        host_conn,
    ));

    let client = RemoteControlClient::new(client_conn.as_ref());
    let mut subs = Vec::new();
    for _ in 0..MAX_SUBSCRIPTIONS_PER_PEER {
        subs.push(client.subscribe_status(&srv).await.unwrap());
    }
    assert_eq!(
        hub.active_subscription_count_for_peer(&client_peer),
        MAX_SUBSCRIPTIONS_PER_PEER
    );

    // 9th subscription must fail with Busy.
    let err = match client.subscribe_status(&srv).await {
        Ok(_) => panic!("exceeding MAX_SUBSCRIPTIONS_PER_PEER must fail"),
        Err(err) => err,
    };
    assert!(matches!(
        err,
        ControlClientError::Remote(RemoteWireError::Busy)
    ));

    // Unsubscribe 1 -> frees a slot so a new subscription succeeds.
    let first_sub = subs.remove(0);
    first_sub.unsubscribe().await.unwrap();
    tokio::time::timeout(TEST_TIMEOUT, async {
        while hub.active_subscription_count_for_peer(&client_peer) >= MAX_SUBSCRIPTIONS_PER_PEER {
            tokio::task::yield_now().await;
        }
    })
    .await
    .expect("slot released after unsubscribe");

    let replacement = client.subscribe_status(&srv).await.unwrap();
    subs.push(replacement);
    assert_eq!(
        hub.active_subscription_count_for_peer(&client_peer),
        MAX_SUBSCRIPTIONS_PER_PEER
    );

    for sub in subs {
        sub.unsubscribe().await.unwrap();
    }
    cancel.cancel();
    let _ = tokio::time::timeout(TEST_TIMEOUT, h_task).await;
}

#[tokio::test]
async fn iroh_loopback_streams_status_metrics_logs_and_negotiates_stream_capabilities() {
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

    let srv = sid("iroh-srv");
    host_mgr
        .coordinator()
        .trust_store()
        .register_peer(client_peer.clone(), Some("Controller".into()), Some(1))
        .unwrap();
    host_mgr
        .coordinator()
        .trust_store()
        .set_grant(&client_peer, srv.clone(), GrantLevel::Admin)
        .unwrap();

    let catalog = Arc::new(FakeCatalog::default());
    catalog.insert_server(
        HostServerRecord {
            server_id: srv.clone(),
            display_name: "Loopback".into(),
            lifecycle_state: RemoteServerStatus::Starting,
            supported_actions: c2_supported_actions(),
        },
        Ok(ServerMetrics {
            sample_time_unix_ms: 42_000,
            cpu_percent: 3.5,
            memory_mb: 256.5,
            tps: Some(20.0),
            online_players: Some(1),
        }),
    );

    let hub = Arc::new(HostStreamHub::with_config(HostStreamHubConfig {
        metrics_sample_interval: Duration::from_millis(50),
        ..HostStreamHubConfig::default()
    }));
    let host_mgr = host_mgr.with_host_catalog_and_hub(catalog.clone(), hub.clone());
    let snap = host_mgr.enable_host().await.unwrap();

    let session = client_mgr
        .connect_peer(
            PeerDialTarget::new(host_peer, snap.host_direct_addrs),
            RemoteProtocol::Control,
        )
        .await
        .unwrap();

    let client = RemoteControlClient::new(session.connection.as_ref());
    let caps = client.negotiate(Vec::new()).await.unwrap();
    assert_eq!(
        caps.supported_capabilities,
        vec![
            ControlCapability::Catalog,
            ControlCapability::Metrics,
            ControlCapability::StatusStream,
            ControlCapability::MetricsStream,
            ControlCapability::LogStream,
        ]
    );

    let mut status_sub = client.subscribe_status(&srv).await.unwrap();
    let mut metrics_sub = client.subscribe_metrics(&srv).await.unwrap();
    let mut logs_sub = client.subscribe_logs(&srv).await.unwrap();

    catalog.set_status(&srv, RemoteServerStatus::Running);
    hub.publish_server_status(&srv, RemoteServerStatus::Running);
    hub.publish_server_log(&srv, "info", "iroh live log");

    let s_ev = tokio::time::timeout(TEST_TIMEOUT, status_sub.next_event())
        .await
        .unwrap()
        .unwrap()
        .unwrap();
    assert!(matches!(
        s_ev,
        StatusStreamUpdate::Changed {
            lifecycle_state: RemoteServerStatus::Running,
            ..
        }
    ));

    let m_ev = tokio::time::timeout(TEST_TIMEOUT, metrics_sub.next_event())
        .await
        .unwrap()
        .unwrap()
        .unwrap();
    assert!(matches!(m_ev, MetricsStreamUpdate::Sample { .. }));

    let l_ev = tokio::time::timeout(TEST_TIMEOUT, logs_sub.next_event())
        .await
        .unwrap()
        .unwrap()
        .unwrap();
    assert!(matches!(
        l_ev,
        LogStreamUpdate::Line {
            severity: RemoteLogSeverity::Info,
            ref text,
            truncated: false,
            ..
        } if text == "iroh live log"
    ));

    // Explicit unsubscribe via control request works cleanly.
    let log_id = logs_sub.subscription_id().clone();
    client.unsubscribe(&log_id).await.unwrap();
    let closed_ev = tokio::time::timeout(TEST_TIMEOUT, logs_sub.next_event())
        .await
        .unwrap()
        .unwrap();
    assert_eq!(closed_ev, None);

    status_sub.unsubscribe().await.unwrap();
    metrics_sub.unsubscribe().await.unwrap();

    host_mgr.shutdown().await.unwrap();
    client_mgr.shutdown().await.unwrap();
}
