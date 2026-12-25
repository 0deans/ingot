//! Application-owned outbound remote control sessions and bounded stream forwarding tasks.

use std::collections::{HashMap, HashSet, VecDeque};
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, RwLock};
use std::time::Duration;

use super::ticket_index::{TicketIndex, TicketIndexError};
use super::RemoteControlBackend;
use ingot_remote::{
    CancelToken, ConnectionPathKind, ControlCapability, ControlClientError, LogStreamUpdate,
    LogsSubscription, MetricsStreamUpdate, MetricsSubscription, MutationAction, OperationId,
    OperationSnapshot, PeerDialTarget, PeerId, RemoteConnection, RemoteControlClient, RemoteError,
    RemoteLogSeverity, RemoteProtocol, RemoteServerStatus, RemoteWireError, ServerId,
    ServerMetrics, ServerSummary, ServersPage, SessionId, StatusStreamUpdate, StatusSubscription,
    SubscriptionId,
};
use thiserror::Error;
use tokio::task::JoinHandle;

use ingot_remote::OperationTicket;

const MAX_RETIRED_SESSIONS: usize = 256;
const SUBSCRIPTION_CLEANUP_TIMEOUT: Duration = Duration::from_millis(500);

/// Lifecycle state of a local outbound `ingot/remote/1` control session.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum RemoteConnectionState {
    Connecting,
    Connected,
    Disconnected,
}

/// Domain notification emitted whenever an outbound control session changes state.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct RemoteConnectionNotice {
    pub(crate) session_id: SessionId,
    pub(crate) peer_id: PeerId,
    pub(crate) state: RemoteConnectionState,
    pub(crate) path_kind: ConnectionPathKind,
    pub(crate) reason: Option<String>,
}

/// Result returned once an outbound `ingot/remote/1` control session connects and negotiates.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct RemoteConnectOutcome {
    pub(crate) session_id: SessionId,
    pub(crate) peer_id: PeerId,
    pub(crate) state: RemoteConnectionState,
    pub(crate) path_kind: ConnectionPathKind,
    pub(crate) negotiated_capabilities: Vec<ControlCapability>,
}

/// Kind of live per-server remote monitoring stream.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub(crate) enum RemoteSubscriptionKind {
    Status,
    Metrics,
    Logs,
}

/// Initial baseline snapshot returned synchronously when a subscription opens.
#[derive(Debug, Clone, PartialEq)]
pub(crate) enum RemoteSubscriptionBaselineData {
    Status {
        summary: ServerSummary,
    },
    Metrics {
        summary: ServerSummary,
        metrics: Option<ServerMetrics>,
    },
    Logs,
}

/// Result returned to local callers when a remote subscription starts.
#[derive(Debug, Clone, PartialEq)]
pub(crate) struct RemoteSubscribeOutcome {
    pub(crate) subscription_id: SubscriptionId,
    pub(crate) session_id: SessionId,
    pub(crate) server_id: ServerId,
    pub(crate) kind: RemoteSubscriptionKind,
    pub(crate) baseline_cursor: u64,
    pub(crate) baseline: RemoteSubscriptionBaselineData,
}

/// Typed error code carried when a remote stream terminates unexpectedly or is denied.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum RemoteStreamErrorKind {
    IncompatibleVersion,
    InvalidInput,
    Unavailable,
    Denied,
    Unsupported,
    Busy,
    RateLimited,
    Disconnected,
    Timeout,
    StorageFailure,
    UncertainOutcome,
    ProtocolViolation,
}

/// Domain notification emitted for each live stream update or termination.
#[derive(Debug, Clone, PartialEq)]
pub(crate) struct RemoteStreamNotice {
    pub(crate) session_id: SessionId,
    pub(crate) subscription_id: SubscriptionId,
    pub(crate) server_id: ServerId,
    pub(crate) kind: RemoteSubscriptionKind,
    pub(crate) sequence: u64,
    pub(crate) payload: RemoteStreamNoticePayload,
}

/// Typed payload carried by [`RemoteStreamNotice`].
#[derive(Debug, Clone, PartialEq)]
pub(crate) enum RemoteStreamNoticePayload {
    StatusChanged {
        lifecycle_state: RemoteServerStatus,
        coalesced: bool,
    },
    StatusReconciled {
        summary: ServerSummary,
    },
    MetricsSample {
        metrics: Option<ServerMetrics>,
        coalesced: bool,
    },
    MetricsReconciled {
        metrics: Option<ServerMetrics>,
    },
    LogLine {
        severity: RemoteLogSeverity,
        text: String,
        truncated: bool,
    },
    LogGap {
        dropped_count: u64,
    },
    Closed {
        error: Option<RemoteStreamErrorKind>,
    },
}

/// Callback boundary keeping [`OutboundControlRegistry`] decoupled from Tauri and IPC types.
pub(crate) trait RemoteEventSink: Send + Sync {
    fn on_connection_changed(&self, notice: RemoteConnectionNotice);
    fn on_stream_event(&self, notice: RemoteStreamNotice);
}

#[derive(Debug, Error)]
pub(crate) enum RemoteControlError {
    #[error(transparent)]
    Remote(#[from] RemoteError),
    #[error(transparent)]
    Control(#[from] ControlClientError),
    #[error("remote control session {0} was not found")]
    SessionNotFound(SessionId),
    #[error("remote control session {0} is disconnected")]
    SessionDisconnected(SessionId),
    #[error("remote operation identity expired from the durable index; reconcile it with the host before retrying")]
    OperationIdentityExpired,
    #[error("remote operation identity index is full and could not safely compact")]
    OperationIndexFull,
    #[error("remote operation identity index is unavailable: {0}")]
    OperationIndexUnavailable(String),
    #[error("remote session registry lock poisoned")]
    LockPoisoned,
}

struct ActiveSubscriptionEntry {
    cancel: CancelToken,
    task: JoinHandle<()>,
}

struct ActiveControlSession {
    session_id: SessionId,
    peer_id: PeerId,
    connection: Arc<dyn RemoteConnection>,
    cancel: CancelToken,
    disconnected_emitted: AtomicBool,
    subscriptions: Mutex<HashMap<SubscriptionId, ActiveSubscriptionEntry>>,
}

impl ActiveControlSession {
    fn emit_disconnected_once(&self, sink: Option<&Arc<dyn RemoteEventSink>>, reason: &str) {
        if self.disconnected_emitted.swap(true, Ordering::SeqCst) {
            return;
        }
        if let Some(sink) = sink {
            sink.on_connection_changed(RemoteConnectionNotice {
                session_id: self.session_id,
                peer_id: self.peer_id.clone(),
                state: RemoteConnectionState::Disconnected,
                path_kind: ConnectionPathKind::Resolving,
                reason: Some(reason.to_owned()),
            });
        }
    }
}

#[derive(Default)]
struct RegistryInner {
    sessions: HashMap<SessionId, Arc<ActiveControlSession>>,
    connecting: HashMap<SessionId, (PeerId, CancelToken)>,
    retired_order: VecDeque<SessionId>,
    retired_set: HashSet<SessionId>,
}

impl RegistryInner {
    fn mark_retired(&mut self, session_id: SessionId) {
        if self.retired_set.insert(session_id) {
            self.retired_order.push_back(session_id);
            while self.retired_order.len() > MAX_RETIRED_SESSIONS {
                if let Some(oldest) = self.retired_order.pop_front() {
                    self.retired_set.remove(&oldest);
                }
            }
        }
    }

    fn is_retired(&self, session_id: SessionId) -> bool {
        self.retired_set.contains(&session_id)
    }
}

/// Owns all active outbound `ingot/remote/1` control sessions and their stream tasks.
pub(crate) struct OutboundControlRegistry {
    inner: Arc<Mutex<RegistryInner>>,
    sink: RwLock<Option<Arc<dyn RemoteEventSink>>>,
    ticket_index: Arc<Mutex<TicketIndex>>,
}

impl Default for OutboundControlRegistry {
    fn default() -> Self {
        Self::new()
    }
}

impl OutboundControlRegistry {
    pub(crate) fn new() -> Self {
        Self {
            inner: Arc::new(Mutex::new(RegistryInner::default())),
            sink: RwLock::new(None),
            ticket_index: Arc::new(Mutex::new(TicketIndex::new(None))),
        }
    }

    pub(crate) fn with_durable_index(path: PathBuf) -> Self {
        Self {
            inner: Arc::new(Mutex::new(RegistryInner::default())),
            sink: RwLock::new(None),
            ticket_index: Arc::new(Mutex::new(TicketIndex::new(Some(path)))),
        }
    }

    pub(crate) fn set_event_sink(&self, sink: Arc<dyn RemoteEventSink>) {
        if let Ok(mut guard) = self.sink.write() {
            if guard.is_none() {
                *guard = Some(sink);
            }
        }
    }

    fn current_sink(&self) -> Option<Arc<dyn RemoteEventSink>> {
        self.sink.read().ok().and_then(|guard| guard.clone())
    }

    async fn with_ticket_index<T: Send + 'static>(
        &self,
        operation: impl FnOnce(&mut TicketIndex) -> Result<T, TicketIndexError> + Send + 'static,
    ) -> Result<T, RemoteControlError> {
        let index = Arc::clone(&self.ticket_index);
        tokio::task::spawn_blocking(move || {
            let mut guard = index.lock().map_err(|_| RemoteControlError::LockPoisoned)?;
            guard.load().map_err(map_ticket_index_error)?;
            operation(&mut guard).map_err(map_ticket_index_error)
        })
        .await
        .map_err(|error| {
            RemoteControlError::OperationIndexUnavailable(format!(
                "operation index task failed: {error}"
            ))
        })?
    }

    pub(super) async fn existing_ticket(
        &self,
        peer: &PeerId,
        operation: &OperationId,
    ) -> Result<Option<OperationTicket>, RemoteControlError> {
        let peer = peer.clone();
        let operation = operation.clone();
        self.with_ticket_index(move |index| {
            index.check_new_identity(&peer, &operation)?;
            Ok(index.get(&peer, &operation))
        })
        .await
    }

    pub(super) async fn remember_ticket(
        &self,
        peer: PeerId,
        operation: OperationId,
        ticket: OperationTicket,
    ) -> Result<OperationTicket, RemoteControlError> {
        self.with_ticket_index(move |index| index.resolve_or_insert(peer, operation, ticket))
            .await
    }
    pub(crate) async fn connect_peer(
        &self,
        backend: &Arc<dyn RemoteControlBackend>,
        peer_id: PeerId,
    ) -> Result<RemoteConnectOutcome, RemoteControlError> {
        let trust = backend.load_trust_state().await?;
        if !trust.state.peers.contains_key(&peer_id) {
            return Err(RemoteError::UnknownPeer(peer_id).into());
        }

        let session_id = backend.allocate_outbound_session_id()?;
        let connect_cancel = CancelToken::new();
        {
            let mut guard = self
                .inner
                .lock()
                .map_err(|_| RemoteControlError::LockPoisoned)?;
            guard
                .connecting
                .insert(session_id, (peer_id.clone(), connect_cancel.clone()));
        }

        let sink = self.current_sink();
        if let Some(ref sink) = sink {
            sink.on_connection_changed(RemoteConnectionNotice {
                session_id,
                peer_id: peer_id.clone(),
                state: RemoteConnectionState::Connecting,
                path_kind: ConnectionPathKind::Resolving,
                reason: None,
            });
        }

        let addrs = tokio::select! {
            biased;
            _ = connect_cancel.cancelled() => {
                self.retire_failed_connect(session_id, &peer_id, sink.as_ref(), "connect-cancelled");
                return Err(RemoteControlError::SessionDisconnected(session_id));
            }
            res = backend.discover_and_resolve_peer_addrs(&peer_id) => {
                match res {
                    Ok(addrs) => addrs,
                    Err(err) => {
                        self.retire_failed_connect(
                            session_id,
                            &peer_id,
                            sink.as_ref(),
                            "dial-hints-failed",
                        );
                        return Err(err.into());
                    }
                }
            }
        };
        let target = PeerDialTarget::new(peer_id.clone(), addrs);
        let handle = tokio::select! {
            biased;
            _ = connect_cancel.cancelled() => {
                self.retire_failed_connect(session_id, &peer_id, sink.as_ref(), "connect-cancelled");
                return Err(RemoteControlError::SessionDisconnected(session_id));
            }
            res = backend.connect_peer_with_session_id(session_id, target, RemoteProtocol::Control) => {
                match res {
                    Ok(handle) => handle,
                    Err(err) => {
                        self.retire_failed_connect(session_id, &peer_id, sink.as_ref(), "connect-failed");
                        return Err(err.into());
                    }
                }
            }
        };

        let offered: Vec<String> = ControlCapability::HOST_SUPPORTED
            .iter()
            .map(|cap| cap.as_str().to_owned())
            .collect();
        let control_client = RemoteControlClient::new(handle.connection.as_ref());
        let capabilities = tokio::select! {
            biased;
            _ = connect_cancel.cancelled() => {
                let _ = backend.disconnect_outbound_session(session_id);
                self.retire_failed_connect(session_id, &peer_id, sink.as_ref(), "connect-cancelled");
                return Err(RemoteControlError::SessionDisconnected(session_id));
            }
            res = control_client.negotiate(offered) => {
                match res {
                    Ok(info) => info,
                    Err(err) => {
                        let _ = backend.disconnect_outbound_session(session_id);
                        self.retire_failed_connect(
                            session_id,
                            &peer_id,
                            sink.as_ref(),
                            "negotiate-failed",
                        );
                        return Err(err.into());
                    }
                }
            }
        };

        // Re-verify peer trust after async dial/negotiate in case `revoke_peer` raced setup.
        match backend.load_trust_state().await {
            Ok(current_trust) if current_trust.state.peers.contains_key(&peer_id) => {}
            Ok(_) => {
                let _ = backend.disconnect_outbound_session(session_id);
                self.retire_failed_connect(session_id, &peer_id, sink.as_ref(), "peer-revoked");
                return Err(RemoteError::UnknownPeer(peer_id).into());
            }
            Err(err) => {
                let _ = backend.disconnect_outbound_session(session_id);
                self.retire_failed_connect(
                    session_id,
                    &peer_id,
                    sink.as_ref(),
                    "trust-load-failed",
                );
                return Err(err.into());
            }
        }

        if connect_cancel.is_cancelled()
            || handle.cancel.is_cancelled()
            || handle.connection.is_closed()
        {
            let _ = backend.disconnect_outbound_session(session_id);
            self.retire_failed_connect(session_id, &peer_id, sink.as_ref(), "connection-closed");
            return Err(RemoteControlError::SessionDisconnected(session_id));
        }

        let path_kind = handle.connection.path_kind();
        let session = Arc::new(ActiveControlSession {
            session_id,
            peer_id: peer_id.clone(),
            connection: handle.connection,
            cancel: handle.cancel,
            disconnected_emitted: AtomicBool::new(false),
            subscriptions: Mutex::new(HashMap::new()),
        });

        let registered = {
            let mut guard = self
                .inner
                .lock()
                .map_err(|_| RemoteControlError::LockPoisoned)?;
            guard.connecting.remove(&session_id);
            if connect_cancel.is_cancelled() || guard.is_retired(session_id) {
                false
            } else {
                guard.sessions.insert(session_id, Arc::clone(&session));
                true
            }
        };
        if !registered {
            let _ = backend.disconnect_outbound_session(session_id);
            self.retire_failed_connect(session_id, &peer_id, sink.as_ref(), "connect-cancelled");
            return Err(RemoteControlError::SessionDisconnected(session_id));
        }

        if let Some(ref sink) = sink {
            sink.on_connection_changed(RemoteConnectionNotice {
                session_id,
                peer_id: peer_id.clone(),
                state: RemoteConnectionState::Connected,
                path_kind,
                reason: None,
            });
        }

        self.spawn_connection_watcher(Arc::clone(backend), session, sink);

        Ok(RemoteConnectOutcome {
            session_id,
            peer_id,
            state: RemoteConnectionState::Connected,
            path_kind,
            negotiated_capabilities: capabilities.supported_capabilities,
        })
    }

    pub(crate) async fn disconnect_peer(
        &self,
        backend: &dyn RemoteControlBackend,
        session_id: SessionId,
    ) -> Result<(), RemoteControlError> {
        let session = {
            let mut guard = self
                .inner
                .lock()
                .map_err(|_| RemoteControlError::LockPoisoned)?;
            if let Some(session) = guard.sessions.remove(&session_id) {
                guard.mark_retired(session_id);
                Some(session)
            } else if let Some((_, cancel)) = guard.connecting.remove(&session_id) {
                cancel.cancel();
                guard.mark_retired(session_id);
                return Ok(());
            } else if guard.is_retired(session_id) {
                return Ok(());
            } else {
                return Err(RemoteControlError::SessionNotFound(session_id));
            }
        };

        if let Some(session) = session {
            let sink = self.current_sink();
            teardown_session(backend, &session, sink.as_ref(), "client-disconnected").await;
        }
        Ok(())
    }

    pub(crate) async fn disconnect_peer_sessions(
        &self,
        backend: &dyn RemoteControlBackend,
        peer_id: &PeerId,
        reason: &str,
    ) {
        let matching: Vec<Arc<ActiveControlSession>> = {
            let Ok(mut guard) = self.inner.lock() else {
                return;
            };
            let connecting_ids: Vec<SessionId> = guard
                .connecting
                .iter()
                .filter_map(|(id, (connecting_peer, _))| {
                    (connecting_peer == peer_id).then_some(*id)
                })
                .collect();
            for id in connecting_ids {
                if let Some((_, cancel)) = guard.connecting.remove(&id) {
                    cancel.cancel();
                    guard.mark_retired(id);
                }
            }
            let ids: Vec<SessionId> = guard
                .sessions
                .iter()
                .filter_map(|(id, session)| (&session.peer_id == peer_id).then_some(*id))
                .collect();
            let mut removed = Vec::with_capacity(ids.len());
            for id in ids {
                if let Some(session) = guard.sessions.remove(&id) {
                    guard.mark_retired(id);
                    removed.push(session);
                }
            }
            removed
        };

        let sink = self.current_sink();
        for session in matching {
            teardown_session(backend, &session, sink.as_ref(), reason).await;
        }
    }

    pub(crate) async fn disconnect_all_sessions(
        &self,
        backend: &dyn RemoteControlBackend,
        reason: &str,
    ) {
        let all_sessions: Vec<Arc<ActiveControlSession>> = {
            let Ok(mut guard) = self.inner.lock() else {
                return;
            };
            let connecting: Vec<(SessionId, CancelToken)> = guard
                .connecting
                .drain()
                .map(|(id, (_peer, cancel))| (id, cancel))
                .collect();
            for (id, cancel) in connecting {
                cancel.cancel();
                guard.mark_retired(id);
            }
            let sessions: Vec<(SessionId, Arc<ActiveControlSession>)> =
                guard.sessions.drain().collect();
            let mut removed = Vec::with_capacity(sessions.len());
            for (id, session) in sessions {
                guard.mark_retired(id);
                removed.push(session);
            }
            removed
        };

        let sink = self.current_sink();
        for session in all_sessions {
            teardown_session(backend, &session, sink.as_ref(), reason).await;
        }
    }

    pub(crate) async fn list_remote_servers(
        &self,
        session_id: SessionId,
        cursor: Option<ingot_remote::CatalogCursor>,
        limit: Option<u16>,
    ) -> Result<(PeerId, ServersPage), RemoteControlError> {
        let session = self.lookup_active_session(session_id)?;
        let client = RemoteControlClient::new(session.connection.as_ref());
        let page = client.list_servers(cursor, limit).await?;
        Ok((session.peer_id.clone(), page))
    }

    pub(crate) async fn subscribe_remote(
        &self,
        session_id: SessionId,
        server_id: ServerId,
        kind: RemoteSubscriptionKind,
    ) -> Result<RemoteSubscribeOutcome, RemoteControlError> {
        let session = self.lookup_active_session(session_id)?;
        let client = RemoteControlClient::new(session.connection.as_ref());

        let (sub_id, baseline, opened) = match kind {
            RemoteSubscriptionKind::Status => {
                let sub = client.subscribe_status(&server_id).await?;
                let sub_id = sub.subscription_id().clone();
                let baseline = RemoteSubscriptionBaselineData::Status {
                    summary: sub.current().clone(),
                };
                let owned = sub.into_owned(Arc::clone(&session.connection));
                (sub_id, baseline, OpenedSubscription::Status(owned))
            }
            RemoteSubscriptionKind::Metrics => {
                let sub = client.subscribe_metrics(&server_id).await?;
                let sub_id = sub.subscription_id().clone();
                let baseline = RemoteSubscriptionBaselineData::Metrics {
                    summary: sub.baseline_summary().clone(),
                    metrics: sub.latest_metrics().cloned(),
                };
                let owned = sub.into_owned(Arc::clone(&session.connection));
                (sub_id, baseline, OpenedSubscription::Metrics(owned))
            }
            RemoteSubscriptionKind::Logs => {
                let sub = client.subscribe_logs(&server_id).await?;
                let sub_id = sub.subscription_id().clone();
                (
                    sub_id,
                    RemoteSubscriptionBaselineData::Logs,
                    OpenedSubscription::Logs(sub),
                )
            }
        };

        let sub_cancel = CancelToken::new();
        let inserted = self.register_subscription_if_active(
            &session,
            &sub_id,
            &sub_cancel,
            &server_id,
            kind,
            opened,
        );
        if !inserted {
            return Err(RemoteControlError::SessionDisconnected(session_id));
        }

        // `StreamFrameEnvelope.sequence` starts at `1` per accepted subscription, so the
        // stream-sequence cursor immediately before the first live frame is always `0`.
        Ok(RemoteSubscribeOutcome {
            subscription_id: sub_id,
            session_id,
            server_id,
            kind,
            baseline_cursor: 0,
            baseline,
        })
    }

    pub(crate) async fn unsubscribe_remote(
        &self,
        session_id: SessionId,
        subscription_id: SubscriptionId,
    ) -> Result<(), RemoteControlError> {
        let session = {
            let guard = self
                .inner
                .lock()
                .map_err(|_| RemoteControlError::LockPoisoned)?;
            if let Some(session) = guard.sessions.get(&session_id) {
                Arc::clone(session)
            } else if guard.is_retired(session_id) {
                return Ok(());
            } else {
                return Err(RemoteControlError::SessionNotFound(session_id));
            }
        };

        let entry = {
            let Ok(mut subs) = session.subscriptions.lock() else {
                return Err(RemoteControlError::LockPoisoned);
            };
            subs.remove(&subscription_id)
        };

        if let Some(entry) = entry {
            stop_subscription_entry(entry).await;
        }
        Ok(())
    }

    pub(crate) async fn run_remote_action(
        &self,
        session_id: SessionId,
        server_id: ServerId,
        operation_id: OperationId,
        action: MutationAction,
    ) -> Result<(PeerId, OperationSnapshot), RemoteControlError> {
        let session = self.lookup_active_session(session_id)?;
        let peer_id = session.peer_id.clone();
        let client = RemoteControlClient::new(session.connection.as_ref());

        let ticket = match self.existing_ticket(&peer_id, &operation_id).await? {
            Some(ticket) => ticket,
            None => {
                let issued = client.issue_operation_ticket().await?;
                self.remember_ticket(peer_id.clone(), operation_id, issued)
                    .await?
            }
        };
        let host_operation_id = ticket.operation_id.clone();
        let issued_at_unix_ms = ticket.issued_at_unix_ms;
        let operation = client
            .run_action(
                &server_id,
                host_operation_id,
                action,
                issued_at_unix_ms,
                ticket,
            )
            .await?;
        Ok((peer_id, operation))
    }

    pub(crate) async fn get_remote_operation(
        &self,
        session_id: SessionId,
        operation_id: OperationId,
    ) -> Result<(PeerId, OperationSnapshot), RemoteControlError> {
        let session = self.lookup_active_session(session_id)?;
        let resolved_operation_id = match self
            .existing_ticket(&session.peer_id, &operation_id)
            .await?
        {
            Some(ticket) => ticket.operation_id,
            None => operation_id,
        };
        let client = RemoteControlClient::new(session.connection.as_ref());
        let operation = client.get_operation(&resolved_operation_id).await?;
        Ok((session.peer_id.clone(), operation))
    }

    pub(crate) fn shutdown_sync(&self) {
        let sessions: Vec<Arc<ActiveControlSession>> = {
            let Ok(mut guard) = self.inner.lock() else {
                return;
            };
            let connecting: Vec<_> = guard.connecting.drain().collect();
            for (id, (_, cancel)) in connecting {
                cancel.cancel();
                guard.mark_retired(id);
            }
            let drained: Vec<_> = guard.sessions.drain().map(|(_, s)| s).collect();
            for session in &drained {
                guard.mark_retired(session.session_id);
            }
            drained
        };

        for session in sessions {
            session.cancel.cancel();
            if let Ok(mut subs) = session.subscriptions.lock() {
                for (_, entry) in subs.drain() {
                    entry.cancel.cancel();
                    entry.task.abort();
                }
            }
        }
    }

    fn retire_failed_connect(
        &self,
        session_id: SessionId,
        peer_id: &PeerId,
        sink: Option<&Arc<dyn RemoteEventSink>>,
        reason: &str,
    ) {
        if let Ok(mut guard) = self.inner.lock() {
            guard.connecting.remove(&session_id);
            guard.mark_retired(session_id);
        }
        if let Some(sink) = sink {
            sink.on_connection_changed(RemoteConnectionNotice {
                session_id,
                peer_id: peer_id.clone(),
                state: RemoteConnectionState::Disconnected,
                path_kind: ConnectionPathKind::Resolving,
                reason: Some(reason.to_owned()),
            });
        }
    }

    fn lookup_active_session(
        &self,
        session_id: SessionId,
    ) -> Result<Arc<ActiveControlSession>, RemoteControlError> {
        let guard = self
            .inner
            .lock()
            .map_err(|_| RemoteControlError::LockPoisoned)?;
        if let Some(session) = guard.sessions.get(&session_id) {
            if session.cancel.is_cancelled() || session.connection.is_closed() {
                return Err(RemoteControlError::SessionDisconnected(session_id));
            }
            return Ok(Arc::clone(session));
        }
        if guard.is_retired(session_id) {
            return Err(RemoteControlError::SessionDisconnected(session_id));
        }
        Err(RemoteControlError::SessionNotFound(session_id))
    }

    fn register_subscription_if_active(
        &self,
        session: &Arc<ActiveControlSession>,
        sub_id: &SubscriptionId,
        sub_cancel: &CancelToken,
        server_id: &ServerId,
        kind: RemoteSubscriptionKind,
        opened: OpenedSubscription,
    ) -> bool {
        let Ok(guard) = self.inner.lock() else {
            return false;
        };
        let still_active = guard.sessions.contains_key(&session.session_id)
            && !session.cancel.is_cancelled()
            && !session.connection.is_closed();
        if !still_active {
            drop(guard);
            tokio::spawn(async move {
                let _ =
                    tokio::time::timeout(SUBSCRIPTION_CLEANUP_TIMEOUT, opened.unsubscribe()).await;
            });
            return false;
        }

        let Ok(mut subs) = session.subscriptions.lock() else {
            return false;
        };

        let task = spawn_subscription_forwarder(
            Arc::clone(session),
            sub_id.clone(),
            server_id.clone(),
            kind,
            sub_cancel.clone(),
            self.current_sink(),
            opened,
        );
        subs.insert(
            sub_id.clone(),
            ActiveSubscriptionEntry {
                cancel: sub_cancel.clone(),
                task,
            },
        );
        true
    }

    fn spawn_connection_watcher(
        &self,
        backend: Arc<dyn RemoteControlBackend>,
        session: Arc<ActiveControlSession>,
        sink: Option<Arc<dyn RemoteEventSink>>,
    ) {
        let inner = Arc::clone(&self.inner);
        tokio::spawn(async move {
            tokio::select! {
                biased;
                _ = session.cancel.cancelled() => return,
                _ = session.connection.closed() => {}
            }

            let removed = {
                let Ok(mut guard) = inner.lock() else {
                    return;
                };
                let entry = guard.sessions.remove(&session.session_id);
                if entry.is_some() {
                    guard.mark_retired(session.session_id);
                }
                entry
            };

            if let Some(active) = removed {
                let diagnostic = active.connection.close_diagnostic();
                let reason = diagnostic.as_deref().unwrap_or("connection-closed");
                eprintln!("[Remote] {} disconnected: {reason}", active.session_id);
                teardown_session(backend.as_ref(), &active, sink.as_ref(), reason).await;
            }
        });
    }
}

enum OpenedSubscription {
    Status(StatusSubscription<'static>),
    Metrics(MetricsSubscription<'static>),
    Logs(LogsSubscription),
}

impl OpenedSubscription {
    async fn unsubscribe(self) {
        match self {
            Self::Status(sub) => {
                let _ = sub.unsubscribe().await;
            }
            Self::Metrics(sub) => {
                let _ = sub.unsubscribe().await;
            }
            Self::Logs(sub) => {
                let _ = sub.unsubscribe().await;
            }
        }
    }
}

fn spawn_subscription_forwarder(
    session: Arc<ActiveControlSession>,
    subscription_id: SubscriptionId,
    server_id: ServerId,
    kind: RemoteSubscriptionKind,
    sub_cancel: CancelToken,
    sink: Option<Arc<dyn RemoteEventSink>>,
    opened: OpenedSubscription,
) -> JoinHandle<()> {
    tokio::spawn(async move {
        let mut last_seq = 0u64;
        let termination: Option<Option<RemoteStreamErrorKind>> = match opened {
            OpenedSubscription::Status(mut sub) => loop {
                let step = tokio::select! {
                    biased;
                    _ = sub_cancel.cancelled() => None,
                    _ = session.cancel.cancelled() => None,
                    res = sub.next_event() => Some(res),
                };
                match step {
                    None => {
                        let _ =
                            tokio::time::timeout(SUBSCRIPTION_CLEANUP_TIMEOUT, sub.unsubscribe())
                                .await;
                        break None;
                    }
                    Some(Ok(Some(update))) => {
                        let (seq, payload) = match update {
                            StatusStreamUpdate::Changed {
                                sequence,
                                lifecycle_state,
                                coalesced,
                            } => (
                                sequence,
                                RemoteStreamNoticePayload::StatusChanged {
                                    lifecycle_state,
                                    coalesced,
                                },
                            ),
                            StatusStreamUpdate::Reconciled { sequence, summary } => (
                                sequence,
                                RemoteStreamNoticePayload::StatusReconciled { summary },
                            ),
                        };
                        last_seq = seq;
                        emit_stream_notice(
                            sink.as_ref(),
                            session.session_id,
                            &subscription_id,
                            &server_id,
                            kind,
                            seq,
                            payload,
                        );
                    }
                    Some(Ok(None)) => break Some(None),
                    Some(Err(err)) => break Some(Some(map_client_error(&err))),
                }
            },
            OpenedSubscription::Metrics(mut sub) => loop {
                let step = tokio::select! {
                    biased;
                    _ = sub_cancel.cancelled() => None,
                    _ = session.cancel.cancelled() => None,
                    res = sub.next_event() => Some(res),
                };
                match step {
                    None => {
                        let _ =
                            tokio::time::timeout(SUBSCRIPTION_CLEANUP_TIMEOUT, sub.unsubscribe())
                                .await;
                        break None;
                    }
                    Some(Ok(Some(update))) => {
                        let (seq, payload) = match update {
                            MetricsStreamUpdate::Sample {
                                sequence,
                                metrics,
                                coalesced,
                            } => (
                                sequence,
                                RemoteStreamNoticePayload::MetricsSample { metrics, coalesced },
                            ),
                            MetricsStreamUpdate::Reconciled { sequence, metrics } => (
                                sequence,
                                RemoteStreamNoticePayload::MetricsReconciled { metrics },
                            ),
                        };
                        last_seq = seq;
                        emit_stream_notice(
                            sink.as_ref(),
                            session.session_id,
                            &subscription_id,
                            &server_id,
                            kind,
                            seq,
                            payload,
                        );
                    }
                    Some(Ok(None)) => break Some(None),
                    Some(Err(err)) => break Some(Some(map_client_error(&err))),
                }
            },
            OpenedSubscription::Logs(mut sub) => loop {
                let step = tokio::select! {
                    biased;
                    _ = sub_cancel.cancelled() => None,
                    _ = session.cancel.cancelled() => None,
                    res = sub.next_event() => Some(res),
                };
                match step {
                    None => {
                        let _ =
                            tokio::time::timeout(SUBSCRIPTION_CLEANUP_TIMEOUT, sub.unsubscribe())
                                .await;
                        break None;
                    }
                    Some(Ok(Some(update))) => {
                        let (seq, payload) = match update {
                            LogStreamUpdate::Line {
                                sequence,
                                severity,
                                text,
                                truncated,
                            } => (
                                sequence,
                                RemoteStreamNoticePayload::LogLine {
                                    severity,
                                    text,
                                    truncated,
                                },
                            ),
                            LogStreamUpdate::Gap {
                                sequence,
                                dropped_count,
                            } => (
                                sequence,
                                RemoteStreamNoticePayload::LogGap { dropped_count },
                            ),
                        };
                        last_seq = seq;
                        emit_stream_notice(
                            sink.as_ref(),
                            session.session_id,
                            &subscription_id,
                            &server_id,
                            kind,
                            seq,
                            payload,
                        );
                    }
                    Some(Ok(None)) => break Some(None),
                    Some(Err(err)) => break Some(Some(map_client_error(&err))),
                }
            },
        };

        if let Ok(mut subs) = session.subscriptions.lock() {
            subs.remove(&subscription_id);
        }

        if let Some(closed_error) = termination {
            emit_stream_notice(
                sink.as_ref(),
                session.session_id,
                &subscription_id,
                &server_id,
                kind,
                last_seq.saturating_add(1),
                RemoteStreamNoticePayload::Closed {
                    error: closed_error,
                },
            );
        }
    })
}

fn emit_stream_notice(
    sink: Option<&Arc<dyn RemoteEventSink>>,
    session_id: SessionId,
    subscription_id: &SubscriptionId,
    server_id: &ServerId,
    kind: RemoteSubscriptionKind,
    sequence: u64,
    payload: RemoteStreamNoticePayload,
) {
    if let Some(sink) = sink {
        sink.on_stream_event(RemoteStreamNotice {
            session_id,
            subscription_id: subscription_id.clone(),
            server_id: server_id.clone(),
            kind,
            sequence,
            payload,
        });
    }
}

fn map_ticket_index_error(error: TicketIndexError) -> RemoteControlError {
    match error {
        TicketIndexError::Full => RemoteControlError::OperationIndexFull,
        TicketIndexError::Expired => RemoteControlError::OperationIdentityExpired,
        TicketIndexError::Unavailable(reason) => {
            RemoteControlError::OperationIndexUnavailable(reason)
        }
    }
}

async fn teardown_session(
    backend: &dyn RemoteControlBackend,
    session: &ActiveControlSession,
    sink: Option<&Arc<dyn RemoteEventSink>>,
    reason: &str,
) {
    session.cancel.cancel();
    let drained: Vec<ActiveSubscriptionEntry> = {
        match session.subscriptions.lock() {
            Ok(mut subs) => subs.drain().map(|(_, entry)| entry).collect(),
            Err(_) => Vec::new(),
        }
    };
    for entry in drained {
        stop_subscription_entry(entry).await;
    }
    let _ = backend.disconnect_outbound_session(session.session_id);
    session.emit_disconnected_once(sink, reason);
}

async fn stop_subscription_entry(entry: ActiveSubscriptionEntry) {
    entry.cancel.cancel();
    let abort_handle = entry.task.abort_handle();
    if tokio::time::timeout(SUBSCRIPTION_CLEANUP_TIMEOUT, entry.task)
        .await
        .is_err()
    {
        abort_handle.abort();
    }
}

fn map_client_error(err: &ControlClientError) -> RemoteStreamErrorKind {
    match err {
        ControlClientError::Remote(wire) => match wire {
            RemoteWireError::IncompatibleVersion => RemoteStreamErrorKind::IncompatibleVersion,
            RemoteWireError::InvalidInput => RemoteStreamErrorKind::InvalidInput,
            RemoteWireError::Unavailable => RemoteStreamErrorKind::Unavailable,
            RemoteWireError::Denied => RemoteStreamErrorKind::Denied,
            RemoteWireError::Unsupported => RemoteStreamErrorKind::Unsupported,
            RemoteWireError::Busy => RemoteStreamErrorKind::Busy,
            RemoteWireError::RateLimited { .. } => RemoteStreamErrorKind::RateLimited,
            RemoteWireError::Disconnected => RemoteStreamErrorKind::Disconnected,
            RemoteWireError::Timeout => RemoteStreamErrorKind::Timeout,
            RemoteWireError::StorageFailure => RemoteStreamErrorKind::StorageFailure,
            RemoteWireError::UncertainOutcome => RemoteStreamErrorKind::UncertainOutcome,
        },
        ControlClientError::Timeout => RemoteStreamErrorKind::Timeout,
        ControlClientError::Transport(_) => RemoteStreamErrorKind::Disconnected,
        ControlClientError::Framing(_) | ControlClientError::ProtocolViolation(_) => {
            RemoteStreamErrorKind::ProtocolViolation
        }
    }
}
