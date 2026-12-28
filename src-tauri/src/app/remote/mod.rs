//! Application-owned remote server control adapter.
//!
//! Wires `ingot_remote::RemoteManager` into `AppState` lazily in a `Disabled`
//! state without binding sockets, touching the OS keyring, or creating trust
//! files during construction. Desktop and Android startup restore opted-in hosting.

#[cfg(target_os = "android")]
pub(crate) mod android_host;
mod catalog;
mod executor;
#[cfg(any(target_os = "android", test))]
mod host_lifetime;
mod sessions;
mod ticket_index;

#[cfg(test)]
mod tests;

pub(crate) use catalog::{map_server_status, supported_actions_for_config, AppHostCatalogAdapter};
pub(crate) use executor::AppHostMutationAdapter;
pub(crate) use sessions::{
    RemoteConnectOutcome, RemoteConnectionNotice, RemoteConnectionState, RemoteControlError,
    RemoteEventSink, RemoteStreamErrorKind, RemoteStreamNotice, RemoteStreamNoticePayload,
    RemoteSubscribeOutcome, RemoteSubscriptionBaselineData, RemoteSubscriptionKind,
};

use std::collections::HashSet;
use std::net::SocketAddr;
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use std::time::Duration;

use ingot_core::metadata::MetadataRepository;
use ingot_remote::{
    AuditCursor, AuditError, AuditLog, AuditOutcome, AuditPage, AuditRecordInput, BoxFuture,
    CancelToken, CatalogCursor, ConnectivityMode, ConnectivityPolicy, CustomRelayUrl, GrantLevel,
    HostStreamHub, IdentityKeyProvider, IdentitySecretStore, IdentityVaultAdapter,
    IrohIdentityKeyProvider, IrohTransport, MutationAction, OperationCoordinator, OperationError,
    OperationId, OperationSnapshot, OperationStatus, OperationStore, OsIdentitySecretStore,
    OutboundSessionHandle, PairedPeerRecord, PairingAttemptSnapshot, PairingAttemptState,
    PairingError, PairingRole, PairingStartResult, PeerDialTarget, PeerId,
    ReconciliationResolution, RemoteError, RemoteManager, RemoteProtocol, RemoteRuntimeSnapshot,
    RemoteTransport, RemoteTrustCoordinator, RemoteTrustPaths, ServerId, ServersPage, SessionId,
    SubscriptionId, SupportedActions, TrustLoadOutcome, TrustState, TrustStorageBackend,
    TrustStore, TrustStoreError, TrustValidationError, MAX_PEER_ADDRS,
};
use ingot_server::{
    ServerConfig, ServerProcessManager, ServerStatusEvent, ServerSupervisorManager,
};
use tauri::Runtime;
use tokio::sync::watch;

use self::sessions::OutboundControlRegistry;
use super::server_lifecycle::ServerLifecycleService;
use super::AppPaths;

/// Object-safe runtime interface over [`RemoteManager`] so production wiring uses OS
/// vault / `IrohTransport` while mock-runtime tests can inject fake vaults, failing
/// storage backends, or deterministic transports.
pub(crate) trait RemoteControlBackend: Send + Sync {
    fn snapshot(&self) -> Result<RemoteRuntimeSnapshot, RemoteError>;
    fn policy(&self) -> &ConnectivityPolicy;
    fn load_trust_state(&self) -> BoxFuture<'_, Result<TrustLoadOutcome, RemoteError>>;
    fn enable_host(&self) -> BoxFuture<'_, Result<RemoteRuntimeSnapshot, RemoteError>>;
    #[cfg(target_os = "android")]
    fn refresh_idle_internet_host(
        &self,
        generation: u64,
    ) -> BoxFuture<'_, Result<RemoteRuntimeSnapshot, RemoteError>>;

    fn disable_host(&self) -> BoxFuture<'_, Result<RemoteRuntimeSnapshot, RemoteError>>;
    fn set_connectivity_mode(
        &self,
        mode: ConnectivityMode,
    ) -> BoxFuture<'_, Result<RemoteRuntimeSnapshot, RemoteError>>;
    fn set_custom_relay(
        &self,
        url: CustomRelayUrl,
    ) -> BoxFuture<'_, Result<RemoteRuntimeSnapshot, RemoteError>>;
    fn clear_custom_relay(&self) -> BoxFuture<'_, Result<RemoteRuntimeSnapshot, RemoteError>>;
    fn begin_pairing(&self) -> BoxFuture<'_, Result<PairingStartResult, PairingError>>;
    fn join_pairing<'a>(
        &'a self,
        raw_invitation: &'a str,
    ) -> BoxFuture<'a, Result<PairingAttemptSnapshot, PairingError>>;
    fn confirm_pairing<'a>(
        &'a self,
        attempt_id: &'a str,
    ) -> BoxFuture<'a, Result<PairingAttemptSnapshot, PairingError>>;
    fn cancel_pairing<'a>(
        &'a self,
        attempt_id: &'a str,
    ) -> BoxFuture<'a, Result<PairingAttemptSnapshot, PairingError>>;
    fn reject_pairing_mismatch<'a>(
        &'a self,
        attempt_id: &'a str,
    ) -> BoxFuture<'a, Result<PairingAttemptSnapshot, PairingError>>;
    fn pairing_attempt(&self, attempt_id: &str) -> Result<PairingAttemptSnapshot, PairingError>;
    fn complete_pending_pairing<'a>(
        &'a self,
        attempt_id: &'a str,
    ) -> BoxFuture<'a, Result<PairingAttemptSnapshot, PairingError>>;
    fn cleanup_stale_pending_pairing_on_startup(&self)
        -> BoxFuture<'_, Result<bool, PairingError>>;
    fn set_grant<'a>(
        &'a self,
        peer_id: &'a PeerId,
        server_id: ServerId,
        level: GrantLevel,
    ) -> BoxFuture<'a, Result<TrustState, RemoteError>>;
    fn revoke_peer<'a>(
        &'a self,
        peer_id: &'a PeerId,
    ) -> BoxFuture<'a, Result<TrustState, RemoteError>>;
    fn subscribe_pairing(&self) -> watch::Receiver<Option<PairingAttemptSnapshot>>;
    fn has_active_pairing_attempts(&self) -> Result<bool, PairingError>;
    fn set_pairing_admission(
        &self,
        active: bool,
    ) -> BoxFuture<'_, Result<RemoteRuntimeSnapshot, RemoteError>>;
    fn allocate_outbound_session_id(&self) -> Result<SessionId, RemoteError>;
    #[cfg_attr(not(test), allow(dead_code))]
    fn set_peer_dial_hints(
        &self,
        peer_id: PeerId,
        addrs: Vec<SocketAddr>,
    ) -> Result<(), RemoteError>;
    fn discover_and_resolve_peer_addrs<'a>(
        &'a self,
        peer_id: &'a PeerId,
    ) -> BoxFuture<'a, Result<Vec<SocketAddr>, RemoteError>>;
    fn set_peer_manual_addrs<'a>(
        &'a self,
        peer_id: &'a PeerId,
        addrs: Vec<SocketAddr>,
    ) -> BoxFuture<'a, Result<PairedPeerRecord, RemoteError>>;
    fn set_peer_display_name<'a>(
        &'a self,
        peer_id: &'a PeerId,
        display_name: Option<String>,
    ) -> BoxFuture<'a, Result<PairedPeerRecord, RemoteError>>;
    fn connect_peer_with_session_id(
        &self,
        session_id: SessionId,
        target: PeerDialTarget,
        protocol: RemoteProtocol,
    ) -> BoxFuture<'_, Result<OutboundSessionHandle, RemoteError>>;
    fn disconnect_outbound_session(&self, session_id: SessionId) -> Result<(), RemoteError>;
    fn shutdown(&self) -> BoxFuture<'_, Result<(), RemoteError>>;
}

impl<S, K, B, T> RemoteControlBackend for RemoteManager<S, K, B, T>
where
    S: IdentitySecretStore + 'static,
    K: IdentityKeyProvider + 'static,
    B: TrustStorageBackend + 'static,
    T: RemoteTransport + 'static,
{
    fn snapshot(&self) -> Result<RemoteRuntimeSnapshot, RemoteError> {
        RemoteManager::snapshot(self)
    }

    fn policy(&self) -> &ConnectivityPolicy {
        RemoteManager::policy(self)
    }

    fn load_trust_state(&self) -> BoxFuture<'_, Result<TrustLoadOutcome, RemoteError>> {
        Box::pin(RemoteManager::load_trust_state(self))
    }

    fn enable_host(&self) -> BoxFuture<'_, Result<RemoteRuntimeSnapshot, RemoteError>> {
        Box::pin(RemoteManager::enable_host(self))
    }

    #[cfg(target_os = "android")]
    fn refresh_idle_internet_host(
        &self,
        generation: u64,
    ) -> BoxFuture<'_, Result<RemoteRuntimeSnapshot, RemoteError>> {
        Box::pin(RemoteManager::refresh_idle_internet_host(self, generation))
    }

    fn disable_host(&self) -> BoxFuture<'_, Result<RemoteRuntimeSnapshot, RemoteError>> {
        Box::pin(RemoteManager::disable_host(self))
    }

    fn set_connectivity_mode(
        &self,
        mode: ConnectivityMode,
    ) -> BoxFuture<'_, Result<RemoteRuntimeSnapshot, RemoteError>> {
        Box::pin(RemoteManager::set_connectivity_mode(self, mode))
    }

    fn set_custom_relay(
        &self,
        url: CustomRelayUrl,
    ) -> BoxFuture<'_, Result<RemoteRuntimeSnapshot, RemoteError>> {
        Box::pin(RemoteManager::set_custom_relay(self, url))
    }

    fn clear_custom_relay(&self) -> BoxFuture<'_, Result<RemoteRuntimeSnapshot, RemoteError>> {
        Box::pin(RemoteManager::clear_custom_relay(self))
    }

    fn begin_pairing(&self) -> BoxFuture<'_, Result<PairingStartResult, PairingError>> {
        Box::pin(RemoteManager::begin_pairing(self))
    }

    fn join_pairing<'a>(
        &'a self,
        raw_invitation: &'a str,
    ) -> BoxFuture<'a, Result<PairingAttemptSnapshot, PairingError>> {
        Box::pin(RemoteManager::join_pairing(self, raw_invitation))
    }

    fn confirm_pairing<'a>(
        &'a self,
        attempt_id: &'a str,
    ) -> BoxFuture<'a, Result<PairingAttemptSnapshot, PairingError>> {
        Box::pin(RemoteManager::confirm_pairing(self, attempt_id))
    }

    fn cancel_pairing<'a>(
        &'a self,
        attempt_id: &'a str,
    ) -> BoxFuture<'a, Result<PairingAttemptSnapshot, PairingError>> {
        Box::pin(RemoteManager::cancel_pairing(self, attempt_id))
    }

    fn reject_pairing_mismatch<'a>(
        &'a self,
        attempt_id: &'a str,
    ) -> BoxFuture<'a, Result<PairingAttemptSnapshot, PairingError>> {
        Box::pin(RemoteManager::reject_pairing_mismatch(self, attempt_id))
    }

    fn pairing_attempt(&self, attempt_id: &str) -> Result<PairingAttemptSnapshot, PairingError> {
        RemoteManager::pairing_attempt(self, attempt_id)
    }

    fn complete_pending_pairing<'a>(
        &'a self,
        attempt_id: &'a str,
    ) -> BoxFuture<'a, Result<PairingAttemptSnapshot, PairingError>> {
        Box::pin(RemoteManager::complete_pending_pairing(self, attempt_id))
    }

    fn cleanup_stale_pending_pairing_on_startup(
        &self,
    ) -> BoxFuture<'_, Result<bool, PairingError>> {
        Box::pin(RemoteManager::cleanup_stale_pending_pairing_on_startup(
            self,
        ))
    }

    fn set_grant<'a>(
        &'a self,
        peer_id: &'a PeerId,
        server_id: ServerId,
        level: GrantLevel,
    ) -> BoxFuture<'a, Result<TrustState, RemoteError>> {
        Box::pin(RemoteManager::set_grant(self, peer_id, server_id, level))
    }

    fn revoke_peer<'a>(
        &'a self,
        peer_id: &'a PeerId,
    ) -> BoxFuture<'a, Result<TrustState, RemoteError>> {
        Box::pin(RemoteManager::revoke_peer(self, peer_id))
    }

    fn subscribe_pairing(&self) -> watch::Receiver<Option<PairingAttemptSnapshot>> {
        RemoteManager::subscribe_pairing(self)
    }

    fn has_active_pairing_attempts(&self) -> Result<bool, PairingError> {
        self.pairing().has_active_attempts()
    }

    fn set_pairing_admission(
        &self,
        active: bool,
    ) -> BoxFuture<'_, Result<RemoteRuntimeSnapshot, RemoteError>> {
        Box::pin(RemoteManager::set_pairing_admission(self, active))
    }

    fn allocate_outbound_session_id(&self) -> Result<SessionId, RemoteError> {
        RemoteManager::allocate_outbound_session_id(self)
    }

    fn set_peer_dial_hints(
        &self,
        peer_id: PeerId,
        addrs: Vec<SocketAddr>,
    ) -> Result<(), RemoteError> {
        RemoteManager::set_peer_dial_hints(self, peer_id, addrs)
    }

    fn discover_and_resolve_peer_addrs<'a>(
        &'a self,
        peer_id: &'a PeerId,
    ) -> BoxFuture<'a, Result<Vec<SocketAddr>, RemoteError>> {
        Box::pin(RemoteManager::discover_and_resolve_peer_addrs(
            self, peer_id,
        ))
    }

    fn set_peer_manual_addrs<'a>(
        &'a self,
        peer_id: &'a PeerId,
        addrs: Vec<SocketAddr>,
    ) -> BoxFuture<'a, Result<PairedPeerRecord, RemoteError>> {
        Box::pin(RemoteManager::set_peer_manual_addrs(self, peer_id, addrs))
    }

    fn set_peer_display_name<'a>(
        &'a self,
        peer_id: &'a PeerId,
        display_name: Option<String>,
    ) -> BoxFuture<'a, Result<PairedPeerRecord, RemoteError>> {
        Box::pin(RemoteManager::set_peer_display_name(
            self,
            peer_id,
            display_name,
        ))
    }

    fn connect_peer_with_session_id(
        &self,
        session_id: SessionId,
        target: PeerDialTarget,
        protocol: RemoteProtocol,
    ) -> BoxFuture<'_, Result<OutboundSessionHandle, RemoteError>> {
        Box::pin(RemoteManager::connect_peer_with_session_id(
            self, session_id, target, protocol,
        ))
    }

    fn disconnect_outbound_session(&self, session_id: SessionId) -> Result<(), RemoteError> {
        RemoteManager::disconnect_outbound_session(self, session_id)
    }

    fn shutdown(&self) -> BoxFuture<'_, Result<(), RemoteError>> {
        Box::pin(RemoteManager::shutdown(self))
    }
}

/// Application-owned handle to the active remote manager and its pairing/stream bridges.
pub(crate) struct AppRemoteManager {
    #[cfg(target_os = "android")]
    persistent_host: watch::Sender<bool>,
    #[cfg(target_os = "android")]
    launcher_changed: tokio::sync::Notify,
    host_transition: tokio::sync::Mutex<()>,
    backend: Arc<dyn RemoteControlBackend>,
    stream_hub: Arc<HostStreamHub>,
    audit_log: Option<Arc<AuditLog>>,
    operations: Option<Arc<OperationCoordinator>>,
    sessions: OutboundControlRegistry,
    bridge_started: AtomicBool,
    bridge_cancel: CancelToken,
}

impl Drop for AppRemoteManager {
    fn drop(&mut self) {
        self.sessions.shutdown_sync();
        self.bridge_cancel.cancel();
    }
}

impl AppRemoteManager {
    #[cfg(test)]
    pub(crate) fn from_manager<S, K, B, T>(manager: RemoteManager<S, K, B, T>) -> Self
    where
        S: IdentitySecretStore + 'static,
        K: IdentityKeyProvider + 'static,
        B: TrustStorageBackend + 'static,
        T: RemoteTransport + 'static,
    {
        Self::from_manager_with_services(manager, None, None, None)
    }

    pub(crate) fn from_manager_with_services<S, K, B, T>(
        manager: RemoteManager<S, K, B, T>,
        audit_log: Option<Arc<AuditLog>>,
        operations: Option<Arc<OperationCoordinator>>,
        ticket_index_path: Option<PathBuf>,
    ) -> Self
    where
        S: IdentitySecretStore + 'static,
        K: IdentityKeyProvider + 'static,
        B: TrustStorageBackend + 'static,
        T: RemoteTransport + 'static,
    {
        let stream_hub = manager
            .stream_hub()
            .cloned()
            .unwrap_or_else(|| Arc::new(HostStreamHub::new()));
        Self {
            #[cfg(target_os = "android")]
            persistent_host: watch::Sender::new(false),
            #[cfg(target_os = "android")]
            launcher_changed: tokio::sync::Notify::new(),
            host_transition: tokio::sync::Mutex::new(()),
            backend: Arc::new(manager),
            stream_hub,
            audit_log,
            operations,
            sessions: match ticket_index_path {
                Some(path) => OutboundControlRegistry::with_durable_index(path),
                None => OutboundControlRegistry::new(),
            },
            bridge_started: AtomicBool::new(false),
            bridge_cancel: CancelToken::new(),
        }
    }

    /// Publishes a local server lifecycle status transition into the remote stream hub
    /// without blocking callers or depending on frontend WebView delivery.
    pub(crate) fn publish_server_status(&self, event: &ServerStatusEvent) {
        if let Ok(server_id) = ServerId::new(&event.server_id) {
            self.stream_hub
                .publish_server_status(&server_id, map_server_status(event.status.clone()));
        }
    }

    /// Publishes a live local server log line into the remote stream hub without blocking
    /// stdout/stderr readers or depending on frontend WebView delivery.
    #[cfg(test)]
    pub(crate) fn publish_server_log(&self, event: &ingot_server::ServerLogEvent) {
        if let Ok(server_id) = ServerId::new(&event.server_id) {
            self.stream_hub
                .publish_server_log(&server_id, &event.level, &event.line);
        }
    }

    #[cfg(test)]
    pub(crate) fn stream_hub(&self) -> &Arc<HostStreamHub> {
        &self.stream_hub
    }

    pub(crate) fn snapshot(&self) -> Result<RemoteRuntimeSnapshot, RemoteError> {
        self.backend.snapshot()
    }

    pub(crate) fn policy(&self) -> &ConnectivityPolicy {
        self.backend.policy()
    }

    pub(crate) async fn load_trust_state(&self) -> Result<TrustLoadOutcome, RemoteError> {
        self.backend.load_trust_state().await
    }

    pub(crate) async fn restore_host(
        &self,
        settings: &ingot_settings::SettingsRepository,
    ) -> Result<(), HostPreferenceError> {
        // Read under the same gate as UI changes so a late startup cannot undo a disable.
        let _transition = self.host_transition.lock().await;
        let preferences = load_initial_connectivity(settings);
        if preferences.host_enabled {
            self.start_persistent_host().await?;
        }
        Ok(())
    }

    pub(crate) async fn set_host_preference(
        &self,
        settings: &ingot_settings::SettingsRepository,
        enabled: bool,
    ) -> Result<(), HostPreferenceError> {
        let _transition = self.host_transition.lock().await;
        if enabled {
            self.start_persistent_host().await?;
        } else {
            self.stop_persistent_host().await?;
        }
        let saved = settings.update(|current| {
            current.remote.host_enabled = enabled;
            Ok(())
        });
        if let Err(error) = saved {
            if enabled {
                self.stop_persistent_host().await?;
            }
            return Err(error.into());
        }
        Ok(())
    }

    async fn start_persistent_host(&self) -> Result<(), HostPreferenceError> {
        self.enable_host().await?;
        #[cfg(target_os = "android")]
        if let Err(error) = android_host::set_demand(true) {
            self.disable_host().await?;
            return Err(error.into());
        }
        #[cfg(target_os = "android")]
        self.persistent_host.send_replace(true);
        Ok(())
    }

    async fn stop_persistent_host(&self) -> Result<(), HostPreferenceError> {
        self.disable_host().await?;
        #[cfg(target_os = "android")]
        {
            self.persistent_host.send_replace(false);
            android_host::set_demand(false)?;
        }
        Ok(())
    }

    pub(crate) async fn enable_host(&self) -> Result<RemoteRuntimeSnapshot, RemoteError> {
        self.backend.enable_host().await
    }

    pub(crate) async fn disable_host(&self) -> Result<RemoteRuntimeSnapshot, RemoteError> {
        self.backend.disable_host().await
    }

    pub(crate) async fn set_connectivity_mode(
        &self,
        mode: ConnectivityMode,
    ) -> Result<RemoteRuntimeSnapshot, RemoteError> {
        #[cfg(target_os = "android")]
        let _transition = self.host_transition.lock().await;
        let before_gen = self
            .backend
            .snapshot()
            .map(|snap| snap.client_generation)
            .ok();
        let updated = self.backend.set_connectivity_mode(mode).await?;
        if before_gen.is_some_and(|prev| prev != updated.client_generation) {
            self.sessions
                .disconnect_all_sessions(self.backend.as_ref(), "connectivity-mode-changed")
                .await;
        }
        Ok(updated)
    }

    pub(crate) async fn set_custom_relay(
        &self,
        url: CustomRelayUrl,
    ) -> Result<RemoteRuntimeSnapshot, RemoteError> {
        #[cfg(target_os = "android")]
        let _transition = self.host_transition.lock().await;
        let before_gen = self
            .backend
            .snapshot()
            .map(|snap| snap.client_generation)
            .ok();
        let updated = self.backend.set_custom_relay(url).await?;
        if before_gen.is_some_and(|prev| prev != updated.client_generation) {
            self.sessions
                .disconnect_all_sessions(self.backend.as_ref(), "custom-relay-changed")
                .await;
        }
        Ok(updated)
    }

    pub(crate) async fn clear_custom_relay(&self) -> Result<RemoteRuntimeSnapshot, RemoteError> {
        #[cfg(target_os = "android")]
        let _transition = self.host_transition.lock().await;
        let before_gen = self
            .backend
            .snapshot()
            .map(|snap| snap.client_generation)
            .ok();
        let updated = self.backend.clear_custom_relay().await?;
        if before_gen.is_some_and(|prev| prev != updated.client_generation) {
            self.sessions
                .disconnect_all_sessions(self.backend.as_ref(), "custom-relay-cleared")
                .await;
        }
        Ok(updated)
    }

    pub(crate) async fn begin_pairing(&self) -> Result<PairingStartResult, PairingError> {
        self.backend.begin_pairing().await
    }

    pub(crate) async fn join_pairing(
        &self,
        raw_invitation: &str,
    ) -> Result<PairingAttemptSnapshot, PairingError> {
        self.backend.join_pairing(raw_invitation).await
    }

    pub(crate) async fn confirm_pairing(
        &self,
        attempt_id: &str,
    ) -> Result<PairingAttemptSnapshot, PairingError> {
        self.backend.confirm_pairing(attempt_id).await
    }

    pub(crate) async fn cancel_pairing(
        &self,
        attempt_id: &str,
    ) -> Result<PairingAttemptSnapshot, PairingError> {
        self.backend.cancel_pairing(attempt_id).await
    }

    pub(crate) async fn reject_pairing_mismatch(
        &self,
        attempt_id: &str,
    ) -> Result<PairingAttemptSnapshot, PairingError> {
        self.backend.reject_pairing_mismatch(attempt_id).await
    }

    pub(crate) async fn complete_pending_pairing(
        &self,
        attempt_id: &str,
    ) -> Result<PairingAttemptSnapshot, PairingError> {
        self.backend.complete_pending_pairing(attempt_id).await
    }

    #[cfg_attr(not(test), allow(dead_code))]
    pub(crate) async fn cleanup_stale_pending_pairing_on_startup(
        &self,
    ) -> Result<bool, PairingError> {
        self.backend
            .cleanup_stale_pending_pairing_on_startup()
            .await
    }

    pub(crate) async fn set_grant(
        &self,
        peer_id: &PeerId,
        server_id: ServerId,
        level: GrantLevel,
    ) -> Result<TrustState, RemoteError> {
        self.backend.set_grant(peer_id, server_id, level).await
    }

    pub(crate) async fn revoke_peer(&self, peer_id: &PeerId) -> Result<TrustState, RemoteError> {
        let updated = self.backend.revoke_peer(peer_id).await?;
        self.sessions
            .disconnect_peer_sessions(self.backend.as_ref(), peer_id, "peer-revoked")
            .await;
        Ok(updated)
    }

    pub(crate) async fn set_peer_addresses(
        &self,
        peer_id: PeerId,
        raw_addrs: Vec<String>,
    ) -> Result<PairedPeerRecord, RemoteError> {
        if raw_addrs.len() > MAX_PEER_ADDRS {
            return Err(RemoteError::Trust(TrustStoreError::Validation(
                TrustValidationError::TooManyPeerAddresses {
                    max: MAX_PEER_ADDRS,
                },
            )));
        }
        let mut parsed_addrs = Vec::with_capacity(raw_addrs.len());
        for raw in raw_addrs {
            let trimmed = raw.trim();
            if trimmed.is_empty() {
                return Err(RemoteError::Trust(TrustStoreError::Validation(
                    TrustValidationError::InvalidPeerAddress,
                )));
            }
            let addr: SocketAddr = trimmed.parse().map_err(|_| {
                RemoteError::Trust(TrustStoreError::Validation(
                    TrustValidationError::InvalidPeerAddress,
                ))
            })?;
            if addr.port() == 0 || addr.ip().is_unspecified() || addr.ip().is_multicast() {
                return Err(RemoteError::Trust(TrustStoreError::Validation(
                    TrustValidationError::InvalidPeerAddress,
                )));
            }
            parsed_addrs.push(addr);
        }
        self.backend
            .set_peer_manual_addrs(&peer_id, parsed_addrs)
            .await
    }

    pub(crate) async fn set_peer_display_name(
        &self,
        peer_id: PeerId,
        display_name: Option<String>,
    ) -> Result<PairedPeerRecord, RemoteError> {
        self.backend
            .set_peer_display_name(&peer_id, display_name)
            .await
    }

    #[cfg_attr(not(test), allow(dead_code))]
    pub(crate) fn set_peer_dial_hints(
        &self,
        peer_id: PeerId,
        addrs: Vec<SocketAddr>,
    ) -> Result<(), RemoteError> {
        self.backend.set_peer_dial_hints(peer_id, addrs)
    }

    pub(crate) fn ensure_control_event_bridge<R: Runtime>(&self, app: &tauri::AppHandle<R>) {
        self.sessions
            .set_event_sink(Arc::new(AppControlEventSink { app: app.clone() }));
    }

    pub(crate) async fn connect_peer(
        &self,
        peer_id: PeerId,
    ) -> Result<RemoteConnectOutcome, RemoteControlError> {
        self.sessions.connect_peer(&self.backend, peer_id).await
    }

    pub(crate) async fn disconnect_peer(
        &self,
        session_id: SessionId,
    ) -> Result<(), RemoteControlError> {
        self.sessions
            .disconnect_peer(self.backend.as_ref(), session_id)
            .await
    }

    pub(crate) async fn list_remote_servers(
        &self,
        session_id: SessionId,
        cursor: Option<CatalogCursor>,
        limit: Option<u16>,
    ) -> Result<(PeerId, ServersPage), RemoteControlError> {
        self.sessions
            .list_remote_servers(session_id, cursor, limit)
            .await
    }

    pub(crate) async fn subscribe_remote(
        &self,
        session_id: SessionId,
        server_id: ServerId,
        kind: RemoteSubscriptionKind,
    ) -> Result<RemoteSubscribeOutcome, RemoteControlError> {
        self.sessions
            .subscribe_remote(session_id, server_id, kind)
            .await
    }

    pub(crate) async fn unsubscribe_remote(
        &self,
        session_id: SessionId,
        subscription_id: SubscriptionId,
    ) -> Result<(), RemoteControlError> {
        self.sessions
            .unsubscribe_remote(session_id, subscription_id)
            .await
    }

    pub(crate) async fn run_remote_action(
        &self,
        session_id: SessionId,
        server_id: ServerId,
        operation_id: OperationId,
        action: MutationAction,
    ) -> Result<(PeerId, OperationSnapshot), RemoteControlError> {
        self.sessions
            .run_remote_action(session_id, server_id, operation_id, action)
            .await
    }

    pub(crate) async fn get_remote_operation(
        &self,
        session_id: SessionId,
        operation_id: OperationId,
    ) -> Result<(PeerId, OperationSnapshot), RemoteControlError> {
        self.sessions
            .get_remote_operation(session_id, operation_id)
            .await
    }

    pub(crate) async fn list_local_audit(
        &self,
        cursor: Option<AuditCursor>,
        limit: Option<u16>,
    ) -> Result<AuditPage, AuditError> {
        let Some(audit_log) = self.audit_log.clone() else {
            return Ok(AuditPage {
                entries: Vec::new(),
                next_cursor: None,
                total_retained: 0,
            });
        };
        tokio::task::spawn_blocking(move || audit_log.list_entries(cursor, limit))
            .await
            .map_err(|_| AuditError::LockPoisoned)?
    }

    pub(crate) async fn list_unresolved_operations(
        &self,
    ) -> Result<Vec<OperationSnapshot>, OperationError> {
        let Some(ops) = self.operations.clone() else {
            return Ok(Vec::new());
        };
        tokio::task::spawn_blocking(move || ops.list_unresolved_operations())
            .await
            .map_err(|_| OperationError::LockPoisoned)?
    }

    pub(crate) async fn reconcile_unresolved_operation(
        &self,
        peer_id: PeerId,
        operation_id: OperationId,
        resolution: ReconciliationResolution,
    ) -> Result<OperationSnapshot, OperationError> {
        let Some(ops) = self.operations.clone() else {
            return Err(OperationError::Unavailable);
        };
        let audit_log = self.audit_log.clone();
        tokio::task::spawn_blocking(move || {
            let snapshot =
                ops.reconcile_unresolved_operation(&peer_id, &operation_id, resolution)?;
            if let Some(audit_log) = audit_log {
                if !Arc::ptr_eq(ops.audit(), &audit_log) {
                    let outcome = match snapshot.status {
                        OperationStatus::Succeeded => AuditOutcome::Succeeded,
                        OperationStatus::Failed { .. } => AuditOutcome::Failed,
                        OperationStatus::Partial { .. } => AuditOutcome::Partial,
                        OperationStatus::Cancelled => AuditOutcome::Cancelled,
                        OperationStatus::Pending => AuditOutcome::Accepted,
                        OperationStatus::Denied => AuditOutcome::Denied,
                        OperationStatus::Uncertain => AuditOutcome::Uncertain,
                    };
                    audit_log.record(AuditRecordInput {
                        peer_id: snapshot.peer_id.clone(),
                        server_id: Some(snapshot.server_id.clone()),
                        operation_id: Some(snapshot.operation_id.clone()),
                        action_category: snapshot.action_category,
                        outcome,
                    })?;
                }
            }
            Ok(snapshot)
        })
        .await
        .map_err(|_| OperationError::LockPoisoned)?
    }

    /// Starts the background pairing update bridge once per `AppRemoteManager` instance.
    pub(crate) fn ensure_pairing_event_bridge<R: Runtime>(&self, app: &tauri::AppHandle<R>) {
        if self
            .bridge_started
            .compare_exchange(false, true, Ordering::SeqCst, Ordering::SeqCst)
            .is_err()
        {
            return;
        }

        let cleanup_backend = self.backend.clone();
        let cleanup_cancel = self.bridge_cancel.clone();
        tokio::spawn(async move {
            if cleanup_cancel.is_cancelled() {
                return;
            }
            let _ = cleanup_backend
                .cleanup_stale_pending_pairing_on_startup()
                .await;
        });

        let mut rx = self.backend.subscribe_pairing();
        let backend = self.backend.clone();
        let cancel = self.bridge_cancel.clone();
        let app_handle = app.clone();
        let pending_ack_retries: Arc<std::sync::Mutex<HashSet<String>>> =
            Arc::new(std::sync::Mutex::new(HashSet::new()));

        tokio::spawn(async move {
            loop {
                let changed = tokio::select! {
                    biased;
                    _ = cancel.cancelled() => return,
                    res = rx.changed() => res,
                };
                if changed.is_err() {
                    return;
                }
                let maybe_snapshot = rx.borrow_and_update().clone();
                let Some(snapshot) = maybe_snapshot else {
                    continue;
                };

                crate::app::events::remote_pairing_changed(&app_handle, &snapshot);

                if snapshot.role == PairingRole::Joiner
                    && matches!(snapshot.state, PairingAttemptState::PendingAck { .. })
                {
                    let should_spawn = match pending_ack_retries.lock() {
                        Ok(mut active) => active.insert(snapshot.attempt_id.clone()),
                        Err(_) => false,
                    };
                    if should_spawn {
                        let retry_backend = backend.clone();
                        let retry_cancel = cancel.clone();
                        let retry_set = Arc::clone(&pending_ack_retries);
                        let attempt_id = snapshot.attempt_id.clone();
                        tokio::spawn(async move {
                            struct RetryGuard {
                                set: Arc<std::sync::Mutex<HashSet<String>>>,
                                attempt_id: String,
                            }
                            impl Drop for RetryGuard {
                                fn drop(&mut self) {
                                    if let Ok(mut guard) = self.set.lock() {
                                        guard.remove(&self.attempt_id);
                                    }
                                }
                            }
                            let _guard = RetryGuard {
                                set: retry_set,
                                attempt_id: attempt_id.clone(),
                            };

                            for delay_ms in [250u64, 750u64] {
                                tokio::select! {
                                    biased;
                                    _ = retry_cancel.cancelled() => return,
                                    _ = tokio::time::sleep(Duration::from_millis(delay_ms)) => {}
                                }
                                let still_pending_ack = matches!(
                                    retry_backend.pairing_attempt(&attempt_id),
                                    Ok(snap)
                                        if snap.role == PairingRole::Joiner
                                            && matches!(
                                                snap.state,
                                                PairingAttemptState::PendingAck { .. }
                                            )
                                );
                                if !still_pending_ack {
                                    return;
                                }
                                let _ = tokio::select! {
                                    biased;
                                    _ = retry_cancel.cancelled() => return,
                                    res = retry_backend.complete_pending_pairing(&attempt_id) => res,
                                };
                                let still_pending_ack = matches!(
                                    retry_backend.pairing_attempt(&attempt_id),
                                    Ok(snap)
                                        if snap.role == PairingRole::Joiner
                                            && matches!(
                                                snap.state,
                                                PairingAttemptState::PendingAck { .. }
                                            )
                                );
                                if !still_pending_ack {
                                    return;
                                }
                            }
                        });
                    }
                }

                if matches!(
                    snapshot.state,
                    PairingAttemptState::Expired
                        | PairingAttemptState::Cancelled
                        | PairingAttemptState::Failed { .. }
                ) && !backend.has_active_pairing_attempts().unwrap_or(true)
                {
                    let _ = backend.set_pairing_admission(false).await;
                }
            }
        });
    }

    #[allow(dead_code)]
    pub(crate) async fn shutdown(&self) -> Result<(), RemoteError> {
        self.sessions.shutdown_sync();
        self.bridge_cancel.cancel();
        self.backend.shutdown().await
    }
}

struct AppControlEventSink<R: Runtime> {
    app: tauri::AppHandle<R>,
}

impl<R: Runtime> RemoteEventSink for AppControlEventSink<R> {
    fn on_connection_changed(&self, notice: RemoteConnectionNotice) {
        crate::app::events::remote_connection_changed(&self.app, notice);
    }

    fn on_stream_event(&self, notice: RemoteStreamNotice) {
        crate::app::events::remote_stream_event(&self.app, notice);
    }
}

#[derive(Debug, thiserror::Error)]
pub(crate) enum HostPreferenceError {
    #[cfg(target_os = "android")]
    #[error("Android foreground hosting service unavailable")]
    ForegroundService(#[from] jni::errors::Error),
    #[error(transparent)]
    Remote(#[from] RemoteError),
    #[error(transparent)]
    Settings(#[from] ingot_settings::SettingsError),
}

struct InitialConnectivity {
    mode: ConnectivityMode,
    relay: Option<CustomRelayUrl>,
    host_enabled: bool,
}

/// Restores persisted remote connectivity preferences, failing closed to `LanOnly` when
/// `settings.json` is unreadable/corrupt or a saved custom relay URL fails validation.
fn load_initial_connectivity(settings: &ingot_settings::SettingsRepository) -> InitialConnectivity {
    let disabled = InitialConnectivity {
        mode: ConnectivityMode::LanOnly,
        relay: None,
        host_enabled: false,
    };
    let Ok(loaded) = settings.load() else {
        return disabled;
    };
    let saved_relay = match loaded.remote.custom_relay_url {
        Some(raw) => match CustomRelayUrl::parse(&raw) {
            Ok(parsed) => Some(parsed),
            Err(_) => {
                // Never fall back from a malformed saved custom relay to the default relay.
                return disabled;
            }
        },
        None => None,
    };
    let mode = match loaded.remote.connectivity_mode {
        ingot_settings::RemoteConnectivityPreference::LanOnly => ConnectivityMode::LanOnly,
        ingot_settings::RemoteConnectivityPreference::Internet => ConnectivityMode::Internet,
    };
    InitialConnectivity {
        mode,
        relay: saved_relay,
        host_enabled: loaded.remote.host_enabled,
    }
}

pub(crate) fn persist_remote_preferences(
    settings: &ingot_settings::SettingsRepository,
    snapshot: &RemoteRuntimeSnapshot,
) -> Result<(), ingot_settings::SettingsError> {
    let connectivity_mode = match snapshot.requested_mode {
        ConnectivityMode::LanOnly => ingot_settings::RemoteConnectivityPreference::LanOnly,
        ConnectivityMode::Internet => ingot_settings::RemoteConnectivityPreference::Internet,
    };
    let custom_relay_url = snapshot
        .custom_relay_url
        .as_ref()
        .map(|url| url.as_str().to_owned());
    settings.update(|current| {
        current.remote.connectivity_mode = connectivity_mode;
        current.remote.custom_relay_url = custom_relay_url;
        Ok(())
    })
}

/// Builds the application's remote manager without performing any network,
/// write, or OS credential vault I/O.
pub(crate) fn build_remote_manager(
    paths: &AppPaths,
    settings: &ingot_settings::SettingsRepository,
    server_configs: Arc<MetadataRepository<ServerConfig>>,
    servers: ServerProcessManager,
    supervisor: ServerSupervisorManager,
    server_lifecycle: Arc<ServerLifecycleService>,
    stream_hub: Arc<HostStreamHub>,
) -> AppRemoteManager {
    let initial = load_initial_connectivity(settings);
    let trust_paths =
        RemoteTrustPaths::new(paths.remote_trust_file(), paths.remote_deny_journal_file());
    let trust_store = TrustStore::new(trust_paths);
    let vault = IdentityVaultAdapter::new_remote_default(OsIdentitySecretStore);
    let coordinator = Arc::new(RemoteTrustCoordinator::new(
        vault,
        IrohIdentityKeyProvider,
        trust_store,
    ));
    let policy = ConnectivityPolicy::default();
    let transport = Arc::new(IrohTransport::new(policy.clone()));
    let catalog = Arc::new(AppHostCatalogAdapter::new(
        server_configs.clone(),
        servers,
        supervisor,
    ));
    let operation_store = Arc::new(OperationStore::new_default(paths.remote_operations_file()));
    let audit_log = Arc::new(AuditLog::new_default(paths.remote_audit_file()));
    let executor = Arc::new(AppHostMutationAdapter::new(
        server_configs.clone(),
        server_lifecycle,
    ));
    let supported_actions: Arc<dyn Fn(&ServerId) -> SupportedActions + Send + Sync> = {
        let repo = server_configs;
        Arc::new(move |server_id: &ServerId| {
            let Ok(configs) = repo.load() else {
                return SupportedActions::empty();
            };
            let Some(config) = configs.iter().find(|entry| entry.id == server_id.as_str()) else {
                return SupportedActions::empty();
            };
            supported_actions_for_config(config)
        })
    };

    let base_manager = RemoteManager::new(coordinator, transport, policy)
        .with_initial_connectivity(initial.mode, initial.relay);
    let operation_coordinator = Arc::new(OperationCoordinator::new(
        operation_store,
        Arc::clone(&audit_log),
        base_manager.policy_source(),
        base_manager.host_enabled_probe(),
        supported_actions,
        executor,
    ));
    let manager = base_manager.with_host_catalog_hub_and_operations(
        catalog,
        stream_hub,
        operation_coordinator.clone(),
    );
    AppRemoteManager::from_manager_with_services(
        manager,
        Some(audit_log),
        Some(operation_coordinator),
        Some(paths.remote_client_tickets_file()),
    )
}
