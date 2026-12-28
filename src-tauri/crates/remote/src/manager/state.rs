use std::collections::HashMap;
use std::fmt;
use std::net::SocketAddr;
use std::str::FromStr;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;

use thiserror::Error;

use tokio::sync::{watch, Notify};
use tokio::task::JoinHandle;

use crate::connectivity::{ConnectivityMode, HostState, HostUnavailableReason, LanBindScope};
use crate::discovery::LanDiscoveryService;
use crate::ids::PeerId;
use crate::lan::filter_addrs_for_scope;
use crate::protocol::{RemoteProtocol, CONTROL_ALPN, PAIRING_ALPN};
use crate::relay::{CustomRelayUrl, RelayPolicy};
use crate::transport::{
    HostRelayStatus, RemoteClientEndpoint, RemoteConnection, RemoteHostEndpoint,
};

/// Error returned when parsing a [`SessionId`] from untrusted string input.
#[derive(Debug, Clone, PartialEq, Eq, Error)]
#[error("invalid remote session ID")]
pub struct SessionIdError;

/// Monotonically allocated opaque identifier for a single active transport session.
///
/// Never reused across connections so late cleanup callbacks from a retired
/// session cannot affect a newer session.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash)]
pub struct SessionId(u64);

impl SessionId {
    pub const fn new(value: u64) -> Self {
        Self(value)
    }

    pub const fn as_u64(self) -> u64 {
        self.0
    }

    /// Parses canonical `session-<id>` strings (positive non-zero integer, no leading zeros).
    pub fn parse(raw: &str) -> Result<Self, SessionIdError> {
        let digits = raw.strip_prefix("session-").ok_or(SessionIdError)?;
        if digits.is_empty()
            || digits.len() > 20
            || digits.starts_with('0')
            || !digits.bytes().all(|byte| byte.is_ascii_digit())
        {
            return Err(SessionIdError);
        }
        let parsed = digits.parse::<u64>().map_err(|_| SessionIdError)?;
        if parsed == 0 {
            return Err(SessionIdError);
        }
        Ok(Self(parsed))
    }
}

impl FromStr for SessionId {
    type Err = SessionIdError;

    fn from_str(value: &str) -> Result<Self, Self::Err> {
        Self::parse(value)
    }
}

impl fmt::Display for SessionId {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(formatter, "session-{}", self.0)
    }
}

/// Level-triggered cancellation signal shared across a generation or session.
#[derive(Clone, Debug)]
pub struct CancelToken {
    inner: Arc<CancelInner>,
}

#[derive(Debug)]
struct CancelInner {
    cancelled: AtomicBool,
    notify: Notify,
}

impl CancelToken {
    pub fn new() -> Self {
        Self {
            inner: Arc::new(CancelInner {
                cancelled: AtomicBool::new(false),
                notify: Notify::new(),
            }),
        }
    }

    pub fn cancel(&self) {
        self.inner.cancelled.store(true, Ordering::SeqCst);
        self.inner.notify.notify_waiters();
    }

    pub fn is_cancelled(&self) -> bool {
        self.inner.cancelled.load(Ordering::SeqCst)
    }

    pub async fn cancelled(&self) {
        loop {
            let notified = self.inner.notify.notified();
            if self.is_cancelled() {
                return;
            }
            notified.await;
        }
    }
}

impl Default for CancelToken {
    fn default() -> Self {
        Self::new()
    }
}

/// Snapshot of runtime hosting, connectivity, and active session counts.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct RemoteRuntimeSnapshot {
    pub host_state: HostState,
    pub requested_mode: ConnectivityMode,
    pub effective_mode: Option<ConnectivityMode>,
    pub lan_scope: LanBindScope,
    pub lan_discovery_active: bool,
    pub local_listen_addrs: Vec<SocketAddr>,
    pub custom_relay_url: Option<CustomRelayUrl>,
    pub relay_policy: RelayPolicy,
    pub host_generation: u64,
    pub client_generation: u64,
    pub pairing_active: bool,
    pub has_host_listener: bool,
    pub host_relay_status: Option<HostRelayStatus>,
    pub has_client_endpoint: bool,
    pub host_direct_addrs: Vec<SocketAddr>,
    pub client_direct_addrs: Vec<SocketAddr>,
    pub active_inbound_sessions: usize,
    pub active_outbound_sessions: usize,
}

#[derive(Clone)]
pub(super) enum StartOutcome {
    Ready(RemoteRuntimeSnapshot),
    Cancelled,
    Unavailable(HostUnavailableReason),
}

pub(super) struct ActiveListener<H> {
    pub(super) generation: u64,
    pub(super) mode: ConnectivityMode,
    pub(super) relay_policy: RelayPolicy,
    pub(super) endpoint: Arc<H>,
    pub(super) accept_cancel: CancelToken,
    pub(super) accept_task: Option<JoinHandle<()>>,
}

impl<H> ActiveListener<H> {
    pub(super) fn is_accepting(&self) -> bool {
        !self.accept_cancel.is_cancelled()
            && self
                .accept_task
                .as_ref()
                .is_some_and(|task| !task.is_finished())
    }
}

pub(super) struct ActiveClient<C> {
    pub(super) generation: u64,
    pub(super) mode: ConnectivityMode,
    pub(super) relay_policy: RelayPolicy,
    pub(super) endpoint: Arc<C>,
}

pub(super) struct InFlightStart {
    pub(super) generation: u64,
    pub(super) mode: ConnectivityMode,
    pub(super) relay_policy: RelayPolicy,
    pub(super) cancel: CancelToken,
    pub(super) result_rx: watch::Receiver<Option<StartOutcome>>,
    pub(super) cleanup_done_rx: watch::Receiver<bool>,
}

pub(super) struct ActiveSessionEntry {
    pub(super) peer_id: PeerId,
    pub(super) protocol: RemoteProtocol,
    pub(super) cancel: CancelToken,
    pub(super) connection: Arc<dyn RemoteConnection>,
}

pub(super) struct ManagerState<H, C> {
    pub(super) host_enabled: bool,
    pub(super) pairing_active: bool,
    pub(super) host_state: HostState,
    pub(super) requested_mode: ConnectivityMode,
    pub(super) effective_mode: Option<ConnectivityMode>,
    pub(super) lan_scope: LanBindScope,
    pub(super) custom_relay: Option<CustomRelayUrl>,
    pub(super) host_generation: u64,
    pub(super) client_generation: u64,
    pub(super) next_session_seq: u64,
    pub(super) active_listener: Option<ActiveListener<H>>,
    pub(super) active_discovery: Option<LanDiscoveryService>,
    pub(super) in_flight_start: Option<InFlightStart>,
    pub(super) active_client: Option<ActiveClient<C>>,
    pub(super) inbound_sessions: HashMap<SessionId, ActiveSessionEntry>,
    pub(super) outbound_sessions: HashMap<SessionId, ActiveSessionEntry>,
    pub(super) peer_dial_hints: HashMap<PeerId, Vec<SocketAddr>>,
    pub(super) discovery_cache: HashMap<PeerId, Vec<SocketAddr>>,
}

impl<H, C> ManagerState<H, C>
where
    H: RemoteHostEndpoint,
    C: RemoteClientEndpoint,
{
    pub(super) fn new(lan_scope: LanBindScope) -> Self {
        Self {
            host_enabled: false,
            pairing_active: false,
            host_state: HostState::Disabled,
            requested_mode: ConnectivityMode::LanOnly,
            effective_mode: None,
            lan_scope,
            custom_relay: None,
            host_generation: 0,
            client_generation: 0,
            next_session_seq: 1,
            active_listener: None,
            active_discovery: None,
            in_flight_start: None,
            active_client: None,
            inbound_sessions: HashMap::new(),
            outbound_sessions: HashMap::new(),
            peer_dial_hints: HashMap::new(),
            discovery_cache: HashMap::new(),
        }
    }

    pub(super) fn allocate_session_id(&mut self) -> SessionId {
        let id = SessionId(self.next_session_seq);
        self.next_session_seq = self.next_session_seq.saturating_add(1);
        id
    }

    pub(super) fn desired_alpns(&self) -> Vec<Vec<u8>> {
        let mut alpns = Vec::new();
        if self.host_enabled {
            alpns.push(CONTROL_ALPN.to_vec());
        }
        if self.pairing_active {
            alpns.push(PAIRING_ALPN.to_vec());
        }
        alpns
    }

    pub(super) fn idle_relay_policy(&self, generation: u64) -> Option<RelayPolicy> {
        if self.host_generation != generation
            || !self.host_enabled
            || self.host_state != HostState::Listening
        {
            return None;
        }
        if self.pairing_active || !self.inbound_sessions.is_empty() {
            return None;
        }
        let listener = self.active_listener.as_ref()?;
        if listener.mode != ConnectivityMode::Internet
            || listener.endpoint.relay_status() == HostRelayStatus::Rejected
        {
            return None;
        }
        Some(listener.relay_policy.clone())
    }

    pub(super) fn take_idle_internet_client(&mut self) -> Option<ActiveClient<C>> {
        if !self.outbound_sessions.is_empty() {
            return None;
        }
        // Every dial clones the endpoint under the same state lock and holds
        // that clone until the session has been registered or dialing fails.
        self.active_client.take_if(|client| {
            client.mode == ConnectivityMode::Internet
                && Arc::get_mut(&mut client.endpoint).is_some()
        })
    }

    pub(super) fn snapshot(&self) -> RemoteRuntimeSnapshot {
        let raw_host_addrs = self
            .active_listener
            .as_ref()
            .map(|listener| listener.endpoint.direct_addrs())
            .unwrap_or_default();
        let host_direct_addrs = if self.effective_mode == Some(ConnectivityMode::LanOnly) {
            filter_addrs_for_scope(&raw_host_addrs, self.lan_scope)
        } else {
            raw_host_addrs
        };
        let local_listen_addrs = host_direct_addrs.clone();
        let raw_client_addrs = self
            .active_client
            .as_ref()
            .map(|client| client.endpoint.direct_addrs())
            .unwrap_or_default();
        let client_direct_addrs = if self.requested_mode == ConnectivityMode::LanOnly {
            filter_addrs_for_scope(&raw_client_addrs, self.lan_scope)
        } else {
            raw_client_addrs
        };
        let relay_policy = self.snapshot_relay_policy();
        let host_relay_status = self
            .active_listener
            .as_ref()
            .filter(|listener| listener.mode == ConnectivityMode::Internet)
            .map(|listener| listener.endpoint.relay_status());

        RemoteRuntimeSnapshot {
            host_state: self.host_state,
            requested_mode: self.requested_mode,
            effective_mode: self.effective_mode,
            lan_scope: self.lan_scope,
            lan_discovery_active: self.active_discovery.is_some(),
            local_listen_addrs,
            custom_relay_url: self.custom_relay.clone(),
            relay_policy,
            host_generation: self.host_generation,
            client_generation: self.client_generation,
            pairing_active: self.pairing_active,
            host_relay_status,
            has_host_listener: self
                .active_listener
                .as_ref()
                .is_some_and(ActiveListener::is_accepting),
            has_client_endpoint: self.active_client.is_some(),
            host_direct_addrs,
            client_direct_addrs,
            active_inbound_sessions: self.inbound_sessions.len(),
            active_outbound_sessions: self.outbound_sessions.len(),
        }
    }

    fn snapshot_relay_policy(&self) -> RelayPolicy {
        if self.requested_mode == ConnectivityMode::LanOnly {
            return RelayPolicy::Disabled;
        }
        if let Some(ref listener) = self.active_listener {
            return listener.relay_policy.clone();
        }
        if let Some(ref client) = self.active_client {
            return client.relay_policy.clone();
        }
        if matches!(self.host_state, HostState::Unavailable(_)) {
            return RelayPolicy::Disabled;
        }
        match &self.custom_relay {
            Some(url) => RelayPolicy::CustomOnly(url.clone()),
            None => {
                if self.effective_mode == Some(ConnectivityMode::Internet) {
                    RelayPolicy::PublicInternet
                } else {
                    RelayPolicy::Disabled
                }
            }
        }
    }

    pub(super) fn drain_inbound_by_protocol(
        &mut self,
        protocol: RemoteProtocol,
    ) -> Vec<ActiveSessionEntry> {
        let matching_ids: Vec<SessionId> = self
            .inbound_sessions
            .iter()
            .filter_map(|(id, entry)| (entry.protocol == protocol).then_some(*id))
            .collect();
        let mut drained = Vec::with_capacity(matching_ids.len());
        for id in matching_ids {
            if let Some(entry) = self.inbound_sessions.remove(&id) {
                drained.push(entry);
            }
        }
        drained
    }

    pub(super) fn drain_inbound_for_peer(&mut self, peer_id: &PeerId) -> Vec<ActiveSessionEntry> {
        let matching_ids: Vec<SessionId> = self
            .inbound_sessions
            .iter()
            .filter_map(|(id, entry)| (&entry.peer_id == peer_id).then_some(*id))
            .collect();
        let mut drained = Vec::with_capacity(matching_ids.len());
        for id in matching_ids {
            if let Some(entry) = self.inbound_sessions.remove(&id) {
                drained.push(entry);
            }
        }
        drained
    }

    pub(super) fn drain_all_inbound(&mut self) -> Vec<ActiveSessionEntry> {
        self.inbound_sessions
            .drain()
            .map(|(_, entry)| entry)
            .collect()
    }

    pub(super) fn drain_all_outbound(&mut self) -> Vec<ActiveSessionEntry> {
        self.outbound_sessions
            .drain()
            .map(|(_, entry)| entry)
            .collect()
    }
}
