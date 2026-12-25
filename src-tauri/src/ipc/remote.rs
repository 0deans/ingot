//! Local TauRPC IPC surface for remote server control settings, pairing, and trust management.

#[path = "remote_control.rs"]
mod control;

pub use control::{
    RemoteAuditPage, RemoteConnectResult, RemoteConnectionChangedEvent, RemoteMutationAction,
    RemoteOperationResult, RemoteReconciliationResolution, RemoteServersPage, RemoteStreamEvent,
    RemoteSubscribeResult, RemoteSubscriptionKind, RemoteUnresolvedOperation,
};

use ingot_remote::{
    AuditCursor, CatalogCursor, ConnectivityMode, CustomRelayUrl, GrantLevel, HostState,
    HostUnavailableReason, LanBindScope, MutationAction, OperationId, PairedPeerRecord,
    PairingAttemptSnapshot, PairingAttemptState, PairingRole, PeerId, RelayPolicy, RemoteError,
    ServerId, SessionId, SubscriptionId, TrustState, TrustStoreError, MAX_AUDIT_PAGE_LIMIT,
    MAX_CATALOG_PAGE_LIMIT,
};
use serde::{Deserialize, Serialize};
use specta::Type;
use tauri::Runtime;

use crate::app::remote::AppRemoteManager;
use crate::ipc::ApiError;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub enum RemoteConnectivityMode {
    LanOnly,
    Internet,
}

impl From<ConnectivityMode> for RemoteConnectivityMode {
    fn from(mode: ConnectivityMode) -> Self {
        match mode {
            ConnectivityMode::LanOnly => Self::LanOnly,
            ConnectivityMode::Internet => Self::Internet,
        }
    }
}

impl From<RemoteConnectivityMode> for ConnectivityMode {
    fn from(mode: RemoteConnectivityMode) -> Self {
        match mode {
            RemoteConnectivityMode::LanOnly => Self::LanOnly,
            RemoteConnectivityMode::Internet => Self::Internet,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(tag = "code", rename_all = "camelCase")]
pub enum RemoteHostUnavailableReason {
    #[serde(rename_all = "camelCase")]
    ConnectivityModeGated {
        mode: RemoteConnectivityMode,
    },
    UnsupportedPlatform,
    VaultLocked,
    VaultUnavailable,
    MissingIdentityWithExistingTrust,
    IdentityKeyMismatch,
    TrustStoreCorruptOrUnavailable,
    InboundAccessHalted,
    EndpointBindFailed,
}

impl From<HostUnavailableReason> for RemoteHostUnavailableReason {
    fn from(reason: HostUnavailableReason) -> Self {
        match reason {
            HostUnavailableReason::ConnectivityModeGated { mode } => {
                Self::ConnectivityModeGated { mode: mode.into() }
            }
            HostUnavailableReason::UnsupportedPlatform => Self::UnsupportedPlatform,
            HostUnavailableReason::VaultLocked => Self::VaultLocked,
            HostUnavailableReason::VaultUnavailable => Self::VaultUnavailable,
            HostUnavailableReason::MissingIdentityWithExistingTrust => {
                Self::MissingIdentityWithExistingTrust
            }
            HostUnavailableReason::IdentityKeyMismatch => Self::IdentityKeyMismatch,
            HostUnavailableReason::TrustStoreCorruptOrUnavailable => {
                Self::TrustStoreCorruptOrUnavailable
            }
            HostUnavailableReason::InboundAccessHalted => Self::InboundAccessHalted,
            HostUnavailableReason::EndpointBindFailed => Self::EndpointBindFailed,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(tag = "status", content = "reason", rename_all = "camelCase")]
pub enum RemoteHostState {
    Disabled,
    Starting,
    Listening,
    Unavailable(RemoteHostUnavailableReason),
}

impl From<HostState> for RemoteHostState {
    fn from(state: HostState) -> Self {
        match state {
            HostState::Disabled => Self::Disabled,
            HostState::Starting => Self::Starting,
            HostState::Listening => Self::Listening,
            HostState::Unavailable(reason) => Self::Unavailable(reason.into()),
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub enum RemoteRelayPolicy {
    Disabled,
    CustomOnly,
    PublicInternet,
}

impl From<&RelayPolicy> for RemoteRelayPolicy {
    fn from(policy: &RelayPolicy) -> Self {
        match policy {
            RelayPolicy::Disabled => Self::Disabled,
            RelayPolicy::CustomOnly(_) => Self::CustomOnly,
            RelayPolicy::PublicInternet => Self::PublicInternet,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub enum RemoteLanBindScope {
    LoopbackOnly,
    LocalInterfaces,
}

impl From<LanBindScope> for RemoteLanBindScope {
    fn from(scope: LanBindScope) -> Self {
        match scope {
            LanBindScope::LoopbackOnly => Self::LoopbackOnly,
            LanBindScope::LocalInterfaces => Self::LocalInterfaces,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct RemoteSettings {
    pub host_state: RemoteHostState,
    pub host_enabled: bool,
    pub requested_mode: RemoteConnectivityMode,
    pub effective_mode: Option<RemoteConnectivityMode>,
    pub lan_scope: RemoteLanBindScope,
    pub lan_discovery_active: bool,
    pub local_listen_addresses: Vec<String>,
    pub custom_relay_url: Option<String>,
    pub relay_policy: RemoteRelayPolicy,
    pub local_peer_id: Option<String>,
    pub internet_supported: bool,
    pub public_internet_supported: bool,
    pub custom_relay_supported: bool,
    pub internet_gated_reason: Option<String>,
    pub hosting_supported: bool,
    pub active_inbound_sessions: u32,
    pub active_outbound_sessions: u32,
    pub pairing_active: bool,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub enum RemotePairingRole {
    Inviter,
    Joiner,
}

impl From<PairingRole> for RemotePairingRole {
    fn from(role: PairingRole) -> Self {
        match role {
            PairingRole::Inviter => Self::Inviter,
            PairingRole::Joiner => Self::Joiner,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(tag = "phase", rename_all = "camelCase")]
pub enum RemotePairingAttemptState {
    AwaitingJoiner,
    #[serde(rename_all = "camelCase")]
    Comparing {
        peer_id: String,
        sas_code: String,
        local_confirmed: bool,
        peer_confirmed: bool,
    },
    #[serde(rename_all = "camelCase")]
    PendingAck {
        peer_id: String,
        sas_code: String,
    },
    #[serde(rename_all = "camelCase")]
    Paired {
        peer_id: String,
    },
    Expired,
    Cancelled,
    #[serde(rename_all = "camelCase")]
    Failed {
        reason: String,
    },
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct RemotePairingAttempt {
    pub attempt_id: String,
    pub role: RemotePairingRole,
    pub state: RemotePairingAttemptState,
    pub expires_at_unix_ms: u64,
}

impl From<&PairingAttemptSnapshot> for RemotePairingAttempt {
    fn from(snapshot: &PairingAttemptSnapshot) -> Self {
        let state = match &snapshot.state {
            PairingAttemptState::AwaitingJoiner => RemotePairingAttemptState::AwaitingJoiner,
            PairingAttemptState::Comparing {
                peer_id,
                sas_code,
                local_confirmed,
                peer_confirmed,
            } => RemotePairingAttemptState::Comparing {
                peer_id: peer_id.to_string(),
                sas_code: sas_code.clone(),
                local_confirmed: *local_confirmed,
                peer_confirmed: *peer_confirmed,
            },
            PairingAttemptState::PendingAck { peer_id, sas_code } => {
                RemotePairingAttemptState::PendingAck {
                    peer_id: peer_id.to_string(),
                    sas_code: sas_code.clone(),
                }
            }
            PairingAttemptState::Paired { peer_id } => RemotePairingAttemptState::Paired {
                peer_id: peer_id.to_string(),
            },
            PairingAttemptState::Expired => RemotePairingAttemptState::Expired,
            PairingAttemptState::Cancelled => RemotePairingAttemptState::Cancelled,
            PairingAttemptState::Failed { reason } => RemotePairingAttemptState::Failed {
                reason: reason.clone(),
            },
        };
        Self {
            attempt_id: snapshot.attempt_id.clone(),
            role: snapshot.role.into(),
            state,
            expires_at_unix_ms: snapshot.expires_at_unix_ms,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct RemoteBeginPairingResult {
    pub attempt: RemotePairingAttempt,
    pub invitation: String,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub enum RemoteGrantLevel {
    None,
    View,
    Operate,
    Admin,
}

impl From<GrantLevel> for RemoteGrantLevel {
    fn from(level: GrantLevel) -> Self {
        match level {
            GrantLevel::None => Self::None,
            GrantLevel::View => Self::View,
            GrantLevel::Operate => Self::Operate,
            GrantLevel::Admin => Self::Admin,
        }
    }
}

impl From<RemoteGrantLevel> for GrantLevel {
    fn from(level: RemoteGrantLevel) -> Self {
        match level {
            RemoteGrantLevel::None => Self::None,
            RemoteGrantLevel::View => Self::View,
            RemoteGrantLevel::Operate => Self::Operate,
            RemoteGrantLevel::Admin => Self::Admin,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct RemoteServerGrant {
    pub server_id: String,
    pub level: RemoteGrantLevel,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct RemotePairedPeer {
    pub peer_id: String,
    pub display_name: Option<String>,
    pub paired_at_unix_ms: Option<u64>,
    pub last_contact_unix_ms: Option<u64>,
    pub grants: Vec<RemoteServerGrant>,
    pub last_known_addresses: Vec<String>,
    pub manual_addresses: Vec<String>,
}

fn paired_peer_to_dto(peer_id: PeerId, record: PairedPeerRecord) -> RemotePairedPeer {
    let grants = record
        .grants
        .into_iter()
        .map(|(server_id, level)| RemoteServerGrant {
            server_id: server_id.into(),
            level: level.into(),
        })
        .collect();
    RemotePairedPeer {
        peer_id: peer_id.into(),
        display_name: record.display_name,
        paired_at_unix_ms: record.paired_at_unix_ms,
        last_contact_unix_ms: record.last_contact_unix_ms,
        grants,
        last_known_addresses: record
            .last_known_addrs
            .into_iter()
            .map(|addr| addr.to_string())
            .collect(),
        manual_addresses: record
            .manual_addrs
            .into_iter()
            .map(|addr| addr.to_string())
            .collect(),
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct RemotePendingPairingSummary {
    pub attempt_id: String,
    pub peer_id: String,
    pub display_name: Option<String>,
    pub expires_at_unix_ms: u64,
    pub local_confirmed: bool,
    pub peer_acknowledged: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct RemoteTrustSummary {
    pub grant_revision: String,
    pub local_peer_id: Option<String>,
    pub peers: Vec<RemotePairedPeer>,
    pub pending_pairing: Option<RemotePendingPairingSummary>,
}

impl From<TrustState> for RemoteTrustSummary {
    fn from(state: TrustState) -> Self {
        let peers = state
            .peers
            .into_iter()
            .map(|(peer_id, record)| paired_peer_to_dto(peer_id, record))
            .collect();

        let pending_pairing = state
            .pending_pairing
            .map(|pending| RemotePendingPairingSummary {
                attempt_id: pending.attempt_id,
                peer_id: pending.peer_id.into(),
                display_name: pending.display_name,
                expires_at_unix_ms: pending.expires_at_unix_ms,
                local_confirmed: pending.local_confirmed,
                peer_acknowledged: pending.peer_acknowledged,
            });

        Self {
            grant_revision: state.grant_revision.to_decimal_string(),
            local_peer_id: state.expected_local_peer_id.map(String::from),
            peers,
            pending_pairing,
        }
    }
}

fn validate_attempt_id_input(attempt_id: &str) -> Result<(), ApiError> {
    if attempt_id.trim().is_empty()
        || attempt_id
            .chars()
            .any(|ch| ch.is_control() || ch.is_whitespace() || ch == '\0')
    {
        return Err(ApiError::invalid_input(
            "Pairing attempt ID is missing or malformed",
        ));
    }
    Ok(())
}

async fn build_remote_settings(remote: &AppRemoteManager) -> Result<RemoteSettings, ApiError> {
    let snapshot = remote.snapshot().map_err(ApiError::from)?;
    let policy = remote.policy();

    let (local_peer_id, effective_host_state) = match remote.load_trust_state().await {
        Ok(outcome) => (
            outcome.state.expected_local_peer_id.map(String::from),
            snapshot.host_state,
        ),
        Err(RemoteError::HostUnavailable(reason)) => (None, HostState::Unavailable(reason)),
        Err(RemoteError::Trust(TrustStoreError::InboundAccessHalted)) => (
            None,
            HostState::Unavailable(HostUnavailableReason::InboundAccessHalted),
        ),
        Err(RemoteError::Trust(_)) => {
            let reason = match snapshot.host_state {
                HostState::Unavailable(existing) => existing,
                _ => HostUnavailableReason::TrustStoreCorruptOrUnavailable,
            };
            (None, HostState::Unavailable(reason))
        }
        Err(other) => return Err(ApiError::from(other)),
    };

    let internet_supported = policy.is_internet_available(snapshot.custom_relay_url.as_ref());
    let public_internet_supported = policy.internet_enabled;
    let custom_relay_supported = policy.custom_relay_enabled;
    let internet_gated_reason = if internet_supported {
        None
    } else if !custom_relay_supported && !public_internet_supported {
        Some("Internet mode is gated on this target.".to_owned())
    } else {
        Some(
            "Public relays remain gated until verified; configure a custom HTTPS relay URL to enable Internet mode."
                .to_owned(),
        )
    };
    let hosting_supported = policy.validate_host_mode(ConnectivityMode::LanOnly).is_ok();

    Ok(RemoteSettings {
        host_state: effective_host_state.into(),
        host_enabled: matches!(
            effective_host_state,
            HostState::Listening | HostState::Starting
        ),
        requested_mode: snapshot.requested_mode.into(),
        effective_mode: snapshot.effective_mode.map(Into::into),
        lan_scope: snapshot.lan_scope.into(),
        lan_discovery_active: snapshot.lan_discovery_active,
        local_listen_addresses: snapshot
            .local_listen_addrs
            .into_iter()
            .map(|addr| addr.to_string())
            .collect(),
        custom_relay_url: snapshot.custom_relay_url.map(|url| url.as_str().to_owned()),
        relay_policy: RemoteRelayPolicy::from(&snapshot.relay_policy),
        local_peer_id,
        internet_supported,
        public_internet_supported,
        custom_relay_supported,
        internet_gated_reason,
        hosting_supported,
        active_inbound_sessions: u32::try_from(snapshot.active_inbound_sessions)
            .unwrap_or(u32::MAX),
        active_outbound_sessions: u32::try_from(snapshot.active_outbound_sessions)
            .unwrap_or(u32::MAX),
        pairing_active: snapshot.pairing_active,
    })
}

#[taurpc::procedures(path = "remote")]
pub(super) trait RemoteApi {
    async fn get_remote_settings(
        app_handle: tauri::AppHandle<impl Runtime>,
    ) -> Result<RemoteSettings, ApiError>;

    async fn set_host_enabled(
        app_handle: tauri::AppHandle<impl Runtime>,
        enabled: bool,
    ) -> Result<RemoteSettings, ApiError>;

    async fn set_connectivity(
        app_handle: tauri::AppHandle<impl Runtime>,
        mode: RemoteConnectivityMode,
    ) -> Result<RemoteSettings, ApiError>;

    async fn set_custom_relay(
        app_handle: tauri::AppHandle<impl Runtime>,
        url: String,
    ) -> Result<RemoteSettings, ApiError>;

    async fn clear_custom_relay(
        app_handle: tauri::AppHandle<impl Runtime>,
    ) -> Result<RemoteSettings, ApiError>;

    async fn begin_pairing(
        app_handle: tauri::AppHandle<impl Runtime>,
    ) -> Result<RemoteBeginPairingResult, ApiError>;

    async fn join_pairing(
        app_handle: tauri::AppHandle<impl Runtime>,
        invitation: String,
    ) -> Result<RemotePairingAttempt, ApiError>;

    async fn confirm_pairing(
        app_handle: tauri::AppHandle<impl Runtime>,
        attempt_id: String,
    ) -> Result<RemotePairingAttempt, ApiError>;

    async fn cancel_pairing(
        app_handle: tauri::AppHandle<impl Runtime>,
        attempt_id: String,
    ) -> Result<RemotePairingAttempt, ApiError>;

    async fn reject_pairing_mismatch(
        app_handle: tauri::AppHandle<impl Runtime>,
        attempt_id: String,
    ) -> Result<RemotePairingAttempt, ApiError>;

    async fn complete_pending_pairing(
        app_handle: tauri::AppHandle<impl Runtime>,
        attempt_id: String,
    ) -> Result<RemotePairingAttempt, ApiError>;

    async fn list_peers(
        app_handle: tauri::AppHandle<impl Runtime>,
    ) -> Result<RemoteTrustSummary, ApiError>;

    async fn set_grant(
        app_handle: tauri::AppHandle<impl Runtime>,
        peer_id: String,
        server_id: String,
        level: RemoteGrantLevel,
    ) -> Result<RemoteTrustSummary, ApiError>;

    async fn revoke_peer(
        app_handle: tauri::AppHandle<impl Runtime>,
        peer_id: String,
    ) -> Result<RemoteTrustSummary, ApiError>;

    async fn set_peer_addresses(
        app_handle: tauri::AppHandle<impl Runtime>,
        peer_id: String,
        addresses: Vec<String>,
    ) -> Result<RemotePairedPeer, ApiError>;

    async fn set_peer_display_name(
        app_handle: tauri::AppHandle<impl Runtime>,
        peer_id: String,
        display_name: Option<String>,
    ) -> Result<RemotePairedPeer, ApiError>;

    async fn connect_peer(
        app_handle: tauri::AppHandle<impl Runtime>,
        peer_id: String,
    ) -> Result<RemoteConnectResult, ApiError>;

    async fn disconnect_peer(
        app_handle: tauri::AppHandle<impl Runtime>,
        session_id: String,
    ) -> Result<(), ApiError>;

    async fn list_remote_servers(
        app_handle: tauri::AppHandle<impl Runtime>,
        session_id: String,
        cursor: Option<String>,
        limit: Option<u16>,
    ) -> Result<RemoteServersPage, ApiError>;

    async fn subscribe_remote(
        app_handle: tauri::AppHandle<impl Runtime>,
        session_id: String,
        server_id: String,
        kind: RemoteSubscriptionKind,
    ) -> Result<RemoteSubscribeResult, ApiError>;

    async fn unsubscribe_remote(
        app_handle: tauri::AppHandle<impl Runtime>,
        session_id: String,
        subscription_id: String,
    ) -> Result<(), ApiError>;

    async fn run_remote_action(
        app_handle: tauri::AppHandle<impl Runtime>,
        session_id: String,
        server_id: String,
        operation_id: String,
        action: RemoteMutationAction,
    ) -> Result<RemoteOperationResult, ApiError>;

    async fn get_remote_operation(
        app_handle: tauri::AppHandle<impl Runtime>,
        session_id: String,
        operation_id: String,
    ) -> Result<RemoteOperationResult, ApiError>;

    async fn list_local_audit(
        app_handle: tauri::AppHandle<impl Runtime>,
        cursor: Option<String>,
        limit: Option<u16>,
    ) -> Result<RemoteAuditPage, ApiError>;

    async fn list_unresolved_operations(
        app_handle: tauri::AppHandle<impl Runtime>,
    ) -> Result<Vec<RemoteUnresolvedOperation>, ApiError>;

    async fn reconcile_unresolved_operation(
        app_handle: tauri::AppHandle<impl Runtime>,
        peer_id: String,
        operation_id: String,
        resolution: RemoteReconciliationResolution,
    ) -> Result<RemoteUnresolvedOperation, ApiError>;
}

#[derive(Clone)]
pub(super) struct RemoteApiImpl;

#[taurpc::resolvers]
impl RemoteApi for RemoteApiImpl {
    async fn get_remote_settings(
        self,
        app_handle: tauri::AppHandle<impl Runtime>,
    ) -> Result<RemoteSettings, ApiError> {
        let remote = &crate::app::state(&app_handle).remote;
        build_remote_settings(remote).await
    }

    async fn set_host_enabled(
        self,
        app_handle: tauri::AppHandle<impl Runtime>,
        enabled: bool,
    ) -> Result<RemoteSettings, ApiError> {
        use crate::app::remote::HostPreferenceError;

        let state = crate::app::state(&app_handle);
        state
            .remote
            .set_host_preference(&state.settings, enabled)
            .await
            .map_err(|error| match error {
                HostPreferenceError::Remote(error) => ApiError::from(error),
                HostPreferenceError::Settings(error) => ApiError::from(error),
                #[cfg(target_os = "android")]
                HostPreferenceError::ForegroundService(_) => {
                    ApiError::provider_unavailable(error.to_string())
                }
            })?;
        build_remote_settings(&state.remote).await
    }

    async fn set_connectivity(
        self,
        app_handle: tauri::AppHandle<impl Runtime>,
        mode: RemoteConnectivityMode,
    ) -> Result<RemoteSettings, ApiError> {
        let state = crate::app::state(&app_handle);
        let updated = state
            .remote
            .set_connectivity_mode(mode.into())
            .await
            .map_err(ApiError::from)?;
        crate::app::remote::persist_remote_preferences(&state.settings, &updated)
            .map_err(ApiError::from)?;
        build_remote_settings(&state.remote).await
    }

    async fn set_custom_relay(
        self,
        app_handle: tauri::AppHandle<impl Runtime>,
        url: String,
    ) -> Result<RemoteSettings, ApiError> {
        let validated_url = CustomRelayUrl::parse(&url).map_err(ApiError::from)?;
        let state = crate::app::state(&app_handle);
        let updated = state
            .remote
            .set_custom_relay(validated_url)
            .await
            .map_err(ApiError::from)?;
        crate::app::remote::persist_remote_preferences(&state.settings, &updated)
            .map_err(ApiError::from)?;
        build_remote_settings(&state.remote).await
    }

    async fn clear_custom_relay(
        self,
        app_handle: tauri::AppHandle<impl Runtime>,
    ) -> Result<RemoteSettings, ApiError> {
        let state = crate::app::state(&app_handle);
        let updated = state
            .remote
            .clear_custom_relay()
            .await
            .map_err(ApiError::from)?;
        crate::app::remote::persist_remote_preferences(&state.settings, &updated)
            .map_err(ApiError::from)?;
        build_remote_settings(&state.remote).await
    }

    async fn begin_pairing(
        self,
        app_handle: tauri::AppHandle<impl Runtime>,
    ) -> Result<RemoteBeginPairingResult, ApiError> {
        let remote = &crate::app::state(&app_handle).remote;
        remote.ensure_pairing_event_bridge(&app_handle);
        let started = remote.begin_pairing().await.map_err(ApiError::from)?;
        Ok(RemoteBeginPairingResult {
            attempt: RemotePairingAttempt::from(&started.snapshot),
            invitation: started.qr_payload.as_str().to_owned(),
        })
    }

    async fn join_pairing(
        self,
        app_handle: tauri::AppHandle<impl Runtime>,
        invitation: String,
    ) -> Result<RemotePairingAttempt, ApiError> {
        let remote = &crate::app::state(&app_handle).remote;
        remote.ensure_pairing_event_bridge(&app_handle);
        let snapshot = remote
            .join_pairing(&invitation)
            .await
            .map_err(ApiError::from)?;
        Ok(RemotePairingAttempt::from(&snapshot))
    }

    async fn confirm_pairing(
        self,
        app_handle: tauri::AppHandle<impl Runtime>,
        attempt_id: String,
    ) -> Result<RemotePairingAttempt, ApiError> {
        validate_attempt_id_input(&attempt_id)?;
        let remote = &crate::app::state(&app_handle).remote;
        remote.ensure_pairing_event_bridge(&app_handle);
        let snapshot = remote
            .confirm_pairing(&attempt_id)
            .await
            .map_err(ApiError::from)?;
        Ok(RemotePairingAttempt::from(&snapshot))
    }

    async fn cancel_pairing(
        self,
        app_handle: tauri::AppHandle<impl Runtime>,
        attempt_id: String,
    ) -> Result<RemotePairingAttempt, ApiError> {
        validate_attempt_id_input(&attempt_id)?;
        let remote = &crate::app::state(&app_handle).remote;
        remote.ensure_pairing_event_bridge(&app_handle);
        let snapshot = remote
            .cancel_pairing(&attempt_id)
            .await
            .map_err(ApiError::from)?;
        Ok(RemotePairingAttempt::from(&snapshot))
    }

    async fn reject_pairing_mismatch(
        self,
        app_handle: tauri::AppHandle<impl Runtime>,
        attempt_id: String,
    ) -> Result<RemotePairingAttempt, ApiError> {
        validate_attempt_id_input(&attempt_id)?;
        let remote = &crate::app::state(&app_handle).remote;
        remote.ensure_pairing_event_bridge(&app_handle);
        let snapshot = remote
            .reject_pairing_mismatch(&attempt_id)
            .await
            .map_err(ApiError::from)?;
        Ok(RemotePairingAttempt::from(&snapshot))
    }

    async fn complete_pending_pairing(
        self,
        app_handle: tauri::AppHandle<impl Runtime>,
        attempt_id: String,
    ) -> Result<RemotePairingAttempt, ApiError> {
        validate_attempt_id_input(&attempt_id)?;
        let remote = &crate::app::state(&app_handle).remote;
        remote.ensure_pairing_event_bridge(&app_handle);
        let snapshot = remote
            .complete_pending_pairing(&attempt_id)
            .await
            .map_err(ApiError::from)?;
        Ok(RemotePairingAttempt::from(&snapshot))
    }

    async fn list_peers(
        self,
        app_handle: tauri::AppHandle<impl Runtime>,
    ) -> Result<RemoteTrustSummary, ApiError> {
        let remote = &crate::app::state(&app_handle).remote;
        let outcome = remote.load_trust_state().await.map_err(ApiError::from)?;
        Ok(RemoteTrustSummary::from(outcome.state))
    }

    async fn set_grant(
        self,
        app_handle: tauri::AppHandle<impl Runtime>,
        peer_id: String,
        server_id: String,
        level: RemoteGrantLevel,
    ) -> Result<RemoteTrustSummary, ApiError> {
        let validated_peer =
            PeerId::new(peer_id).map_err(|err| ApiError::invalid_input(err.to_string()))?;
        let validated_server =
            ServerId::new(server_id).map_err(|err| ApiError::invalid_input(err.to_string()))?;
        let remote = &crate::app::state(&app_handle).remote;
        let updated = remote
            .set_grant(&validated_peer, validated_server, level.into())
            .await
            .map_err(ApiError::from)?;
        Ok(RemoteTrustSummary::from(updated))
    }

    async fn revoke_peer(
        self,
        app_handle: tauri::AppHandle<impl Runtime>,
        peer_id: String,
    ) -> Result<RemoteTrustSummary, ApiError> {
        let validated_peer =
            PeerId::new(peer_id).map_err(|err| ApiError::invalid_input(err.to_string()))?;
        let remote = &crate::app::state(&app_handle).remote;
        let updated = remote
            .revoke_peer(&validated_peer)
            .await
            .map_err(ApiError::from)?;
        Ok(RemoteTrustSummary::from(updated))
    }

    async fn set_peer_addresses(
        self,
        app_handle: tauri::AppHandle<impl Runtime>,
        peer_id: String,
        addresses: Vec<String>,
    ) -> Result<RemotePairedPeer, ApiError> {
        let validated_peer =
            PeerId::new(peer_id).map_err(|err| ApiError::invalid_input(err.to_string()))?;
        let remote = &crate::app::state(&app_handle).remote;
        let record = remote
            .set_peer_addresses(validated_peer.clone(), addresses)
            .await
            .map_err(ApiError::from)?;
        Ok(paired_peer_to_dto(validated_peer, record))
    }

    async fn set_peer_display_name(
        self,
        app_handle: tauri::AppHandle<impl Runtime>,
        peer_id: String,
        display_name: Option<String>,
    ) -> Result<RemotePairedPeer, ApiError> {
        let validated_peer =
            PeerId::new(peer_id).map_err(|err| ApiError::invalid_input(err.to_string()))?;
        let remote = &crate::app::state(&app_handle).remote;
        let record = remote
            .set_peer_display_name(validated_peer.clone(), display_name)
            .await
            .map_err(ApiError::from)?;
        Ok(paired_peer_to_dto(validated_peer, record))
    }

    async fn connect_peer(
        self,
        app_handle: tauri::AppHandle<impl Runtime>,
        peer_id: String,
    ) -> Result<RemoteConnectResult, ApiError> {
        let validated_peer =
            PeerId::new(peer_id).map_err(|err| ApiError::invalid_input(err.to_string()))?;
        let remote = &crate::app::state(&app_handle).remote;
        remote.ensure_control_event_bridge(&app_handle);
        let outcome = remote
            .connect_peer(validated_peer)
            .await
            .map_err(ApiError::from)?;
        Ok(RemoteConnectResult::from(outcome))
    }

    async fn disconnect_peer(
        self,
        app_handle: tauri::AppHandle<impl Runtime>,
        session_id: String,
    ) -> Result<(), ApiError> {
        let validated_session = SessionId::parse(&session_id)
            .map_err(|err| ApiError::invalid_input(err.to_string()))?;
        let remote = &crate::app::state(&app_handle).remote;
        remote.ensure_control_event_bridge(&app_handle);
        remote
            .disconnect_peer(validated_session)
            .await
            .map_err(ApiError::from)
    }

    async fn list_remote_servers(
        self,
        app_handle: tauri::AppHandle<impl Runtime>,
        session_id: String,
        cursor: Option<String>,
        limit: Option<u16>,
    ) -> Result<RemoteServersPage, ApiError> {
        let validated_session = SessionId::parse(&session_id)
            .map_err(|err| ApiError::invalid_input(err.to_string()))?;
        let validated_cursor = match cursor {
            Some(raw) => Some(
                CatalogCursor::try_from(raw)
                    .map_err(|err| ApiError::invalid_input(err.to_owned()))?,
            ),
            None => None,
        };
        if let Some(limit) = limit {
            if limit == 0 || limit > MAX_CATALOG_PAGE_LIMIT {
                return Err(ApiError::invalid_input(format!(
                    "limit must be between 1 and {MAX_CATALOG_PAGE_LIMIT}"
                )));
            }
        }
        let remote = &crate::app::state(&app_handle).remote;
        let (peer_id, page) = remote
            .list_remote_servers(validated_session, validated_cursor, limit)
            .await
            .map_err(ApiError::from)?;
        Ok(RemoteServersPage {
            session_id: validated_session.to_string(),
            peer_id: peer_id.into(),
            servers: page.servers.into_iter().map(Into::into).collect(),
            next_cursor: page.next_cursor.map(String::from),
            grant_revision: page.grant_revision.to_string(),
            authorized: true,
        })
    }

    async fn subscribe_remote(
        self,
        app_handle: tauri::AppHandle<impl Runtime>,
        session_id: String,
        server_id: String,
        kind: RemoteSubscriptionKind,
    ) -> Result<RemoteSubscribeResult, ApiError> {
        let validated_session = SessionId::parse(&session_id)
            .map_err(|err| ApiError::invalid_input(err.to_string()))?;
        let validated_server =
            ServerId::new(server_id).map_err(|err| ApiError::invalid_input(err.to_string()))?;
        let remote = &crate::app::state(&app_handle).remote;
        remote.ensure_control_event_bridge(&app_handle);
        let outcome = remote
            .subscribe_remote(validated_session, validated_server, kind.into())
            .await
            .map_err(ApiError::from)?;
        Ok(RemoteSubscribeResult::from(outcome))
    }

    async fn unsubscribe_remote(
        self,
        app_handle: tauri::AppHandle<impl Runtime>,
        session_id: String,
        subscription_id: String,
    ) -> Result<(), ApiError> {
        let validated_session = SessionId::parse(&session_id)
            .map_err(|err| ApiError::invalid_input(err.to_string()))?;
        let validated_sub = SubscriptionId::new(subscription_id)
            .map_err(|err| ApiError::invalid_input(err.to_owned()))?;
        let remote = &crate::app::state(&app_handle).remote;
        remote
            .unsubscribe_remote(validated_session, validated_sub)
            .await
            .map_err(ApiError::from)
    }

    async fn run_remote_action(
        self,
        app_handle: tauri::AppHandle<impl Runtime>,
        session_id: String,
        server_id: String,
        operation_id: String,
        action: RemoteMutationAction,
    ) -> Result<RemoteOperationResult, ApiError> {
        let validated_session = SessionId::parse(&session_id)
            .map_err(|err| ApiError::invalid_input(err.to_string()))?;
        let validated_server =
            ServerId::new(server_id).map_err(|err| ApiError::invalid_input(err.to_string()))?;
        let validated_operation = OperationId::new(operation_id)
            .map_err(|err| ApiError::invalid_input(err.to_string()))?;
        let validated_action = MutationAction::try_from(action)
            .map_err(|err| ApiError::invalid_input(err.to_string()))?;
        let remote = &crate::app::state(&app_handle).remote;
        remote.ensure_control_event_bridge(&app_handle);
        let (_peer_id, snapshot) = remote
            .run_remote_action(
                validated_session,
                validated_server,
                validated_operation,
                validated_action,
            )
            .await
            .map_err(ApiError::from)?;
        Ok(RemoteOperationResult::from_snapshot(
            validated_session.to_string(),
            snapshot,
        ))
    }

    async fn get_remote_operation(
        self,
        app_handle: tauri::AppHandle<impl Runtime>,
        session_id: String,
        operation_id: String,
    ) -> Result<RemoteOperationResult, ApiError> {
        let validated_session = SessionId::parse(&session_id)
            .map_err(|err| ApiError::invalid_input(err.to_string()))?;
        let validated_operation = OperationId::new(operation_id)
            .map_err(|err| ApiError::invalid_input(err.to_string()))?;
        let remote = &crate::app::state(&app_handle).remote;
        remote.ensure_control_event_bridge(&app_handle);
        let (_peer_id, snapshot) = remote
            .get_remote_operation(validated_session, validated_operation)
            .await
            .map_err(ApiError::from)?;
        Ok(RemoteOperationResult::from_snapshot(
            validated_session.to_string(),
            snapshot,
        ))
    }

    async fn list_local_audit(
        self,
        app_handle: tauri::AppHandle<impl Runtime>,
        cursor: Option<String>,
        limit: Option<u16>,
    ) -> Result<RemoteAuditPage, ApiError> {
        let validated_cursor = match cursor {
            Some(raw) => Some(
                AuditCursor::try_from(raw)
                    .map_err(|err| ApiError::invalid_input(err.to_string()))?,
            ),
            None => None,
        };
        if let Some(limit) = limit {
            if limit == 0 || limit > MAX_AUDIT_PAGE_LIMIT {
                return Err(ApiError::invalid_input(format!(
                    "limit must be between 1 and {MAX_AUDIT_PAGE_LIMIT}"
                )));
            }
        }
        let remote = &crate::app::state(&app_handle).remote;
        let page = remote
            .list_local_audit(validated_cursor, limit)
            .await
            .map_err(ApiError::from)?;
        Ok(RemoteAuditPage::from(page))
    }

    async fn list_unresolved_operations(
        self,
        app_handle: tauri::AppHandle<impl Runtime>,
    ) -> Result<Vec<RemoteUnresolvedOperation>, ApiError> {
        let remote = &crate::app::state(&app_handle).remote;
        let ops = remote
            .list_unresolved_operations()
            .await
            .map_err(ApiError::from)?;
        Ok(ops.into_iter().map(Into::into).collect())
    }

    async fn reconcile_unresolved_operation(
        self,
        app_handle: tauri::AppHandle<impl Runtime>,
        peer_id: String,
        operation_id: String,
        resolution: RemoteReconciliationResolution,
    ) -> Result<RemoteUnresolvedOperation, ApiError> {
        let validated_peer =
            PeerId::new(peer_id).map_err(|err| ApiError::invalid_input(err.to_string()))?;
        let validated_operation = OperationId::new(operation_id)
            .map_err(|err| ApiError::invalid_input(err.to_string()))?;
        let remote = &crate::app::state(&app_handle).remote;
        let updated = remote
            .reconcile_unresolved_operation(validated_peer, validated_operation, resolution.into())
            .await
            .map_err(ApiError::from)?;
        Ok(RemoteUnresolvedOperation::from(updated))
    }
}
