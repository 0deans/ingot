use std::collections::HashSet;
use std::future::Future;
use std::net::SocketAddr;
use std::pin::Pin;
use std::sync::{Arc, Mutex};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use tokio::sync::Semaphore;

use super::state::{ActiveListener, ActiveSessionEntry, CancelToken, ManagerState, SessionId};
use crate::connectivity::{ConnectivityMode, ConnectivityPolicy, HostState, HostUnavailableReason};
use crate::identity::{IdentityKeyProvider, IdentitySecretStore};
use crate::ids::PeerId;
use crate::lan::filter_addrs_for_scope;
use crate::protocol::{
    read_bounded_frame, write_bounded_frame, FrameError, RemoteProtocol, MAX_FRAME_BYTES,
};
use crate::transport::{
    PendingIncoming, RemoteClientEndpoint, RemoteConnection, RemoteHostEndpoint,
};
use crate::trust_store::{RemoteTrustCoordinator, TrustStorageBackend, TrustStoreError};

/// Application close code sent when inbound hosting is disabled or retired.
pub const CLOSE_HOST_DISABLED: u32 = 1001;
/// Application close code sent when an unauthenticated or untrusted peer attempts control.
pub const CLOSE_UNKNOWN_PEER: u32 = 1002;
/// Application close code sent when pairing ALPN arrives while pairing admission is closed.
pub const CLOSE_PAIRING_INACTIVE: u32 = 1003;
/// Application close code sent for unrecognized ALPN protocols.
pub const CLOSE_UNSUPPORTED_ALPN: u32 = 1004;
/// Application close code sent when connected peer capacity is exceeded.
pub const CLOSE_CAPACITY_EXCEEDED: u32 = 1005;
/// Application close code sent when a session is retired by revocation, downgrade, or mode change.
pub const CLOSE_SESSION_RETIRED: u32 = 1006;
/// Application close code sent when initial framing is malformed or oversized.
pub const CLOSE_INVALID_FRAMING: u32 = 1007;

/// Immutable session metadata passed to control or pairing channel handlers.
#[derive(Debug, Clone)]
pub struct SessionContext {
    pub session_id: SessionId,
    pub generation: u64,
    pub peer_id: PeerId,
    pub protocol: RemoteProtocol,
    pub cancel: CancelToken,
}

/// Async handler invoked for admitted `ingot/remote/1` control connections.
pub trait ControlChannelHandler: Send + Sync {
    fn handle_connection(
        &self,
        ctx: SessionContext,
        connection: Arc<dyn RemoteConnection>,
    ) -> Pin<Box<dyn Future<Output = ()> + Send>>;
}

/// Async handler invoked for admitted `ingot/pair/1` pairing connections.
pub trait PairingChannelHandler: Send + Sync {
    fn handle_connection(
        &self,
        ctx: SessionContext,
        connection: Arc<dyn RemoteConnection>,
    ) -> Pin<Box<dyn Future<Output = ()> + Send>>;
}

/// Default B3 bounded control handler before C1/D1 protocol dispatch is wired.
///
/// Enforces bounded initial frame validation and reacts immediately to session cancellation.
#[derive(Debug, Default, Clone, Copy)]
pub struct DefaultControlChannelHandler;

impl ControlChannelHandler for DefaultControlChannelHandler {
    fn handle_connection(
        &self,
        ctx: SessionContext,
        connection: Arc<dyn RemoteConnection>,
    ) -> Pin<Box<dyn Future<Output = ()> + Send>> {
        Box::pin(async move {
            loop {
                let accept_res = tokio::select! {
                    biased;
                    _ = ctx.cancel.cancelled() => {
                        connection.close(CLOSE_SESSION_RETIRED, b"session-retired");
                        return;
                    }
                    res = connection.accept_bi() => res,
                };
                let mut stream = match accept_res {
                    Ok(stream) => stream,
                    Err(_) => return,
                };
                let read_res = tokio::select! {
                    biased;
                    _ = ctx.cancel.cancelled() => {
                        connection.close(CLOSE_SESSION_RETIRED, b"session-retired");
                        return;
                    }
                    res = read_bounded_frame(&mut stream.recv, MAX_FRAME_BYTES) => res,
                };
                match read_res {
                    Ok(_payload) => {
                        let _ = write_bounded_frame(
                            &mut stream.send,
                            b"ingot/remote/1:control-ready",
                            MAX_FRAME_BYTES,
                        )
                        .await;
                        let _ = stream.send.finish();
                    }
                    Err(
                        FrameError::FrameTooLarge { .. }
                        | FrameError::EmptyFrame
                        | FrameError::TruncatedHeader { .. }
                        | FrameError::TruncatedPayload,
                    ) => {
                        connection.close(CLOSE_INVALID_FRAMING, b"invalid-framing");
                        return;
                    }
                    Err(FrameError::UnexpectedEof | FrameError::Io(_)) => return,
                }
            }
        })
    }
}

/// Default B3 pairing gate handler before B4 pairing protocol state machine is wired.
#[derive(Debug, Default, Clone, Copy)]
pub struct DefaultPairingChannelHandler;

impl PairingChannelHandler for DefaultPairingChannelHandler {
    fn handle_connection(
        &self,
        ctx: SessionContext,
        connection: Arc<dyn RemoteConnection>,
    ) -> Pin<Box<dyn Future<Output = ()> + Send>> {
        Box::pin(async move {
            tokio::select! {
                biased;
                _ = ctx.cancel.cancelled() => {
                    connection.close(CLOSE_SESSION_RETIRED, b"pairing-retired");
                }
                _ = connection.closed() => {}
            }
        })
    }
}

#[allow(clippy::too_many_arguments)]
pub(super) fn spawn_accept_loop<S, K, B, H, C>(
    endpoint: Arc<H>,
    generation: u64,
    accept_cancel: CancelToken,
    coordinator: Arc<RemoteTrustCoordinator<S, K, B>>,
    state: Arc<Mutex<ManagerState<H, C>>>,
    policy: ConnectivityPolicy,
    control_handler: Arc<dyn ControlChannelHandler>,
    pairing_handler: Arc<dyn PairingChannelHandler>,
    handshake_permits: Arc<Semaphore>,
) -> tokio::task::JoinHandle<()>
where
    S: IdentitySecretStore + 'static,
    K: IdentityKeyProvider + 'static,
    B: TrustStorageBackend + 'static,
    H: RemoteHostEndpoint + 'static,
    C: RemoteClientEndpoint + 'static,
{
    tokio::spawn(async move {
        loop {
            let incoming_opt = tokio::select! {
                biased;
                _ = accept_cancel.cancelled() => None,
                incoming = endpoint.accept() => incoming,
            };

            let Some(pending) = incoming_opt else {
                break;
            };

            // An idle accept must leave every permit available. Relay recovery
            // uses these permits to protect handshakes before session registration.
            let permit = tokio::select! {
                biased;
                _ = accept_cancel.cancelled() => {
                    pending.refuse();
                    break;
                }
                permit = handshake_permits.clone().acquire_owned() => match permit {
                    Ok(permit) => permit,
                    Err(_) => {
                        pending.refuse();
                        break;
                    }
                },
            };

            let coordinator = coordinator.clone();
            let state = state.clone();
            let policy = policy.clone();
            let control_handler = control_handler.clone();
            let pairing_handler = pairing_handler.clone();
            let accept_cancel = accept_cancel.clone();

            tokio::spawn(async move {
                let _permit = permit;
                handle_pending_incoming(
                    pending,
                    generation,
                    &accept_cancel,
                    &coordinator,
                    &state,
                    &policy,
                    &control_handler,
                    &pairing_handler,
                )
                .await;
            });
        }
    })
}

#[allow(clippy::too_many_arguments)]
async fn handle_pending_incoming<S, K, B, H, C>(
    pending: Box<dyn PendingIncoming>,
    listener_generation: u64,
    accept_cancel: &CancelToken,
    coordinator: &Arc<RemoteTrustCoordinator<S, K, B>>,
    state: &Arc<Mutex<ManagerState<H, C>>>,
    policy: &ConnectivityPolicy,
    control_handler: &Arc<dyn ControlChannelHandler>,
    pairing_handler: &Arc<dyn PairingChannelHandler>,
) where
    S: IdentitySecretStore + 'static,
    K: IdentityKeyProvider + 'static,
    B: TrustStorageBackend + 'static,
    H: RemoteHostEndpoint + 'static,
    C: RemoteClientEndpoint + 'static,
{
    if accept_cancel.is_cancelled() {
        pending.refuse();
        return;
    }

    let handshake_res = tokio::select! {
        biased;
        _ = accept_cancel.cancelled() => return,
        res = tokio::time::timeout(policy.handshake_timeout, pending.finish_handshake()) => res,
    };

    let Ok(Ok(incoming)) = handshake_res else {
        return;
    };

    let conn = incoming.connection;
    let Ok(protocol) = RemoteProtocol::from_alpn(&incoming.alpn) else {
        conn.close(CLOSE_UNSUPPORTED_ALPN, b"unsupported-alpn");
        return;
    };

    match protocol {
        RemoteProtocol::Pairing => {
            let registered = register_pairing_session(
                state,
                listener_generation,
                &incoming.remote_peer_id,
                &conn,
                policy.max_connected_peers,
            );
            let Some((ctx, session_id)) = registered else {
                return;
            };
            pairing_handler.handle_connection(ctx, conn).await;
            remove_inbound_session(state, session_id);
        }
        RemoteProtocol::Control => {
            if !is_listener_active_for_control(state, listener_generation) {
                conn.close(CLOSE_HOST_DISABLED, b"host-disabled");
                return;
            }

            let coord = coordinator.clone();
            let trust_policy_res =
                tokio::task::spawn_blocking(move || coord.trust_store().load_policy()).await;

            let trust_policy = match trust_policy_res {
                Ok(Ok(loaded)) => loaded,
                Ok(Err(TrustStoreError::InboundAccessHalted)) => {
                    conn.close(CLOSE_HOST_DISABLED, b"inbound-halted");
                    if let Ok(mut guard) = state.lock() {
                        guard.host_enabled = false;
                        guard.host_state =
                            HostState::Unavailable(HostUnavailableReason::InboundAccessHalted);
                    }
                    return;
                }
                Ok(Err(_)) | Err(_) => {
                    conn.close(CLOSE_HOST_DISABLED, b"trust-unavailable");
                    return;
                }
            };

            if !trust_policy.has_peer(&incoming.remote_peer_id) {
                conn.close(CLOSE_UNKNOWN_PEER, b"unknown-peer");
                return;
            }

            let listener_mode = state
                .lock()
                .ok()
                .and_then(|guard| guard.effective_mode)
                .unwrap_or(ConnectivityMode::LanOnly);
            let observed_addrs =
                filter_observed_peer_addrs(&conn.remote_addrs(), listener_mode, policy.lan_scope);
            let now_unix_ms = current_unix_ms();
            let coord_for_reachability = coordinator.clone();
            let peer_for_reachability = incoming.remote_peer_id.clone();
            let reachability_res = tokio::task::spawn_blocking(move || {
                coord_for_reachability
                    .trust_store()
                    .update_peer_reachability(&peer_for_reachability, observed_addrs, now_unix_ms)
            })
            .await;

            match reachability_res {
                Ok(Ok(())) => {}
                Ok(Err(TrustStoreError::InboundAccessHalted)) => {
                    conn.close(CLOSE_HOST_DISABLED, b"inbound-halted");
                    if let Ok(mut guard) = state.lock() {
                        guard.host_enabled = false;
                        guard.host_state =
                            HostState::Unavailable(HostUnavailableReason::InboundAccessHalted);
                    }
                    return;
                }
                Ok(Err(_)) | Err(_) => {
                    conn.close(CLOSE_HOST_DISABLED, b"trust-unavailable");
                    return;
                }
            }

            let registered = register_control_session(
                state,
                listener_generation,
                &incoming.remote_peer_id,
                &conn,
                policy.max_connected_peers,
            );
            let Some((ctx, session_id)) = registered else {
                return;
            };

            // Re-verify peer trust AFTER inserting into `inbound_sessions` so a concurrent
            // `revoke_peer` that drained sessions before insertion cannot leave a revoked session alive.
            let coord_after = coordinator.clone();
            let post_register_policy =
                tokio::task::spawn_blocking(move || coord_after.trust_store().load_policy()).await;
            match post_register_policy {
                Ok(Ok(current_policy)) if current_policy.has_peer(&incoming.remote_peer_id) => {}
                Ok(Ok(_)) => {
                    remove_inbound_session(state, session_id);
                    conn.close(CLOSE_UNKNOWN_PEER, b"unknown-peer");
                    return;
                }
                Ok(Err(TrustStoreError::InboundAccessHalted)) => {
                    remove_inbound_session(state, session_id);
                    conn.close(CLOSE_HOST_DISABLED, b"inbound-halted");
                    if let Ok(mut guard) = state.lock() {
                        guard.host_enabled = false;
                        guard.host_state =
                            HostState::Unavailable(HostUnavailableReason::InboundAccessHalted);
                    }
                    return;
                }
                Ok(Err(_)) | Err(_) => {
                    remove_inbound_session(state, session_id);
                    conn.close(CLOSE_HOST_DISABLED, b"trust-unavailable");
                    return;
                }
            }

            control_handler.handle_connection(ctx, conn).await;
            remove_inbound_session(state, session_id);
        }
    }
}

fn is_listener_active_for_control<H: RemoteHostEndpoint, C: RemoteClientEndpoint>(
    state: &Arc<Mutex<ManagerState<H, C>>>,
    listener_generation: u64,
) -> bool {
    let Ok(guard) = state.lock() else {
        return false;
    };
    guard.host_enabled
        && guard.host_state == HostState::Listening
        && guard
            .active_listener
            .as_ref()
            .is_some_and(|listener| listener.generation == listener_generation)
}

fn register_pairing_session<H: RemoteHostEndpoint, C: RemoteClientEndpoint>(
    state: &Arc<Mutex<ManagerState<H, C>>>,
    listener_generation: u64,
    peer_id: &PeerId,
    conn: &Arc<dyn RemoteConnection>,
    max_peers: usize,
) -> Option<(SessionContext, SessionId)> {
    let mut guard = state.lock().ok()?;
    let listener_valid = guard
        .active_listener
        .as_ref()
        .is_some_and(|listener| listener.generation == listener_generation);
    if !guard.pairing_active || !listener_valid {
        conn.close(CLOSE_PAIRING_INACTIVE, b"pairing-inactive");
        return None;
    }
    if guard.inbound_sessions.len() >= max_peers.saturating_mul(2).max(1) {
        conn.close(CLOSE_CAPACITY_EXCEEDED, b"capacity-exceeded");
        return None;
    }

    let session_id = guard.allocate_session_id();
    let cancel = CancelToken::new();
    let generation = guard.host_generation;
    guard.inbound_sessions.insert(
        session_id,
        ActiveSessionEntry {
            peer_id: peer_id.clone(),
            protocol: RemoteProtocol::Pairing,
            cancel: cancel.clone(),
            connection: conn.clone(),
        },
    );
    Some((
        SessionContext {
            session_id,
            generation,
            peer_id: peer_id.clone(),
            protocol: RemoteProtocol::Pairing,
            cancel,
        },
        session_id,
    ))
}

fn register_control_session<H: RemoteHostEndpoint, C: RemoteClientEndpoint>(
    state: &Arc<Mutex<ManagerState<H, C>>>,
    listener_generation: u64,
    peer_id: &PeerId,
    conn: &Arc<dyn RemoteConnection>,
    max_peers: usize,
) -> Option<(SessionContext, SessionId)> {
    let mut guard = state.lock().ok()?;
    let listener_valid = guard
        .active_listener
        .as_ref()
        .is_some_and(|listener| listener.generation == listener_generation);
    if !guard.host_enabled || guard.host_state != HostState::Listening || !listener_valid {
        conn.close(CLOSE_HOST_DISABLED, b"host-disabled");
        return None;
    }

    let distinct_peers: HashSet<&PeerId> = guard
        .inbound_sessions
        .values()
        .filter(|entry| entry.protocol == RemoteProtocol::Control)
        .map(|entry| &entry.peer_id)
        .collect();
    if !distinct_peers.contains(peer_id) && distinct_peers.len() >= max_peers {
        conn.close(CLOSE_CAPACITY_EXCEEDED, b"too-many-peers");
        return None;
    }

    let session_id = guard.allocate_session_id();
    let cancel = CancelToken::new();
    let generation = guard.host_generation;
    guard.inbound_sessions.insert(
        session_id,
        ActiveSessionEntry {
            peer_id: peer_id.clone(),
            protocol: RemoteProtocol::Control,
            cancel: cancel.clone(),
            connection: conn.clone(),
        },
    );
    Some((
        SessionContext {
            session_id,
            generation,
            peer_id: peer_id.clone(),
            protocol: RemoteProtocol::Control,
            cancel,
        },
        session_id,
    ))
}

fn remove_inbound_session<H, C>(state: &Arc<Mutex<ManagerState<H, C>>>, session_id: SessionId) {
    if let Ok(mut guard) = state.lock() {
        guard.inbound_sessions.remove(&session_id);
    }
}

pub(super) fn retire_sessions(sessions: Vec<ActiveSessionEntry>, code: u32, reason: &[u8]) {
    for entry in sessions {
        entry.cancel.cancel();
        entry.connection.close(code, reason);
    }
}

pub(super) async fn close_listener<H: RemoteHostEndpoint>(
    listener: Option<ActiveListener<H>>,
    timeout: Duration,
) {
    let Some(mut listener) = listener else {
        return;
    };
    listener.accept_cancel.cancel();
    listener.endpoint.close(timeout).await;
    if let Some(task) = listener.accept_task.take() {
        let abort_handle = task.abort_handle();
        if tokio::time::timeout(timeout, task).await.is_err() {
            abort_handle.abort();
        }
    }
}

pub(super) fn filter_observed_peer_addrs(
    addrs: &[SocketAddr],
    mode: ConnectivityMode,
    lan_scope: crate::connectivity::LanBindScope,
) -> Vec<SocketAddr> {
    if mode == ConnectivityMode::LanOnly {
        return filter_addrs_for_scope(addrs, lan_scope);
    }
    let mut out = Vec::with_capacity(addrs.len());
    let mut seen = HashSet::with_capacity(addrs.len());
    for &addr in addrs {
        let is_unscoped_link_local = matches!(
            addr,
            SocketAddr::V6(v6) if (v6.ip().segments()[0] & 0xffc0) == 0xfe80 && v6.scope_id() == 0
        );
        if addr.port() != 0
            && !addr.ip().is_unspecified()
            && !addr.ip().is_multicast()
            && !is_unscoped_link_local
            && seen.insert(addr)
        {
            out.push(addr);
        }
    }
    out
}

pub(super) fn current_unix_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_or(0, |duration| {
            u64::try_from(duration.as_millis()).unwrap_or(u64::MAX)
        })
}
