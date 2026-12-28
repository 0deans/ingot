pub mod error;
pub mod routing;
pub mod state;

pub use error::RemoteError;
pub use routing::{
    ControlChannelHandler, DefaultControlChannelHandler, DefaultPairingChannelHandler,
    PairingChannelHandler, SessionContext, CLOSE_CAPACITY_EXCEEDED, CLOSE_HOST_DISABLED,
    CLOSE_INVALID_FRAMING, CLOSE_PAIRING_INACTIVE, CLOSE_SESSION_RETIRED, CLOSE_UNKNOWN_PEER,
    CLOSE_UNSUPPORTED_ALPN,
};
pub use state::{CancelToken, RemoteRuntimeSnapshot, SessionId, SessionIdError};

use std::collections::HashSet;
use std::net::SocketAddr;
use std::sync::{Arc, Mutex};
use std::time::Duration;

use tokio::sync::{watch, Semaphore};

use self::routing::{
    close_listener, current_unix_ms, filter_observed_peer_addrs, retire_sessions, spawn_accept_loop,
};
use self::state::{
    ActiveClient, ActiveListener, ActiveSessionEntry, InFlightStart, ManagerState, StartOutcome,
};
use crate::connectivity::{
    ConnectivityMode, ConnectivityPolicy, HostState, HostUnavailableReason, LanBindScope,
};
use crate::discovery::{LanDiscoveryConfig, LanDiscoveryMode, LanDiscoveryService};
use crate::grant::GrantLevel;
use crate::identity::{IdentityKeyProvider, IdentitySecretStore};
use crate::ids::{PeerId, ServerId};
use crate::lan::filter_addrs_for_scope;
use crate::pairing::handler::CoordinatorPairingChannelHandler;
use crate::pairing::{
    export_pairing_channel_binding, PairingAttemptSnapshot, PairingClock, PairingConfig,
    PairingCoordinator, PairingError, PairingInvitation, PairingRng, PairingStartResult,
};
use crate::protocol::{RemoteProtocol, PAIRING_ALPN};
use crate::relay::{CustomRelayUrl, ReconnectBackoff, ReconnectBackoffConfig, RelayPolicy};
use crate::transport::{
    PeerDialTarget, RemoteClientEndpoint, RemoteConnection, RemoteHostEndpoint, RemoteTransport,
    TransportError,
};
use crate::trust_store::{
    PairedPeerRecord, RemoteTrustCoordinator, TrustLoadOutcome, TrustState, TrustStorageBackend,
    TrustStoreError, VerifiedLocalIdentity,
};

/// Handle to an active outbound client session owned by [`RemoteManager`].
#[derive(Clone)]
pub struct OutboundSessionHandle {
    pub session_id: SessionId,
    pub generation: u64,
    pub peer_id: PeerId,
    pub protocol: RemoteProtocol,
    pub connection: Arc<dyn RemoteConnection>,
    pub cancel: CancelToken,
}

/// A dial becomes visible to shutdown and revocation before the reachability
/// write completes. Until the caller receives a handle, cancellation owns cleanup.
struct PendingOutbound<'a, H, C> {
    state: &'a Mutex<ManagerState<H, C>>,
    session_id: SessionId,
    connection: &'a Arc<dyn RemoteConnection>,
    rollback_reason: Option<&'static [u8]>,
}

impl<H, C> PendingOutbound<'_, H, C> {
    fn commit(mut self) -> Result<CancelToken, RemoteError> {
        let state = self.state.lock().map_err(|_| RemoteError::LockPoisoned)?;
        let entry = state
            .outbound_sessions
            .get(&self.session_id)
            .filter(|entry| Arc::ptr_eq(&entry.connection, self.connection))
            .ok_or(RemoteError::OperationCancelled)?;
        self.rollback_reason = None;
        Ok(entry.cancel.clone())
    }
}

impl<H, C> Drop for PendingOutbound<'_, H, C> {
    fn drop(&mut self) {
        let Some(reason) = self.rollback_reason else {
            return;
        };
        let removed = {
            let mut state = self.state.lock().unwrap_or_else(|error| error.into_inner());
            if !state
                .outbound_sessions
                .get(&self.session_id)
                .is_some_and(|entry| Arc::ptr_eq(&entry.connection, self.connection))
            {
                return;
            }
            state.outbound_sessions.remove(&self.session_id)
        };
        if let Some(entry) = removed {
            entry.cancel.cancel();
            entry.connection.close(CLOSE_SESSION_RETIRED, reason);
        }
    }
}

/// Application-independent owner of remote endpoints, connectivity policy, ALPN routing,
/// generation retirement, and bounded cancellation.
///
/// Construction via [`RemoteManager::new`] performs zero filesystem, OS-vault, or
/// network operations; endpoints and local keys are initialized lazily on demand.
pub struct RemoteManager<S, K, B, T>
where
    T: RemoteTransport,
{
    coordinator: Arc<RemoteTrustCoordinator<S, K, B>>,
    transport: Arc<T>,
    policy: ConnectivityPolicy,
    lan_discovery_config: LanDiscoveryConfig,
    state: Arc<Mutex<ManagerState<T::Host, T::Client>>>,
    pairing: Arc<PairingCoordinator<S, K, B>>,
    control_handler: Arc<dyn ControlChannelHandler>,
    pairing_handler: Arc<dyn PairingChannelHandler>,
    stream_hub: Option<Arc<crate::control::HostStreamHub>>,
    handshake_permits: Arc<Semaphore>,
}

impl<S, K, B, T> RemoteManager<S, K, B, T>
where
    S: IdentitySecretStore + 'static,
    K: IdentityKeyProvider + 'static,
    B: TrustStorageBackend + 'static,
    T: RemoteTransport + 'static,
{
    pub fn new(
        coordinator: Arc<RemoteTrustCoordinator<S, K, B>>,
        transport: Arc<T>,
        policy: ConnectivityPolicy,
    ) -> Self {
        let permits = policy.max_pending_handshakes.max(1);
        let pairing = Arc::new(PairingCoordinator::new(coordinator.clone()));
        let pairing_handler = Arc::new(CoordinatorPairingChannelHandler(pairing.clone()));
        let lan_discovery_config = LanDiscoveryConfig::for_lan_scope(policy.lan_scope);
        Self {
            coordinator,
            transport,
            state: Arc::new(Mutex::new(ManagerState::new(policy.lan_scope))),
            policy,
            lan_discovery_config,
            pairing,
            control_handler: Arc::new(DefaultControlChannelHandler),
            pairing_handler,
            stream_hub: None,
            handshake_permits: Arc::new(Semaphore::new(permits)),
        }
    }

    pub fn with_lan_discovery_config(mut self, config: LanDiscoveryConfig) -> Self {
        self.lan_discovery_config = config;
        self
    }

    /// Applies persisted connectivity mode and optional custom relay preference without
    /// enabling hosting, binding sockets, accessing the vault, or creating trust files.
    pub fn with_initial_connectivity(
        self,
        mode: ConnectivityMode,
        custom_relay: Option<CustomRelayUrl>,
    ) -> Self {
        if let Ok(mut guard) = self.state.lock() {
            // Validate the saved choice before filtering unsupported settings.
            // Removing a custom URL first would silently select the default relay.
            let allowed_mode = if self
                .policy
                .validate_client_connectivity(mode, custom_relay.as_ref())
                .is_ok()
            {
                mode
            } else {
                ConnectivityMode::LanOnly
            };
            guard.custom_relay = custom_relay.filter(|_| self.policy.custom_relay_enabled);
            guard.requested_mode = allowed_mode;
        }
        self
    }

    pub fn lan_discovery_addr(&self) -> Result<Option<SocketAddr>, RemoteError> {
        let guard = self.state.lock().map_err(|_| RemoteError::LockPoisoned)?;
        Ok(guard
            .active_discovery
            .as_ref()
            .map(LanDiscoveryService::local_addr))
    }

    pub fn with_pairing_dependencies(
        mut self,
        clock: Arc<dyn PairingClock>,
        rng: Arc<dyn PairingRng>,
        config: PairingConfig,
    ) -> Self {
        let pairing = Arc::new(PairingCoordinator::with_dependencies(
            self.coordinator.clone(),
            clock,
            rng,
            config,
        ));
        self.pairing_handler = Arc::new(CoordinatorPairingChannelHandler(pairing.clone()));
        self.pairing = pairing;
        self
    }

    pub fn with_control_handler(mut self, handler: Arc<dyn ControlChannelHandler>) -> Self {
        self.control_handler = handler;
        self
    }

    /// Wires a [`crate::control::HostControlChannelHandler`] backed by `catalog`,
    /// this manager's [`RemoteTrustCoordinator`], and live `host_enabled` state.
    pub fn with_host_catalog(self, catalog: Arc<dyn crate::control::HostCatalogSource>) -> Self {
        self.with_host_catalog_and_hub(catalog, Arc::new(crate::control::HostStreamHub::new()))
    }

    pub fn host_enabled_probe(&self) -> Arc<dyn Fn() -> bool + Send + Sync> {
        let state = self.state.clone();
        Arc::new(move || {
            state
                .lock()
                .is_ok_and(|guard| guard.host_enabled && guard.host_state == HostState::Listening)
        })
    }

    pub fn policy_source(&self) -> Arc<crate::control::CoordinatorPolicySource<S, K, B>> {
        Arc::new(crate::control::CoordinatorPolicySource(
            self.coordinator.clone(),
        ))
    }

    /// Wires a [`crate::control::HostControlChannelHandler`] backed by `catalog`,
    /// a shared [`crate::control::HostStreamHub`], this manager's [`RemoteTrustCoordinator`],
    /// and live `host_enabled` state.
    pub fn with_host_catalog_and_hub(
        mut self,
        catalog: Arc<dyn crate::control::HostCatalogSource>,
        stream_hub: Arc<crate::control::HostStreamHub>,
    ) -> Self {
        let handler = crate::control::HostControlChannelHandler::with_stream_hub(
            self.policy_source(),
            self.host_enabled_probe(),
            catalog,
            stream_hub.clone(),
        );
        self.stream_hub = Some(stream_hub);
        self.control_handler = Arc::new(handler);
        self
    }

    /// Wires a [`crate::control::HostControlChannelHandler`] with catalog, stream hub,
    /// and host-owned mutation/audit execution.
    pub fn with_host_catalog_hub_and_operations(
        mut self,
        catalog: Arc<dyn crate::control::HostCatalogSource>,
        stream_hub: Arc<crate::control::HostStreamHub>,
        operations: Arc<dyn crate::control::HostOperationService>,
    ) -> Self {
        let handler = crate::control::HostControlChannelHandler::with_operations(
            self.policy_source(),
            self.host_enabled_probe(),
            catalog,
            stream_hub.clone(),
            operations,
        );
        self.stream_hub = Some(stream_hub);
        self.control_handler = Arc::new(handler);
        self
    }

    pub fn stream_hub(&self) -> Option<&Arc<crate::control::HostStreamHub>> {
        self.stream_hub.as_ref()
    }

    pub fn with_pairing_handler(mut self, handler: Arc<dyn PairingChannelHandler>) -> Self {
        self.pairing_handler = handler;
        self
    }

    pub fn pairing(&self) -> &Arc<PairingCoordinator<S, K, B>> {
        &self.pairing
    }

    pub fn subscribe_pairing(&self) -> watch::Receiver<Option<PairingAttemptSnapshot>> {
        self.pairing.subscribe()
    }

    pub fn pairing_attempt(
        &self,
        attempt_id: &str,
    ) -> Result<PairingAttemptSnapshot, PairingError> {
        self.pairing.attempt_snapshot(attempt_id)
    }

    /// Opens a 2-minute single-use pairing invitation and enables `ingot/pair/1` admission.
    pub async fn begin_pairing(&self) -> Result<PairingStartResult, PairingError> {
        let identity = ensure_identity_blocking(&self.coordinator)
            .await
            .map_err(map_remote_error_to_pairing)?;
        let snap = self
            .set_pairing_admission(true)
            .await
            .map_err(map_remote_error_to_pairing)?;

        let in_flight_rx = {
            let guard = self
                .state
                .lock()
                .map_err(|_| map_remote_error_to_pairing(RemoteError::LockPoisoned))?;
            guard
                .in_flight_start
                .as_ref()
                .map(|start| start.result_rx.clone())
        };
        let snap = if let Some(mut rx) = in_flight_rx {
            wait_start_result(&mut rx)
                .await
                .map_err(map_remote_error_to_pairing)?
        } else {
            snap
        };

        let internet_listener = {
            let guard = self
                .state
                .lock()
                .map_err(|_| map_remote_error_to_pairing(RemoteError::LockPoisoned))?;
            if guard.requested_mode == ConnectivityMode::Internet {
                guard
                    .active_listener
                    .as_ref()
                    .map(|listener| listener.endpoint.clone())
            } else {
                None
            }
        };
        let direct_addrs = if let Some(endpoint) = internet_listener {
            endpoint.wait_online(Duration::from_secs(3)).await;
            endpoint.direct_addrs()
        } else {
            snap.host_direct_addrs
        };

        self.pairing
            .open_invitation(identity.local_peer_id, direct_addrs)
    }

    /// Parses and validates `raw_invitation`, connects over `ingot/pair/1`, authenticates
    /// `PairHello` / `PairChallenge`, and transitions into SAS comparison.
    pub async fn join_pairing(
        &self,
        raw_invitation: &str,
    ) -> Result<PairingAttemptSnapshot, PairingError> {
        let identity = ensure_identity_blocking(&self.coordinator)
            .await
            .map_err(map_remote_error_to_pairing)?;
        let invitation = PairingInvitation::parse(raw_invitation, Some(&identity.local_peer_id))?;
        let dial_addrs = if invitation.direct_addrs.is_empty() {
            self.discover_and_resolve_peer_addrs(&invitation.inviter_peer_id)
                .await
                .map_err(map_remote_error_to_pairing)?
        } else {
            invitation.direct_addrs.clone()
        };
        let target = PeerDialTarget::new(invitation.inviter_peer_id.clone(), dial_addrs);
        let handle = self
            .connect_peer(target, RemoteProtocol::Pairing)
            .await
            .map_err(map_remote_error_to_pairing)?;

        let state = self.state.clone();
        let session_id = handle.session_id;
        let conn = handle.connection.clone();
        let on_done: Box<dyn FnOnce() + Send> = Box::new(move || {
            if let Ok(mut guard) = state.lock() {
                guard.outbound_sessions.remove(&session_id);
            }
            conn.close(CLOSE_SESSION_RETIRED, b"pairing-done");
        });

        match self
            .pairing
            .run_joiner_handshake(
                &invitation,
                identity.local_peer_id,
                handle.connection,
                handle.cancel,
                Some(on_done),
            )
            .await
        {
            Ok(snapshot) => Ok(snapshot),
            Err(err) => {
                let _ = self.disconnect_outbound_session(session_id);
                Err(err)
            }
        }
    }

    /// Confirms the SAS comparison locally, persisting `PendingPairingRecord` (zero grants)
    /// before sending `PairConfirm`.
    pub async fn confirm_pairing(
        &self,
        attempt_id: &str,
    ) -> Result<PairingAttemptSnapshot, PairingError> {
        self.pairing.confirm_pairing(attempt_id).await
    }

    /// Cancels an active pairing attempt and clears any pending pairing state.
    pub async fn cancel_pairing(
        &self,
        attempt_id: &str,
    ) -> Result<PairingAttemptSnapshot, PairingError> {
        let snap = self
            .pairing
            .cancel_or_reject_pairing(attempt_id, false)
            .await?;
        if !self.pairing.has_active_attempts()? {
            let _ = self.set_pairing_admission(false).await;
        }
        Ok(snap)
    }

    /// Rejects an active pairing attempt due to SAS mismatch and clears pending pairing state.
    pub async fn reject_pairing_mismatch(
        &self,
        attempt_id: &str,
    ) -> Result<PairingAttemptSnapshot, PairingError> {
        let snap = self
            .pairing
            .cancel_or_reject_pairing(attempt_id, true)
            .await?;
        if !self.pairing.has_active_attempts()? {
            let _ = self.set_pairing_admission(false).await;
        }
        Ok(snap)
    }

    /// Idempotently completes a `PendingAck` pairing after a dropped final `PairAck` within
    /// the 2-minute deadline, or discards expired pending state.
    pub async fn complete_pending_pairing(
        &self,
        attempt_id: &str,
    ) -> Result<PairingAttemptSnapshot, PairingError> {
        let (peer_id, mut addrs) = match self.pairing.pending_ack_target(attempt_id) {
            Ok(target) => target,
            Err(PairingError::Expired) => {
                self.pairing.clear_pending_pairing_blocking().await?;
                return Err(PairingError::Expired);
            }
            Err(err) => return Err(err),
        };
        if addrs.is_empty() {
            addrs = self
                .discover_and_resolve_peer_addrs(&peer_id)
                .await
                .map_err(map_remote_error_to_pairing)?;
        }

        let handle = self
            .connect_peer(PeerDialTarget::new(peer_id, addrs), RemoteProtocol::Pairing)
            .await
            .map_err(map_remote_error_to_pairing)?;

        let result = async {
            let tls_binding = export_pairing_channel_binding(handle.connection.as_ref())?;
            let (expected_peer, _, resume_msg) =
                self.pairing.prepare_resume_ack(attempt_id, &tls_binding)?;
            self.pairing
                .run_joiner_resume_ack(
                    attempt_id,
                    &expected_peer,
                    handle.connection.clone(),
                    resume_msg,
                )
                .await
        }
        .await;

        let _ = self.disconnect_outbound_session(handle.session_id);
        result
    }

    /// Discards any expired `PendingPairingRecord` from `TrustStore`.
    pub async fn discard_expired_pending_pairing(&self) -> Result<bool, PairingError> {
        self.pairing.discard_expired_pending_pairing().await
    }

    /// Clears any persisted `PendingPairingRecord` in `TrustStore` that is expired or lacks a
    /// live in-memory pairing attempt (preventing stale post-restart lockups).
    pub async fn cleanup_stale_pending_pairing_on_startup(&self) -> Result<bool, PairingError> {
        self.pairing
            .cleanup_stale_pending_pairing_on_startup()
            .await
    }

    pub fn coordinator(&self) -> &Arc<RemoteTrustCoordinator<S, K, B>> {
        &self.coordinator
    }

    pub fn policy(&self) -> &ConnectivityPolicy {
        &self.policy
    }

    pub fn snapshot(&self) -> Result<RemoteRuntimeSnapshot, RemoteError> {
        let guard = self.state.lock().map_err(|_| RemoteError::LockPoisoned)?;
        Ok(guard.snapshot())
    }

    /// Enables inbound hosting under the currently configured [`ConnectivityMode`].
    ///
    /// Idempotent when already `Listening` or `Starting` for the same compatible mode.
    pub async fn enable_host(&self) -> Result<RemoteRuntimeSnapshot, RemoteError> {
        let mode = {
            let guard = self.state.lock().map_err(|_| RemoteError::LockPoisoned)?;
            guard.requested_mode
        };
        self.enable_host_with_mode(mode).await
    }

    /// Enables inbound hosting under `mode` (updating `requested_mode` if valid).
    pub async fn enable_host_with_mode(
        &self,
        mode: ConnectivityMode,
    ) -> Result<RemoteRuntimeSnapshot, RemoteError> {
        let custom_relay = {
            let guard = self.state.lock().map_err(|_| RemoteError::LockPoisoned)?;
            guard.custom_relay.clone()
        };
        let relay_policy = match self
            .policy
            .validate_host_connectivity(mode, custom_relay.as_ref())
        {
            Ok(relay_policy) => relay_policy,
            Err(reason) => {
                let mut guard = self.state.lock().map_err(|_| RemoteError::LockPoisoned)?;
                if !guard.host_enabled {
                    guard.requested_mode = mode;
                    guard.host_state = HostState::Unavailable(reason);
                }
                return Err(RemoteError::HostUnavailable(reason));
            }
        };

        self.start_host(HostStart::Enable { mode, relay_policy })
            .await
    }

    /// Refreshes a potentially stale relay registration without retiring live clients.
    pub async fn refresh_idle_internet_host(
        &self,
        generation: u64,
    ) -> Result<RemoteRuntimeSnapshot, RemoteError> {
        self.start_host(HostStart::RefreshIdleRelay { generation })
            .await
    }

    async fn start_host(&self, request: HostStart) -> Result<RemoteRuntimeSnapshot, RemoteError> {
        let start_handle = self.prepare_host_enable(request)?;
        match start_handle {
            HostEnablePlan::AlreadyReady(snapshot) => Ok(snapshot),
            HostEnablePlan::WaitInFlight(mut rx) | HostEnablePlan::Spawned(mut rx) => {
                wait_start_result(&mut rx).await
            }
        }
    }

    /// Disables inbound control hosting, retires inbound control sessions, and cancels any
    /// pending bind while leaving independent outbound client sessions intact.
    pub async fn disable_host(&self) -> Result<RemoteRuntimeSnapshot, RemoteError> {
        let inbound_halted = self.coordinator.trust_store().is_inbound_halted();
        let cleanup: HostCleanup<T::Host, T::Client> = {
            let mut guard = self.state.lock().map_err(|_| RemoteError::LockPoisoned)?;
            guard.host_enabled = false;
            guard.host_state = if inbound_halted {
                HostState::Unavailable(HostUnavailableReason::InboundAccessHalted)
            } else {
                HostState::Disabled
            };
            guard.host_generation = guard.host_generation.saturating_add(1);

            let in_flight = guard.in_flight_start.take();
            if let Some(ref start) = in_flight {
                start.cancel.cancel();
            }

            let control_sessions = guard.drain_inbound_by_protocol(RemoteProtocol::Control);
            let discovery_to_stop = guard.active_discovery.take();

            let listener_to_close = if guard.pairing_active {
                if let Some(ref listener) = guard.active_listener {
                    listener.endpoint.set_alpns(vec![PAIRING_ALPN.to_vec()]);
                }
                None
            } else {
                guard.effective_mode = None;
                guard.active_listener.take()
            };

            HostCleanup {
                in_flight,
                sessions: control_sessions,
                listener: listener_to_close,
                discovery: discovery_to_stop,
                idle_client: None,
            }
        };

        if let Some(ref hub) = self.stream_hub {
            hub.shutdown();
        }
        cleanup.finish(self.policy.shutdown_timeout).await;
        self.snapshot()
    }

    /// Changes the connectivity mode. Moving to a stricter mode or changing the active relay
    /// policy retires incompatible inbound and outbound sessions, advances generations, and
    /// closes active endpoints before rebinding any active listener.
    pub async fn set_connectivity_mode(
        &self,
        new_mode: ConnectivityMode,
    ) -> Result<RemoteRuntimeSnapshot, RemoteError> {
        let (is_host_active, custom_relay) = {
            let guard = self.state.lock().map_err(|_| RemoteError::LockPoisoned)?;
            (guard.host_enabled, guard.custom_relay.clone())
        };

        let validation = if is_host_active {
            self.policy
                .validate_host_connectivity(new_mode, custom_relay.as_ref())
        } else {
            self.policy
                .validate_client_connectivity(new_mode, custom_relay.as_ref())
        };
        let target_relay_policy = validation.map_err(RemoteError::HostUnavailable)?;

        let transition = {
            let mut guard = self.state.lock().map_err(|_| RemoteError::LockPoisoned)?;
            let listener_matches = guard
                .active_listener
                .as_ref()
                .is_none_or(|listener| listener.relay_policy == target_relay_policy);
            let client_matches = guard
                .active_client
                .as_ref()
                .is_none_or(|client| client.relay_policy == target_relay_policy);
            if guard.requested_mode == new_mode
                && guard
                    .effective_mode
                    .is_none_or(|effective| effective == new_mode)
                && listener_matches
                && client_matches
            {
                return Ok(guard.snapshot());
            }

            Self::begin_policy_transition(&mut guard, Some(new_mode), None)
        };

        self.finish_policy_transition(transition, b"mode-changed")
            .await
    }

    /// Configures a validated custom HTTPS relay URL.
    ///
    /// When `requested_mode == ConnectivityMode::Internet`, this retires active incompatible
    /// inbound and outbound sessions, advances generations, and rebinds active endpoints with
    /// [`RelayPolicy::CustomOnly`]. In [`ConnectivityMode::LanOnly`], the URL is saved without
    /// altering offline LAN isolation or active LAN sessions.
    pub async fn set_custom_relay(
        &self,
        relay_url: CustomRelayUrl,
    ) -> Result<RemoteRuntimeSnapshot, RemoteError> {
        let (is_host_active, requested_mode, current_relay) = {
            let guard = self.state.lock().map_err(|_| RemoteError::LockPoisoned)?;
            (
                guard.host_enabled,
                guard.requested_mode,
                guard.custom_relay.clone(),
            )
        };

        if current_relay.as_ref() == Some(&relay_url) {
            return self.snapshot();
        }

        if requested_mode == ConnectivityMode::Internet {
            let validation = if is_host_active {
                self.policy
                    .validate_host_connectivity(ConnectivityMode::Internet, Some(&relay_url))
            } else {
                self.policy
                    .validate_client_connectivity(ConnectivityMode::Internet, Some(&relay_url))
            };
            validation.map_err(RemoteError::HostUnavailable)?;
        }

        let transition = {
            let mut guard = self.state.lock().map_err(|_| RemoteError::LockPoisoned)?;
            if guard.custom_relay.as_ref() == Some(&relay_url) {
                return Ok(guard.snapshot());
            }
            if guard.requested_mode == ConnectivityMode::LanOnly {
                guard.custom_relay = Some(relay_url);
                return Ok(guard.snapshot());
            }

            Self::begin_policy_transition(&mut guard, None, Some(Some(relay_url)))
        };

        self.finish_policy_transition(transition, b"custom-relay-changed")
            .await
    }

    /// Removing a private relay does not grant consent to contact public infrastructure.
    pub async fn clear_custom_relay(&self) -> Result<RemoteRuntimeSnapshot, RemoteError> {
        let transition = {
            let mut guard = self.state.lock().map_err(|_| RemoteError::LockPoisoned)?;
            if guard.custom_relay.is_none() {
                return Ok(guard.snapshot());
            }
            if guard.requested_mode == ConnectivityMode::LanOnly {
                guard.custom_relay = None;
                return Ok(guard.snapshot());
            }

            Self::begin_policy_transition(&mut guard, Some(ConnectivityMode::LanOnly), Some(None))
        };

        self.finish_policy_transition(transition, b"custom-relay-cleared")
            .await
    }

    fn begin_policy_transition(
        guard: &mut ManagerState<T::Host, T::Client>,
        new_mode: Option<ConnectivityMode>,
        new_custom_relay: Option<Option<CustomRelayUrl>>,
    ) -> PolicyTransition<T::Host, T::Client> {
        let was_host_enabled = guard.host_enabled;
        let was_pairing_active = guard.pairing_active;

        if let Some(mode) = new_mode {
            guard.requested_mode = mode;
        }
        if let Some(custom_relay) = new_custom_relay {
            guard.custom_relay = custom_relay;
        }
        let target_mode = guard.requested_mode;

        guard.effective_mode = None;
        guard.host_generation = guard.host_generation.saturating_add(1);
        guard.client_generation = guard.client_generation.saturating_add(1);

        let in_flight = guard.in_flight_start.take();
        if let Some(ref start) = in_flight {
            start.cancel.cancel();
        }

        let inbound_sessions = guard.drain_all_inbound();
        let outbound_sessions = guard.drain_all_outbound();
        let listener_to_close = guard.active_listener.take();
        let discovery_to_stop = guard.active_discovery.take();
        let client_to_close = guard.active_client.take();
        guard.discovery_cache.clear();

        if !was_host_enabled {
            guard.host_state = HostState::Disabled;
        }

        PolicyTransition {
            target_mode,
            was_host_enabled,
            was_pairing_active,
            in_flight,
            inbound_sessions,
            outbound_sessions,
            listener_to_close,
            discovery_to_stop,
            client_to_close,
        }
    }

    async fn finish_policy_transition(
        &self,
        transition: PolicyTransition<T::Host, T::Client>,
        close_reason: &[u8],
    ) -> Result<RemoteRuntimeSnapshot, RemoteError> {
        if let Some(start) = transition.in_flight {
            wait_cleanup_done(start.cleanup_done_rx, self.policy.shutdown_timeout).await;
        }
        if let Some(discovery) = transition.discovery_to_stop {
            discovery.shutdown(self.policy.shutdown_timeout).await;
        }
        retire_sessions(
            transition.inbound_sessions,
            CLOSE_SESSION_RETIRED,
            close_reason,
        );
        retire_sessions(
            transition.outbound_sessions,
            CLOSE_SESSION_RETIRED,
            close_reason,
        );
        close_listener(transition.listener_to_close, self.policy.shutdown_timeout).await;
        if let Some(client) = transition.client_to_close {
            client.endpoint.close(self.policy.shutdown_timeout).await;
        }

        if transition.was_host_enabled {
            return self.enable_host_with_mode(transition.target_mode).await;
        }
        if transition.was_pairing_active {
            self.ensure_pairing_listener_started().await?;
        }
        self.snapshot()
    }

    /// Toggles `ingot/pair/1` pairing admission on the inbound listener without enabling
    /// `ingot/remote/1` control hosting when hosting is disabled.
    pub async fn set_pairing_admission(
        &self,
        active: bool,
    ) -> Result<RemoteRuntimeSnapshot, RemoteError> {
        if !active
            && self
                .pairing
                .has_inviter_pending_ack_or_resume()
                .map_err(|_| RemoteError::LockPoisoned)?
        {
            return self.snapshot();
        }

        let action = {
            let mut guard = self.state.lock().map_err(|_| RemoteError::LockPoisoned)?;
            guard.pairing_active = active;
            let desired_alpns = guard.desired_alpns();

            if active {
                if let Some(ref listener) = guard.active_listener {
                    listener.endpoint.set_alpns(desired_alpns);
                    return Ok(guard.snapshot());
                }
                if guard.host_state == HostState::Starting {
                    return Ok(guard.snapshot());
                }
                PairingAction::StartPairingOnlyListener
            } else {
                let pairing_sessions = guard.drain_inbound_by_protocol(RemoteProtocol::Pairing);
                let listener_to_close = if guard.host_enabled {
                    if let Some(ref listener) = guard.active_listener {
                        listener.endpoint.set_alpns(desired_alpns);
                    }
                    None
                } else {
                    guard.effective_mode = None;
                    guard.active_listener.take()
                };
                PairingAction::StopPairing {
                    pairing_sessions,
                    listener_to_close,
                }
            }
        };

        match action {
            PairingAction::StartPairingOnlyListener => {
                self.ensure_pairing_listener_started().await?;
            }
            PairingAction::StopPairing {
                pairing_sessions,
                listener_to_close,
            } => {
                retire_sessions(pairing_sessions, CLOSE_PAIRING_INACTIVE, b"pairing-closed");
                close_listener(listener_to_close, self.policy.shutdown_timeout).await;
            }
        }

        self.snapshot()
    }

    /// Reserves a fresh monotonic [`SessionId`] for an outbound session attempt.
    pub fn allocate_outbound_session_id(&self) -> Result<SessionId, RemoteError> {
        let mut guard = self.state.lock().map_err(|_| RemoteError::LockPoisoned)?;
        Ok(guard.allocate_session_id())
    }

    /// Updates the in-memory direct dial address hints associated with `peer_id`.
    pub fn set_peer_dial_hints(
        &self,
        peer_id: PeerId,
        addrs: Vec<SocketAddr>,
    ) -> Result<(), RemoteError> {
        let mut guard = self.state.lock().map_err(|_| RemoteError::LockPoisoned)?;
        if addrs.is_empty() {
            guard.peer_dial_hints.remove(&peer_id);
        } else {
            guard.peer_dial_hints.insert(peer_id, addrs);
        }
        Ok(())
    }

    /// Returns any cached direct dial address hints for `peer_id`.
    pub fn peer_dial_hints(&self, peer_id: &PeerId) -> Result<Vec<SocketAddr>, RemoteError> {
        let guard = self.state.lock().map_err(|_| RemoteError::LockPoisoned)?;
        Ok(guard
            .peer_dial_hints
            .get(peer_id)
            .cloned()
            .unwrap_or_default())
    }

    /// Persists user-configured recovery addresses for a confirmed paired peer and refreshes
    /// in-memory dial hints.
    pub async fn set_peer_manual_addrs(
        &self,
        peer_id: &PeerId,
        addrs: Vec<SocketAddr>,
    ) -> Result<PairedPeerRecord, RemoteError> {
        let coord = self.coordinator.clone();
        let peer_clone = peer_id.clone();
        let record = tokio::task::spawn_blocking(move || {
            coord
                .trust_store()
                .set_peer_manual_addrs(&peer_clone, addrs)
        })
        .await??;

        let refreshed = merge_addr_sources(
            &[&record.manual_addrs, &record.last_known_addrs],
            ConnectivityMode::Internet,
            self.policy.lan_scope,
        );
        let mut guard = self.state.lock().map_err(|_| RemoteError::LockPoisoned)?;
        if refreshed.is_empty() {
            guard.peer_dial_hints.remove(peer_id);
        } else {
            guard.peer_dial_hints.insert(peer_id.clone(), refreshed);
        }
        Ok(record)
    }

    /// Updates a confirmed paired peer's display name in the trust store.
    pub async fn set_peer_display_name(
        &self,
        peer_id: &PeerId,
        display_name: Option<String>,
    ) -> Result<PairedPeerRecord, RemoteError> {
        let coord = self.coordinator.clone();
        let peer_clone = peer_id.clone();
        let record = tokio::task::spawn_blocking(move || {
            coord
                .trust_store()
                .set_peer_display_name(&peer_clone, display_name)
        })
        .await??;
        Ok(record)
    }

    /// Resolves merged dial addresses for `peer_id` without performing a live UDP probe,
    /// in priority order: cached discovery results (when `LanOnly`), persisted `manual_addrs`,
    /// in-memory `peer_dial_hints`, and persisted `last_known_addrs`.
    pub async fn resolve_peer_dial_hints(
        &self,
        peer_id: &PeerId,
    ) -> Result<Vec<SocketAddr>, RemoteError> {
        let (mode, in_memory_hints, cached_discovery) = {
            let guard = self.state.lock().map_err(|_| RemoteError::LockPoisoned)?;
            let hints = guard
                .peer_dial_hints
                .get(peer_id)
                .cloned()
                .unwrap_or_default();
            let cached = if guard.requested_mode == ConnectivityMode::LanOnly {
                guard
                    .discovery_cache
                    .get(peer_id)
                    .cloned()
                    .unwrap_or_default()
            } else {
                Vec::new()
            };
            (guard.requested_mode, hints, cached)
        };

        let (manual_addrs, last_known_addrs) =
            load_persisted_peer_addrs(&self.coordinator, peer_id).await?;

        Ok(merge_addr_sources(
            &[
                &cached_discovery,
                &manual_addrs,
                &in_memory_hints,
                &last_known_addrs,
            ],
            mode,
            self.policy.lan_scope,
        ))
    }

    /// Probes the local LAN (when in `LanOnly` mode) and merges deduplicated peer dial addresses
    /// in priority order: live LAN discovery results, persisted `manual_addrs`, in-memory
    /// `peer_dial_hints`, and persisted `last_known_addrs`.
    pub async fn discover_and_resolve_peer_addrs(
        &self,
        peer_id: &PeerId,
    ) -> Result<Vec<SocketAddr>, RemoteError> {
        let (mode, in_memory_hints) = {
            let guard = self.state.lock().map_err(|_| RemoteError::LockPoisoned)?;
            let hints = guard
                .peer_dial_hints
                .get(peer_id)
                .cloned()
                .unwrap_or_default();
            (guard.requested_mode, hints)
        };

        let live_addrs = if mode == ConnectivityMode::LanOnly
            && self.lan_discovery_config.mode != LanDiscoveryMode::Disabled
        {
            let probed = LanDiscoveryService::probe_peer(
                peer_id,
                mode,
                self.policy.lan_scope,
                &self.lan_discovery_config,
            )
            .await
            .unwrap_or_default();
            if !probed.is_empty() {
                if let Ok(mut guard) = self.state.lock() {
                    guard
                        .discovery_cache
                        .insert(peer_id.clone(), probed.clone());
                }
            }
            probed
        } else {
            Vec::new()
        };

        let (manual_addrs, last_known_addrs) =
            load_persisted_peer_addrs(&self.coordinator, peer_id).await?;

        Ok(merge_addr_sources(
            &[
                &live_addrs,
                &manual_addrs,
                &in_memory_hints,
                &last_known_addrs,
            ],
            mode,
            self.policy.lan_scope,
        ))
    }

    /// Returns a handle to an active outbound session if it is still registered and open.
    pub fn outbound_session(
        &self,
        session_id: SessionId,
    ) -> Result<OutboundSessionHandle, RemoteError> {
        let guard = self.state.lock().map_err(|_| RemoteError::LockPoisoned)?;
        let entry = guard
            .outbound_sessions
            .get(&session_id)
            .ok_or(RemoteError::SessionNotFound(session_id))?;
        if entry.cancel.is_cancelled() || entry.connection.is_closed() {
            return Err(RemoteError::SessionNotFound(session_id));
        }
        Ok(OutboundSessionHandle {
            session_id,
            generation: guard.client_generation,
            peer_id: entry.peer_id.clone(),
            protocol: entry.protocol,
            connection: entry.connection.clone(),
            cancel: entry.cancel.clone(),
        })
    }

    /// Dials `target` over the dedicated outbound client endpoint without enabling
    /// inbound control hosting.
    pub async fn connect_peer(
        &self,
        target: PeerDialTarget,
        protocol: RemoteProtocol,
    ) -> Result<OutboundSessionHandle, RemoteError> {
        let session_id = self.allocate_outbound_session_id()?;
        self.connect_peer_with_session_id(session_id, target, protocol)
            .await
    }

    /// Dials `target` using a caller-reserved [`SessionId`] so callers can correlate
    /// `Connecting` / `Connected` / `Disconnected` events to the same opaque session.
    pub async fn connect_peer_with_session_id(
        &self,
        session_id: SessionId,
        target: PeerDialTarget,
        protocol: RemoteProtocol,
    ) -> Result<OutboundSessionHandle, RemoteError> {
        let (mode, custom_relay) = {
            let guard = self.state.lock().map_err(|_| RemoteError::LockPoisoned)?;
            (guard.requested_mode, guard.custom_relay.clone())
        };
        let relay_policy = self
            .policy
            .validate_client_connectivity(mode, custom_relay.as_ref())
            .map_err(RemoteError::HostUnavailable)?;

        let (client_ep, client_gen) = self.ensure_client_endpoint(mode, relay_policy).await?;
        let connection = client_ep
            .connect(
                target.clone(),
                protocol.alpn().to_vec(),
                self.policy.connect_timeout,
            )
            .await?;

        let observed_addrs = if protocol == RemoteProtocol::Control {
            let raw_addrs = {
                let conn_addrs = connection.remote_addrs();
                if conn_addrs.is_empty() {
                    target.direct_addrs.clone()
                } else {
                    conn_addrs
                }
            };
            filter_observed_peer_addrs(&raw_addrs, mode, self.policy.lan_scope)
        } else {
            Vec::new()
        };

        {
            let mut guard = self.state.lock().map_err(|_| RemoteError::LockPoisoned)?;
            if guard.client_generation != client_gen {
                drop(guard);
                connection.close(CLOSE_SESSION_RETIRED, b"client-generation-retired");
                return Err(RemoteError::OperationCancelled);
            }

            if !observed_addrs.is_empty() {
                guard
                    .peer_dial_hints
                    .insert(target.peer_id.clone(), observed_addrs.clone());
            } else if !target.direct_addrs.is_empty() {
                guard
                    .peer_dial_hints
                    .insert(target.peer_id.clone(), target.direct_addrs);
            }
            let cancel = CancelToken::new();
            let entry = ActiveSessionEntry {
                peer_id: target.peer_id.clone(),
                protocol,
                cancel: cancel.clone(),
                connection: connection.clone(),
            };
            guard.outbound_sessions.insert(session_id, entry);

            if protocol != RemoteProtocol::Control {
                return Ok(OutboundSessionHandle {
                    session_id,
                    generation: client_gen,
                    peer_id: target.peer_id,
                    protocol,
                    connection,
                    cancel,
                });
            }
        }

        let mut pending = PendingOutbound {
            state: &self.state,
            session_id,
            connection: &connection,
            rollback_reason: Some(b"session-retired"),
        };
        if !self.coordinator.trust_store().is_inbound_halted() {
            let coord = self.coordinator.clone();
            let peer_for_update = target.peer_id.clone();
            let now_unix_ms = current_unix_ms();
            let update_res = tokio::task::spawn_blocking(move || {
                coord.trust_store().update_peer_reachability(
                    &peer_for_update,
                    observed_addrs,
                    now_unix_ms,
                )
            })
            .await?;

            match update_res {
                Ok(()) | Err(TrustStoreError::InboundAccessHalted) => {}
                Err(err) => {
                    pending.rollback_reason = Some(b"reachability-persist-failed");
                    return Err(RemoteError::Trust(err));
                }
            }
        }

        let cancel = pending.commit()?;
        Ok(OutboundSessionHandle {
            session_id,
            generation: client_gen,
            peer_id: target.peer_id,
            protocol,
            connection,
            cancel,
        })
    }

    /// Dials `target` with bounded exponential backoff and jitter, stopping immediately
    /// on cancellation, generation/policy changes, or non-retriable policy/identity errors.
    pub async fn connect_peer_bounded<F>(
        &self,
        target: PeerDialTarget,
        protocol: RemoteProtocol,
        backoff_config: ReconnectBackoffConfig,
        cancel: &CancelToken,
        mut jitter_sample: F,
    ) -> Result<OutboundSessionHandle, RemoteError>
    where
        F: FnMut() -> u16,
    {
        let initial_client_gen = {
            let guard = self.state.lock().map_err(|_| RemoteError::LockPoisoned)?;
            guard.client_generation
        };
        let mut backoff = ReconnectBackoff::new(backoff_config);

        loop {
            if cancel.is_cancelled() {
                return Err(RemoteError::OperationCancelled);
            }
            {
                let guard = self.state.lock().map_err(|_| RemoteError::LockPoisoned)?;
                if guard.client_generation != initial_client_gen {
                    return Err(RemoteError::OperationCancelled);
                }
            }

            let attempt = tokio::select! {
                biased;
                _ = cancel.cancelled() => return Err(RemoteError::OperationCancelled),
                res = self.connect_peer(target.clone(), protocol) => res,
            };

            match attempt {
                Ok(handle) => return Ok(handle),
                Err(err) => {
                    if !is_retriable_connect_error(&err) {
                        return Err(err);
                    }
                    let Some(delay) = backoff.next_delay(jitter_sample()) else {
                        return Err(err);
                    };
                    tokio::select! {
                        biased;
                        _ = cancel.cancelled() => return Err(RemoteError::OperationCancelled),
                        _ = tokio::time::sleep(delay) => {}
                    }
                }
            }
        }
    }

    /// Closes a single outbound client session by its unique [`SessionId`] without
    /// disturbing inbound hosting or other sessions.
    pub fn disconnect_outbound_session(&self, session_id: SessionId) -> Result<(), RemoteError> {
        let removed = {
            let mut guard = self.state.lock().map_err(|_| RemoteError::LockPoisoned)?;
            guard.outbound_sessions.remove(&session_id)
        };
        let Some(entry) = removed else {
            return Err(RemoteError::SessionNotFound(session_id));
        };
        entry.cancel.cancel();
        entry
            .connection
            .close(CLOSE_SESSION_RETIRED, b"client-disconnected");
        Ok(())
    }

    /// Retires all active inbound sessions belonging to `peer_id` without affecting
    /// outbound client sessions or other peers.
    pub fn retire_peer_inbound_sessions(&self, peer_id: &PeerId) -> Result<usize, RemoteError> {
        let drained = {
            let mut guard = self.state.lock().map_err(|_| RemoteError::LockPoisoned)?;
            guard.drain_inbound_for_peer(peer_id)
        };
        let count = drained.len();
        retire_sessions(drained, CLOSE_SESSION_RETIRED, b"peer-retired");
        Ok(count)
    }

    /// Loads recovered trust metadata without generating keys or touching the OS vault.
    pub async fn load_trust_state(&self) -> Result<TrustLoadOutcome, RemoteError> {
        let coordinator = self.coordinator.clone();
        let outcome =
            tokio::task::spawn_blocking(move || coordinator.trust_store().load()).await??;
        Ok(outcome)
    }

    /// Updates a paired peer's grant for `server_id`, retiring active inbound sessions for that
    /// peer on any downgrade. Halts inbound access if a downgrade deny marker cannot be persisted.
    pub async fn set_grant(
        &self,
        peer_id: &PeerId,
        server_id: ServerId,
        level: GrantLevel,
    ) -> Result<TrustState, RemoteError> {
        let coordinator = self.coordinator.clone();
        let peer_clone = peer_id.clone();
        let result = tokio::task::spawn_blocking(move || {
            coordinator
                .trust_store()
                .set_grant_checked(&peer_clone, server_id, level)
        })
        .await?;

        match result {
            Ok((trust_state, is_downgrade)) => {
                if is_downgrade {
                    self.retire_peer_inbound_sessions(peer_id)?;
                }
                Ok(trust_state)
            }
            Err(
                TrustStoreError::RevocationUnpersisted { .. }
                | TrustStoreError::InboundAccessHalted,
            ) => {
                let _ = self
                    .halt_inbound_access(HostUnavailableReason::InboundAccessHalted)
                    .await;
                Err(RemoteError::HostUnavailable(
                    HostUnavailableReason::InboundAccessHalted,
                ))
            }
            Err(err) => Err(RemoteError::Trust(err)),
        }
    }

    /// Durably revokes `peer_id` in [`TrustStore`] and immediately retires all active
    /// inbound sessions for that peer. Halts inbound access if the deny marker cannot
    /// be persisted.
    pub async fn revoke_peer(&self, peer_id: &PeerId) -> Result<TrustState, RemoteError> {
        let coordinator = self.coordinator.clone();
        let peer_clone = peer_id.clone();
        let result =
            tokio::task::spawn_blocking(move || coordinator.trust_store().revoke_peer(&peer_clone))
                .await?;

        match result {
            Ok(trust_state) => {
                if let Some(ref hub) = self.stream_hub {
                    hub.retire_peer(peer_id);
                }
                if let Ok(mut guard) = self.state.lock() {
                    guard.peer_dial_hints.remove(peer_id);
                    guard.discovery_cache.remove(peer_id);
                }
                self.retire_peer_inbound_sessions(peer_id)?;
                Ok(trust_state)
            }
            Err(
                TrustStoreError::RevocationUnpersisted { .. }
                | TrustStoreError::InboundAccessHalted,
            ) => {
                let _ = self
                    .halt_inbound_access(HostUnavailableReason::InboundAccessHalted)
                    .await;
                Err(RemoteError::HostUnavailable(
                    HostUnavailableReason::InboundAccessHalted,
                ))
            }
            Err(err) => Err(RemoteError::Trust(err)),
        }
    }

    /// Bounded shutdown of all inbound listeners, outbound endpoints, and active sessions.
    pub async fn shutdown(&self) -> Result<(), RemoteError> {
        let cleanup = {
            let mut guard = self.state.lock().map_err(|_| RemoteError::LockPoisoned)?;
            guard.host_enabled = false;
            guard.pairing_active = false;
            guard.host_state = HostState::Disabled;
            guard.effective_mode = None;
            guard.host_generation = guard.host_generation.saturating_add(1);
            guard.client_generation = guard.client_generation.saturating_add(1);

            let in_flight = guard.in_flight_start.take();
            if let Some(ref start) = in_flight {
                start.cancel.cancel();
            }

            let inbound_sessions = guard.drain_all_inbound();
            let outbound_sessions = guard.drain_all_outbound();
            let listener_to_close = guard.active_listener.take();
            let discovery_to_stop = guard.active_discovery.take();
            let client_to_close = guard.active_client.take();
            guard.discovery_cache.clear();

            (
                in_flight,
                inbound_sessions,
                outbound_sessions,
                listener_to_close,
                discovery_to_stop,
                client_to_close,
            )
        };

        let (
            in_flight,
            inbound_sessions,
            outbound_sessions,
            listener_to_close,
            discovery_to_stop,
            client_to_close,
        ) = cleanup;
        if let Some(ref hub) = self.stream_hub {
            hub.shutdown();
        }
        if let Some(start) = in_flight {
            wait_cleanup_done(start.cleanup_done_rx, self.policy.shutdown_timeout).await;
        }
        if let Some(discovery) = discovery_to_stop {
            discovery.shutdown(self.policy.shutdown_timeout).await;
        }
        retire_sessions(inbound_sessions, CLOSE_HOST_DISABLED, b"manager-shutdown");
        retire_sessions(
            outbound_sessions,
            CLOSE_SESSION_RETIRED,
            b"manager-shutdown",
        );
        close_listener(listener_to_close, self.policy.shutdown_timeout).await;
        if let Some(client) = client_to_close {
            client.endpoint.close(self.policy.shutdown_timeout).await;
        }
        Ok(())
    }

    fn prepare_host_enable(&self, request: HostStart) -> Result<HostEnablePlan, RemoteError> {
        let mut to_retire = None;
        let (start, result_rx) = {
            let mut guard = self.state.lock().map_err(|_| RemoteError::LockPoisoned)?;
            // Admission also holds this lock. A connection registered after the
            // supervisor's snapshot must prevent the refresh from retiring it.
            let refresh = matches!(request, HostStart::RefreshIdleRelay { .. });
            let (mode, relay_policy) = match request {
                HostStart::Enable { mode, relay_policy } => (mode, relay_policy),
                HostStart::RefreshIdleRelay { generation } => {
                    let Some(policy) = guard.idle_relay_policy(generation) else {
                        return Ok(HostEnablePlan::AlreadyReady(guard.snapshot()));
                    };
                    if self.handshake_permits.available_permits()
                        < self.policy.max_pending_handshakes.max(1)
                    {
                        return Ok(HostEnablePlan::AlreadyReady(guard.snapshot()));
                    }
                    (ConnectivityMode::Internet, policy)
                }
            };
            let listener_matches = !refresh
                && guard.active_listener.as_ref().is_some_and(|listener| {
                    listener.mode == mode
                        && listener.relay_policy == relay_policy
                        && listener.is_accepting()
                });
            if guard.host_enabled
                && guard.host_state == HostState::Listening
                && guard.effective_mode == Some(mode)
                && listener_matches
            {
                return Ok(HostEnablePlan::AlreadyReady(guard.snapshot()));
            }
            if guard.host_enabled && guard.host_state == HostState::Starting {
                if let Some(ref start) = guard.in_flight_start {
                    if start.mode == mode && start.relay_policy == relay_policy {
                        return Ok(HostEnablePlan::WaitInFlight(start.result_rx.clone()));
                    }
                }
            }

            let listener_incompatible = guard.active_listener.is_some() && !listener_matches;
            if guard.requested_mode != mode
                || guard.effective_mode.is_some_and(|m| m != mode)
                || listener_incompatible
            {
                guard.host_generation = guard.host_generation.saturating_add(1);
                let in_flight = guard.in_flight_start.take();
                if let Some(ref start) = in_flight {
                    start.cancel.cancel();
                }
                let idle_client = if refresh {
                    guard.take_idle_internet_client()
                } else {
                    None
                };
                to_retire = Some(HostCleanup {
                    in_flight,
                    sessions: guard.drain_all_inbound(),
                    listener: guard.active_listener.take(),
                    discovery: guard.active_discovery.take(),
                    idle_client,
                });
            }

            guard.host_enabled = true;
            guard.requested_mode = mode;
            guard.host_state = HostState::Starting;
            guard.host_generation = guard.host_generation.saturating_add(1);
            let generation = guard.host_generation;
            let cancel = CancelToken::new();
            let (result_tx, result_rx) = watch::channel(None);
            let (cleanup_done_tx, cleanup_done_rx) = watch::channel(false);

            guard.in_flight_start = Some(InFlightStart {
                generation,
                mode,
                relay_policy: relay_policy.clone(),
                cancel: cancel.clone(),
                result_rx: result_rx.clone(),
                cleanup_done_rx,
            });

            let start = ListenerStart {
                generation,
                cancel,
                result_tx,
                cleanup_done_tx,
                mode,
                relay_policy,
                to_retire,
            };
            (start, result_rx)
        };

        // Once Starting is visible, dropping the caller must not cancel retirement
        // and strand subsequent callers on a start with no producer.
        self.spawn_listener_start(start);
        Ok(HostEnablePlan::Spawned(result_rx))
    }

    fn spawn_listener_start(&self, start: ListenerStart<T::Host, T::Client>) {
        let coordinator = self.coordinator.clone();
        let transport = self.transport.clone();
        let state = self.state.clone();
        let policy = self.policy.clone();
        let discovery_config = self.lan_discovery_config.clone();
        let control_handler = self.control_handler.clone();
        let pairing_handler = self.pairing_handler.clone();
        let handshake_permits = self.handshake_permits.clone();

        tokio::spawn(async move {
            struct CleanupSignalGuard(watch::Sender<bool>);
            impl Drop for CleanupSignalGuard {
                fn drop(&mut self) {
                    let _ = self.0.send(true);
                }
            }
            let ListenerStart {
                generation,
                mode,
                relay_policy,
                cancel,
                result_tx,
                cleanup_done_tx,
                to_retire,
            } = start;
            let _cleanup_guard = CleanupSignalGuard(cleanup_done_tx);
            if let Some(cleanup) = to_retire {
                cleanup.finish(policy.shutdown_timeout).await;
            }

            let outcome = run_host_start(
                &coordinator,
                &transport,
                &state,
                &policy,
                &discovery_config,
                &control_handler,
                &pairing_handler,
                &handshake_permits,
                generation,
                mode,
                &relay_policy,
                &cancel,
            )
            .await;

            match outcome {
                Ok(snapshot) => {
                    let _ = result_tx.send(Some(StartOutcome::Ready(snapshot)));
                }
                Err(RemoteError::OperationCancelled) => {
                    let _ = result_tx.send(Some(StartOutcome::Cancelled));
                }
                Err(RemoteError::HostUnavailable(reason)) => {
                    let _ = result_tx.send(Some(StartOutcome::Unavailable(reason)));
                }
                Err(RemoteError::Coordinator(ref err)) => {
                    let reason = RemoteError::from_coordinator(err);
                    let _ = result_tx.send(Some(StartOutcome::Unavailable(reason)));
                }
                Err(RemoteError::Transport(ref err)) => {
                    let reason = map_transport_error_reason(err);
                    let _ = result_tx.send(Some(StartOutcome::Unavailable(reason)));
                }
                Err(_) => {
                    publish_start_failure(
                        &state,
                        generation,
                        HostUnavailableReason::EndpointBindFailed,
                    );
                    let _ = result_tx.send(Some(StartOutcome::Unavailable(
                        HostUnavailableReason::EndpointBindFailed,
                    )));
                }
            }
        });
    }

    async fn ensure_pairing_listener_started(&self) -> Result<(), RemoteError> {
        let (mode, custom_relay) = {
            let guard = self.state.lock().map_err(|_| RemoteError::LockPoisoned)?;
            if guard.active_listener.is_some() {
                return Ok(());
            }
            (guard.requested_mode, guard.custom_relay.clone())
        };
        let relay_policy = self
            .policy
            .validate_client_connectivity(mode, custom_relay.as_ref())
            .map_err(RemoteError::HostUnavailable)?;

        let identity = ensure_identity_blocking(&self.coordinator).await?;
        let alpns = {
            let guard = self.state.lock().map_err(|_| RemoteError::LockPoisoned)?;
            if !guard.pairing_active || guard.active_listener.is_some() {
                return Ok(());
            }
            guard.desired_alpns()
        };

        let endpoint = self
            .transport
            .bind_host_with_relay(&identity.seed, mode, &relay_policy, alpns)
            .await?;
        let endpoint = Arc::new(endpoint);

        let should_close = {
            let mut guard = self.state.lock().map_err(|_| RemoteError::LockPoisoned)?;
            if !guard.pairing_active
                || guard.requested_mode != mode
                || guard.custom_relay != custom_relay
                || guard.active_listener.is_some()
            {
                true
            } else {
                guard.host_generation = guard.host_generation.saturating_add(1);
                let generation = guard.host_generation;
                let accept_cancel = CancelToken::new();
                let accept_task = spawn_accept_loop(
                    endpoint.clone(),
                    generation,
                    accept_cancel.clone(),
                    self.coordinator.clone(),
                    self.state.clone(),
                    self.policy.clone(),
                    self.control_handler.clone(),
                    self.pairing_handler.clone(),
                    self.handshake_permits.clone(),
                );
                guard.effective_mode = Some(mode);
                guard.active_listener = Some(ActiveListener {
                    generation,
                    mode,
                    relay_policy,
                    endpoint: endpoint.clone(),
                    accept_cancel,
                    accept_task: Some(accept_task),
                });
                false
            }
        };
        if should_close {
            endpoint.close(self.policy.shutdown_timeout).await;
        }
        Ok(())
    }

    async fn ensure_client_endpoint(
        &self,
        mode: ConnectivityMode,
        relay_policy: RelayPolicy,
    ) -> Result<(Arc<T::Client>, u64), RemoteError> {
        let current_gen = {
            let guard = self.state.lock().map_err(|_| RemoteError::LockPoisoned)?;
            if let Some(ref client) = guard.active_client {
                if client.mode == mode
                    && client.relay_policy == relay_policy
                    && client.generation == guard.client_generation
                {
                    return Ok((client.endpoint.clone(), client.generation));
                }
            }
            guard.client_generation
        };

        let identity = ensure_identity_blocking(&self.coordinator).await?;
        let endpoint = self
            .transport
            .bind_client_with_relay(&identity.seed, mode, &relay_policy)
            .await?;
        let endpoint = Arc::new(endpoint);

        let outcome = {
            let mut guard = self.state.lock().map_err(|_| RemoteError::LockPoisoned)?;
            if guard.client_generation != current_gen
                || guard.requested_mode != mode
                || (mode == ConnectivityMode::Internet
                    && guard.custom_relay.as_ref() != relay_policy.custom_relay_url())
            {
                Err(RemoteError::OperationCancelled)
            } else if let Some(ref existing) = guard.active_client {
                if existing.mode == mode
                    && existing.relay_policy == relay_policy
                    && existing.generation == current_gen
                {
                    Ok((existing.endpoint.clone(), existing.generation, true))
                } else {
                    guard.active_client = Some(ActiveClient {
                        generation: current_gen,
                        mode,
                        relay_policy,
                        endpoint: endpoint.clone(),
                    });
                    Ok((endpoint.clone(), current_gen, false))
                }
            } else {
                guard.active_client = Some(ActiveClient {
                    generation: current_gen,
                    mode,
                    relay_policy,
                    endpoint: endpoint.clone(),
                });
                Ok((endpoint.clone(), current_gen, false))
            }
        };
        match outcome {
            Err(err) => {
                endpoint.close(self.policy.shutdown_timeout).await;
                Err(err)
            }
            Ok((selected_ep, selected_gen, close_duplicate)) => {
                if close_duplicate {
                    endpoint.close(self.policy.shutdown_timeout).await;
                }
                Ok((selected_ep, selected_gen))
            }
        }
    }

    async fn halt_inbound_access(&self, reason: HostUnavailableReason) -> Result<(), RemoteError> {
        let cleanup: HostCleanup<T::Host, T::Client> = {
            let mut guard = self.state.lock().map_err(|_| RemoteError::LockPoisoned)?;
            guard.host_enabled = false;
            guard.host_state = HostState::Unavailable(reason);
            guard.host_generation = guard.host_generation.saturating_add(1);
            let in_flight = guard.in_flight_start.take();
            if let Some(ref start) = in_flight {
                start.cancel.cancel();
            }
            guard.effective_mode = None;
            HostCleanup {
                in_flight,
                sessions: guard.drain_all_inbound(),
                listener: guard.active_listener.take(),
                discovery: guard.active_discovery.take(),
                idle_client: None,
            }
        };
        cleanup.finish(self.policy.shutdown_timeout).await;
        Ok(())
    }
}

struct ListenerStart<H, C> {
    generation: u64,
    mode: ConnectivityMode,
    relay_policy: RelayPolicy,
    cancel: CancelToken,
    result_tx: watch::Sender<Option<StartOutcome>>,
    cleanup_done_tx: watch::Sender<bool>,
    to_retire: Option<HostCleanup<H, C>>,
}

struct HostCleanup<H, C> {
    in_flight: Option<InFlightStart>,
    sessions: Vec<ActiveSessionEntry>,
    listener: Option<ActiveListener<H>>,
    discovery: Option<LanDiscoveryService>,
    idle_client: Option<ActiveClient<C>>,
}

impl<H: RemoteHostEndpoint, C: RemoteClientEndpoint> HostCleanup<H, C> {
    async fn finish(self, timeout: Duration) {
        if let Some(start) = self.in_flight {
            wait_cleanup_done(start.cleanup_done_rx, timeout).await;
        }
        if let Some(discovery) = self.discovery {
            discovery.shutdown(timeout).await;
        }
        retire_sessions(self.sessions, CLOSE_HOST_DISABLED, b"host-disabled");
        if let Some(client) = self.idle_client {
            client.endpoint.close(timeout).await;
        }
        close_listener(self.listener, timeout).await;
    }
}

struct PolicyTransition<H, C> {
    target_mode: ConnectivityMode,
    was_host_enabled: bool,
    was_pairing_active: bool,
    in_flight: Option<InFlightStart>,
    inbound_sessions: Vec<ActiveSessionEntry>,
    outbound_sessions: Vec<ActiveSessionEntry>,
    listener_to_close: Option<ActiveListener<H>>,
    discovery_to_stop: Option<LanDiscoveryService>,
    client_to_close: Option<ActiveClient<C>>,
}

fn is_retriable_connect_error(err: &RemoteError) -> bool {
    matches!(
        err,
        RemoteError::Transport(
            TransportError::ConnectFailed(_)
                | TransportError::HandshakeFailed(_)
                | TransportError::BindFailed(_)
                | TransportError::Timeout(_)
        )
    )
}

enum HostStart {
    Enable {
        mode: ConnectivityMode,
        relay_policy: RelayPolicy,
    },
    RefreshIdleRelay {
        generation: u64,
    },
}

enum HostEnablePlan {
    AlreadyReady(RemoteRuntimeSnapshot),
    WaitInFlight(watch::Receiver<Option<StartOutcome>>),
    Spawned(watch::Receiver<Option<StartOutcome>>),
}

enum PairingAction<H> {
    StartPairingOnlyListener,
    StopPairing {
        pairing_sessions: Vec<ActiveSessionEntry>,
        listener_to_close: Option<ActiveListener<H>>,
    },
}

async fn wait_start_result(
    rx: &mut watch::Receiver<Option<StartOutcome>>,
) -> Result<RemoteRuntimeSnapshot, RemoteError> {
    if let Some(existing) = rx.borrow_and_update().clone() {
        return map_start_outcome(existing);
    }
    let _ = rx.wait_for(|val| val.is_some()).await;
    match rx.borrow().clone() {
        Some(outcome) => map_start_outcome(outcome),
        None => Err(RemoteError::OperationCancelled),
    }
}

fn map_start_outcome(outcome: StartOutcome) -> Result<RemoteRuntimeSnapshot, RemoteError> {
    match outcome {
        StartOutcome::Ready(snapshot) => Ok(snapshot),
        StartOutcome::Cancelled => Err(RemoteError::OperationCancelled),
        StartOutcome::Unavailable(reason) => Err(RemoteError::HostUnavailable(reason)),
    }
}

fn map_transport_error_reason(err: &TransportError) -> HostUnavailableReason {
    match err {
        TransportError::ModeGated(gated) => {
            HostUnavailableReason::ConnectivityModeGated { mode: *gated }
        }
        TransportError::UnsupportedPlatform => HostUnavailableReason::UnsupportedPlatform,
        _ => HostUnavailableReason::EndpointBindFailed,
    }
}

async fn wait_cleanup_done(mut rx: watch::Receiver<bool>, timeout: Duration) {
    if *rx.borrow_and_update() {
        return;
    }
    let _ = tokio::time::timeout(timeout, rx.wait_for(|done| *done)).await;
}

#[allow(clippy::too_many_arguments)]
async fn run_host_start<S, K, B, T>(
    coordinator: &Arc<RemoteTrustCoordinator<S, K, B>>,
    transport: &Arc<T>,
    state: &Arc<Mutex<ManagerState<T::Host, T::Client>>>,
    policy: &ConnectivityPolicy,
    discovery_config: &LanDiscoveryConfig,
    control_handler: &Arc<dyn ControlChannelHandler>,
    pairing_handler: &Arc<dyn PairingChannelHandler>,
    handshake_permits: &Arc<Semaphore>,
    generation: u64,
    mode: ConnectivityMode,
    relay_policy: &RelayPolicy,
    cancel: &CancelToken,
) -> Result<RemoteRuntimeSnapshot, RemoteError>
where
    S: IdentitySecretStore + 'static,
    K: IdentityKeyProvider + 'static,
    B: TrustStorageBackend + 'static,
    T: RemoteTransport + 'static,
{
    if cancel.is_cancelled() {
        return Err(RemoteError::OperationCancelled);
    }

    let identity = match tokio::select! {
        biased;
        _ = cancel.cancelled() => return Err(RemoteError::OperationCancelled),
        res = ensure_identity_blocking(coordinator) => res,
    } {
        Ok(identity) => identity,
        Err(err) => {
            if let RemoteError::Coordinator(ref coord_err) = err {
                let reason = RemoteError::from_coordinator(coord_err);
                publish_start_failure(state, generation, reason);
            }
            return Err(err);
        }
    };

    enum ExistingListenerPromotion<H> {
        Promoted(Arc<H>),
        BindFresh(Vec<Vec<u8>>),
    }

    let plan = {
        let guard = state.lock().map_err(|_| RemoteError::LockPoisoned)?;
        if guard.host_generation != generation || cancel.is_cancelled() {
            return Err(RemoteError::OperationCancelled);
        }
        if let Some(ref existing) = guard.active_listener {
            if existing.mode == mode && &existing.relay_policy == relay_policy {
                existing.endpoint.set_alpns(guard.desired_alpns());
                ExistingListenerPromotion::Promoted(existing.endpoint.clone())
            } else {
                ExistingListenerPromotion::BindFresh(guard.desired_alpns())
            }
        } else {
            ExistingListenerPromotion::BindFresh(guard.desired_alpns())
        }
    };

    if let ExistingListenerPromotion::Promoted(existing_endpoint) = plan {
        publish_promoted_listener(state, generation, mode)?;
        if mode == ConnectivityMode::Internet {
            tokio::select! {
                biased;
                _ = cancel.cancelled() => return Err(RemoteError::OperationCancelled),
                _ = existing_endpoint.wait_online(Duration::from_secs(3)) => {}
            }
        }
        start_and_publish_discovery(
            state,
            &existing_endpoint,
            identity.local_peer_id,
            generation,
            mode,
            policy,
            discovery_config,
            cancel,
        )
        .await;
        let guard = state.lock().map_err(|_| RemoteError::LockPoisoned)?;
        if guard.host_generation != generation || !guard.host_enabled || cancel.is_cancelled() {
            return Err(RemoteError::OperationCancelled);
        }
        return Ok(guard.snapshot());
    }

    let ExistingListenerPromotion::BindFresh(alpns) = plan else {
        return Err(RemoteError::OperationCancelled);
    };

    let bind_result = tokio::select! {
        biased;
        _ = cancel.cancelled() => {
            return Err(RemoteError::OperationCancelled);
        }
        res = transport.bind_host_with_relay(&identity.seed, mode, relay_policy, alpns) => res,
    };

    let endpoint = match bind_result {
        Ok(ep) => Arc::new(ep),
        Err(err) => {
            let reason = map_transport_error_reason(&err);
            publish_start_failure(state, generation, reason);
            return Err(RemoteError::Transport(err));
        }
    };

    // Re-check generation under lock before publishing; stale binds must close immediately.
    let published = {
        let mut guard = state.lock().map_err(|_| RemoteError::LockPoisoned)?;
        if guard.host_generation != generation || !guard.host_enabled || cancel.is_cancelled() {
            if guard
                .in_flight_start
                .as_ref()
                .is_some_and(|start| start.generation == generation)
            {
                guard.in_flight_start = None;
            }
            false
        } else {
            // Pairing can open or close while the transport bind is pending.
            endpoint.set_alpns(guard.desired_alpns());
            let accept_cancel = CancelToken::new();
            let accept_task = spawn_accept_loop(
                endpoint.clone(),
                generation,
                accept_cancel.clone(),
                coordinator.clone(),
                state.clone(),
                policy.clone(),
                control_handler.clone(),
                pairing_handler.clone(),
                handshake_permits.clone(),
            );

            guard.active_listener = Some(ActiveListener {
                generation,
                mode,
                relay_policy: relay_policy.clone(),
                endpoint: endpoint.clone(),
                accept_cancel,
                accept_task: Some(accept_task),
            });
            guard.effective_mode = Some(mode);
            guard.host_state = HostState::Listening;
            if guard
                .in_flight_start
                .as_ref()
                .is_some_and(|start| start.generation == generation)
            {
                guard.in_flight_start = None;
            }

            true
        }
    };

    if !published {
        endpoint.close(policy.shutdown_timeout).await;
        return Err(RemoteError::OperationCancelled);
    }

    if mode == ConnectivityMode::Internet {
        tokio::select! {
            biased;
            _ = cancel.cancelled() => return Err(RemoteError::OperationCancelled),
            _ = endpoint.wait_online(Duration::from_secs(3)) => {}
        }
    }

    start_and_publish_discovery(
        state,
        &endpoint,
        identity.local_peer_id,
        generation,
        mode,
        policy,
        discovery_config,
        cancel,
    )
    .await;

    let guard = state.lock().map_err(|_| RemoteError::LockPoisoned)?;
    if guard.host_generation != generation || !guard.host_enabled || cancel.is_cancelled() {
        return Err(RemoteError::OperationCancelled);
    }
    Ok(guard.snapshot())
}

#[allow(clippy::too_many_arguments)]
async fn start_and_publish_discovery<H, C>(
    state: &Arc<Mutex<ManagerState<H, C>>>,
    endpoint: &Arc<H>,
    local_peer_id: PeerId,
    generation: u64,
    mode: ConnectivityMode,
    policy: &ConnectivityPolicy,
    discovery_config: &LanDiscoveryConfig,
    cancel: &CancelToken,
) where
    H: RemoteHostEndpoint + 'static,
    C: RemoteClientEndpoint + 'static,
{
    if mode != ConnectivityMode::LanOnly
        || discovery_config.mode == LanDiscoveryMode::Disabled
        || cancel.is_cancelled()
    {
        return;
    }

    let ep_for_disc = endpoint.clone();
    let lan_scope = policy.lan_scope;
    let start_res = tokio::select! {
        biased;
        _ = cancel.cancelled() => return,
        res = LanDiscoveryService::start_responder(
            local_peer_id,
            mode,
            lan_scope,
            discovery_config,
            move || filter_addrs_for_scope(&ep_for_disc.direct_addrs(), lan_scope),
        ) => res,
    };
    let Ok(Some(service)) = start_res else {
        return;
    };

    let should_shutdown = match state.lock() {
        Ok(mut guard) => {
            if guard.host_generation == generation
                && guard.host_enabled
                && guard.effective_mode == Some(ConnectivityMode::LanOnly)
                && !cancel.is_cancelled()
                && guard.active_discovery.is_none()
            {
                guard.active_discovery = Some(service);
                return;
            }
            true
        }
        Err(_) => true,
    };

    if should_shutdown {
        service.shutdown(policy.shutdown_timeout).await;
    }
}

async fn load_persisted_peer_addrs<S, K, B>(
    coordinator: &Arc<RemoteTrustCoordinator<S, K, B>>,
    peer_id: &PeerId,
) -> Result<(Vec<SocketAddr>, Vec<SocketAddr>), RemoteError>
where
    S: IdentitySecretStore + 'static,
    K: IdentityKeyProvider + 'static,
    B: TrustStorageBackend + 'static,
{
    let coord = coordinator.clone();
    let peer_clone = peer_id.clone();
    let outcome = tokio::task::spawn_blocking(move || coord.trust_store().load()).await??;
    let Some(record) = outcome.state.peers.get(&peer_clone) else {
        return Ok((Vec::new(), Vec::new()));
    };
    Ok((record.manual_addrs.clone(), record.last_known_addrs.clone()))
}

fn merge_addr_sources(
    sources: &[&[SocketAddr]],
    mode: ConnectivityMode,
    lan_scope: LanBindScope,
) -> Vec<SocketAddr> {
    let mut merged = Vec::new();
    let mut seen = HashSet::new();
    for source in sources {
        for &addr in *source {
            if seen.insert(addr) {
                merged.push(addr);
            }
        }
    }
    if mode == ConnectivityMode::LanOnly {
        filter_addrs_for_scope(&merged, lan_scope)
    } else {
        merged
            .into_iter()
            .filter(|addr| {
                addr.port() != 0
                    && !addr.ip().is_unspecified()
                    && !addr.ip().is_multicast()
                    && !matches!(
                        addr,
                        SocketAddr::V6(v6)
                            if (v6.ip().segments()[0] & 0xffc0) == 0xfe80 && v6.scope_id() == 0
                    )
            })
            .collect()
    }
}

fn publish_promoted_listener<H: RemoteHostEndpoint, C: RemoteClientEndpoint>(
    state: &Arc<Mutex<ManagerState<H, C>>>,
    generation: u64,
    mode: ConnectivityMode,
) -> Result<RemoteRuntimeSnapshot, RemoteError> {
    let mut guard = state.lock().map_err(|_| RemoteError::LockPoisoned)?;
    if guard.host_generation != generation || !guard.host_enabled {
        return Err(RemoteError::OperationCancelled);
    }
    guard.effective_mode = Some(mode);
    guard.host_state = HostState::Listening;
    if guard
        .in_flight_start
        .as_ref()
        .is_some_and(|start| start.generation == generation)
    {
        guard.in_flight_start = None;
    }
    Ok(guard.snapshot())
}

fn publish_start_failure<H: RemoteHostEndpoint, C: RemoteClientEndpoint>(
    state: &Arc<Mutex<ManagerState<H, C>>>,
    generation: u64,
    reason: HostUnavailableReason,
) {
    if let Ok(mut guard) = state.lock() {
        if guard.host_generation == generation {
            guard.host_enabled = false;
            guard.host_state = HostState::Unavailable(reason);
            if guard
                .in_flight_start
                .as_ref()
                .is_some_and(|start| start.generation == generation)
            {
                guard.in_flight_start = None;
            }
        }
    }
}

async fn ensure_identity_blocking<S, K, B>(
    coordinator: &Arc<RemoteTrustCoordinator<S, K, B>>,
) -> Result<VerifiedLocalIdentity, RemoteError>
where
    S: IdentitySecretStore + 'static,
    K: IdentityKeyProvider + 'static,
    B: TrustStorageBackend + 'static,
{
    let coord = coordinator.clone();
    let identity = tokio::task::spawn_blocking(move || coord.ensure_local_identity()).await??;
    Ok(identity)
}

fn map_remote_error_to_pairing(err: RemoteError) -> PairingError {
    match err {
        RemoteError::OperationCancelled => PairingError::Cancelled,
        RemoteError::Coordinator(c) => PairingError::Coordinator(c),
        RemoteError::Trust(t) => PairingError::Trust(t),
        RemoteError::Transport(t) => PairingError::Transport(t),
        RemoteError::Framing(f) => PairingError::Framing(f),
        RemoteError::TaskJoin(j) => PairingError::TaskJoin(j),
        RemoteError::LockPoisoned => PairingError::LockPoisoned,
        RemoteError::HostUnavailable(reason) => {
            PairingError::Transport(TransportError::BindFailed(reason.to_string()))
        }
        RemoteError::UnsupportedAlpn(_)
        | RemoteError::InvalidCustomRelay(_)
        | RemoteError::UnknownPeer(_)
        | RemoteError::SessionNotFound(_) => {
            PairingError::ProtocolViolation("unexpected remote manager error during pairing")
        }
    }
}
