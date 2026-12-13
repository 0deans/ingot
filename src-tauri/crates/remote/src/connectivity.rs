use std::fmt;
use std::time::Duration;

use serde::{Deserialize, Serialize};

use crate::protocol::{
    DEFAULT_CONNECT_TIMEOUT, DEFAULT_HANDSHAKE_TIMEOUT, DEFAULT_SHUTDOWN_TIMEOUT,
    MAX_CONNECTED_PEERS, MAX_PENDING_HANDSHAKES,
};
use crate::relay::{CustomRelayUrl, RelayPolicy};

/// Network connectivity mode requested or effective for remote endpoints.
///
/// Ordered from strictest to broadest (`LanOnly < Internet`).
#[derive(
    Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash, Default, Serialize, Deserialize,
)]
#[serde(rename_all = "camelCase")]
pub enum ConnectivityMode {
    /// Local / loopback / LAN-only mode with relays, public lookup, and portmapper disabled.
    #[default]
    LanOnly,
    /// Internet access requires a locally configured relay unless public relays are enabled.
    Internet,
}

impl ConnectivityMode {
    /// Returns `true` when `self` imposes a strictly tighter network boundary than `other`.
    pub const fn is_stricter_than(self, other: Self) -> bool {
        (self as u8) < (other as u8)
    }
}

impl fmt::Display for ConnectivityMode {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        let label = match self {
            Self::LanOnly => "lanOnly",
            Self::Internet => "internet",
        };
        formatter.write_str(label)
    }
}

/// Bind scope enforced when [`ConnectivityMode::LanOnly`] is active.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub enum LanBindScope {
    /// Restrict sockets strictly to loopback (`127.0.0.1:0`).
    #[default]
    LoopbackOnly,
    /// Bind local LAN interfaces (with fallback to loopback when no LAN interface is present).
    LocalInterfaces,
}

/// Platform and policy gates governing remote transport binding and session limits.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ConnectivityPolicy {
    pub internet_enabled: bool,
    pub custom_relay_enabled: bool,
    pub lan_scope: LanBindScope,
    pub android_hosting_enabled: bool,
    pub max_connected_peers: usize,
    pub max_pending_handshakes: usize,
    pub handshake_timeout: Duration,
    pub connect_timeout: Duration,
    pub shutdown_timeout: Duration,
}

impl Default for ConnectivityPolicy {
    fn default() -> Self {
        Self {
            internet_enabled: true,
            custom_relay_enabled: true,
            lan_scope: LanBindScope::LocalInterfaces,
            android_hosting_enabled: true,
            max_connected_peers: MAX_CONNECTED_PEERS,
            max_pending_handshakes: MAX_PENDING_HANDSHAKES,
            handshake_timeout: DEFAULT_HANDSHAKE_TIMEOUT,
            connect_timeout: DEFAULT_CONNECT_TIMEOUT,
            shutdown_timeout: DEFAULT_SHUTDOWN_TIMEOUT,
        }
    }
}

impl ConnectivityPolicy {
    /// Returns a deterministic loopback-only policy for isolated unit and integration tests.
    pub fn loopback_only() -> Self {
        Self {
            internet_enabled: false,
            lan_scope: LanBindScope::LoopbackOnly,
            ..Self::default()
        }
    }
    /// Checks whether inbound hosting is permitted under `mode` without a custom relay.
    pub fn validate_host_mode(&self, mode: ConnectivityMode) -> Result<(), HostUnavailableReason> {
        self.validate_host_connectivity(mode, None).map(|_| ())
    }

    /// Checks whether outbound dialing or transport use is permitted under `mode` without a
    /// custom relay.
    pub fn validate_client_mode(
        &self,
        mode: ConnectivityMode,
    ) -> Result<(), HostUnavailableReason> {
        self.validate_client_connectivity(mode, None).map(|_| ())
    }

    /// Resolves the effective [`RelayPolicy`] for inbound hosting under `mode` and an
    /// optional locally configured [`CustomRelayUrl`].
    pub fn validate_host_connectivity(
        &self,
        mode: ConnectivityMode,
        custom_relay: Option<&CustomRelayUrl>,
    ) -> Result<RelayPolicy, HostUnavailableReason> {
        if cfg!(target_os = "android") && !self.android_hosting_enabled {
            return Err(HostUnavailableReason::UnsupportedPlatform);
        }
        self.validate_client_connectivity(mode, custom_relay)
    }

    /// Resolves the effective [`RelayPolicy`] for outbound dialing or transport binding under
    /// `mode` and an optional locally configured [`CustomRelayUrl`].
    pub fn validate_client_connectivity(
        &self,
        mode: ConnectivityMode,
        custom_relay: Option<&CustomRelayUrl>,
    ) -> Result<RelayPolicy, HostUnavailableReason> {
        match mode {
            ConnectivityMode::LanOnly => Ok(RelayPolicy::Disabled),
            ConnectivityMode::Internet => match custom_relay {
                Some(relay_url) => {
                    if !self.custom_relay_enabled {
                        return Err(HostUnavailableReason::ConnectivityModeGated { mode });
                    }
                    Ok(RelayPolicy::CustomOnly(relay_url.clone()))
                }
                None => {
                    if !self.internet_enabled {
                        return Err(HostUnavailableReason::ConnectivityModeGated { mode });
                    }
                    Ok(RelayPolicy::PublicInternet)
                }
            },
        }
    }

    /// Returns `true` when `ConnectivityMode::Internet` can currently be used given the
    /// configured custom relay (if any) and platform gates.
    pub fn is_internet_available(&self, custom_relay: Option<&CustomRelayUrl>) -> bool {
        self.validate_client_connectivity(ConnectivityMode::Internet, custom_relay)
            .is_ok()
    }
}

/// Typed reason explaining why remote hosting cannot start or remain active.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", tag = "code")]
pub enum HostUnavailableReason {
    ConnectivityModeGated { mode: ConnectivityMode },
    UnsupportedPlatform,
    VaultLocked,
    VaultUnavailable,
    MissingIdentityWithExistingTrust,
    IdentityKeyMismatch,
    TrustStoreCorruptOrUnavailable,
    InboundAccessHalted,
    EndpointBindFailed,
}

impl fmt::Display for HostUnavailableReason {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::ConnectivityModeGated { mode } => {
                write!(
                    formatter,
                    "connectivity mode '{mode}' is gated on this build"
                )
            }
            Self::UnsupportedPlatform => {
                formatter.write_str("remote hosting is not yet supported on this platform")
            }
            Self::VaultLocked => {
                formatter.write_str("OS credential vault is locked or inaccessible")
            }
            Self::VaultUnavailable => formatter.write_str("OS credential vault operation failed"),
            Self::MissingIdentityWithExistingTrust => formatter.write_str(
                "local device key is missing while paired trust exists; explicit reset required",
            ),
            Self::IdentityKeyMismatch => formatter.write_str(
                "stored local device key does not match persisted trust; explicit reset required",
            ),
            Self::TrustStoreCorruptOrUnavailable => {
                formatter.write_str("remote trust store is corrupt or unreadable")
            }
            Self::InboundAccessHalted => formatter
                .write_str("inbound access halted due to unpersisted revocation; restart required"),
            Self::EndpointBindFailed => formatter.write_str("failed to bind remote endpoint"),
        }
    }
}

/// Observable lifecycle state of inbound remote control hosting.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", tag = "status", content = "reason")]
pub enum HostState {
    #[default]
    Disabled,
    Starting,
    Listening,
    Unavailable(HostUnavailableReason),
}

impl HostState {
    pub const fn is_listening(self) -> bool {
        matches!(self, Self::Listening)
    }

    pub const fn is_disabled(self) -> bool {
        matches!(self, Self::Disabled)
    }
}
