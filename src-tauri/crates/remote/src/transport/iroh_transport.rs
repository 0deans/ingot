mod internet;

use self::internet::{InternetEndpoints, Lease, Role};
use std::net::{IpAddr, Ipv4Addr, Ipv6Addr, SocketAddr, SocketAddrV6};
use std::sync::Arc;
use std::time::Duration;

use iroh::address_lookup::MemoryLookup;
use iroh::endpoint::{
    presets, BindOpts, Connection, Incoming, PortmapperConfig, RecvStream, SendStream,
};
use iroh::{
    Endpoint, EndpointAddr, EndpointId, NetReportConfig, RelayMap, RelayMode, RelayUrl, SecretKey,
    TransportAddr, Watcher,
};

use crate::connectivity::{ConnectivityMode, ConnectivityPolicy, LanBindScope};
use crate::identity::{endpoint_id_to_peer_id, DeviceSeed};
use crate::ids::PeerId;
use crate::lan::{
    enumerate_local_lan_interfaces, enumerate_local_lan_ips, filter_addrs_for_scope,
    is_addr_allowed_for_scope, is_addr_on_active_lan, is_lan_or_loopback_ip,
};
use crate::relay::{CustomRelayUrl, RelayPolicy, DEFAULT_RELAY_URL};
use crate::transport::{
    BoxFuture, ConnectionPathKind, HostRelayStatus, IncomingConnection, PeerDialTarget,
    PendingIncoming, RemoteBiStream, RemoteClientEndpoint, RemoteConnection, RemoteHostEndpoint,
    RemoteSendStream, RemoteTransport, TransportError,
};

/// Real `iroh = "=1.7.0"` transport implementation enforcing [`ConnectivityPolicy`].
#[derive(Debug, Clone)]
pub struct IrohTransport {
    policy: ConnectivityPolicy,
    default_relay_override: Option<RelayUrl>,
    internet: Arc<InternetEndpoints>,
}

impl IrohTransport {
    pub fn new(policy: ConnectivityPolicy) -> Self {
        Self {
            policy,
            default_relay_override: None,
            internet: Arc::default(),
        }
    }

    pub fn loopback() -> Self {
        Self::new(ConnectivityPolicy::loopback_only())
    }

    pub fn with_default_relay_url(mut self, relay_url: CustomRelayUrl) -> Self {
        self.default_relay_override = Some(relay_url.to_iroh_relay_url());
        self
    }

    fn resolve_default_relay_url(&self) -> Result<RelayUrl, TransportError> {
        if let Some(ref override_url) = self.default_relay_override {
            return Ok(override_url.clone());
        }
        default_relay_url()
    }

    fn build_endpoint_builder(
        &self,
        seed: &DeviceSeed,
        mode: ConnectivityMode,
        relay_policy: &RelayPolicy,
        memory_lookup: Option<MemoryLookup>,
    ) -> Result<iroh::endpoint::Builder, TransportError> {
        let validated_policy = self
            .policy
            .validate_client_connectivity(mode, relay_policy.custom_relay_url())
            .map_err(|_| TransportError::ModeGated(mode))?;
        if &validated_policy != relay_policy {
            return Err(TransportError::ModeGated(mode));
        }

        let secret_key = SecretKey::from_bytes(seed.as_bytes());
        let mut builder = Endpoint::builder(presets::Minimal)
            .secret_key(secret_key)
            .alpns(Vec::new())
            .portmapper_config(PortmapperConfig::Disabled);

        match (mode, relay_policy) {
            (ConnectivityMode::LanOnly, RelayPolicy::Disabled) => {
                builder = builder
                    .net_report_config(NetReportConfig::minimal())
                    .relay_mode(RelayMode::Disabled)
                    .clear_address_lookup();
                if let Some(lookup) = memory_lookup {
                    builder = builder.address_lookup(lookup);
                }
                builder = builder.clear_ip_transports();
                builder = match self.policy.lan_scope {
                    LanBindScope::LoopbackOnly => builder
                        .bind_addr(SocketAddr::from((Ipv4Addr::LOCALHOST, 0)))
                        .map_err(|err| TransportError::InvalidBindAddr(err.to_string()))?,
                    LanBindScope::LocalInterfaces => bind_local_lan_interfaces(builder)?,
                };
            }
            (ConnectivityMode::Internet, RelayPolicy::CustomOnly(custom_url)) => {
                // Custom-only mode uses strictly the user-configured HTTPS relay and keeps
                // public N0 address lookup/discovery disabled so no public relays are contacted.
                builder = builder
                    .net_report_config(NetReportConfig::default())
                    .relay_mode(RelayMode::Custom(RelayMap::from(
                        custom_url.to_iroh_relay_url(),
                    )))
                    .clear_address_lookup();
                if let Some(lookup) = memory_lookup {
                    builder = builder.address_lookup(lookup);
                }
            }
            (ConnectivityMode::Internet, RelayPolicy::PublicInternet) => {
                let default_url = self.resolve_default_relay_url()?;
                // Default Internet mode uses Ingot's self-hosted HTTPS relay without contacting
                // public n0 relays or public n0 address lookup.
                builder = builder
                    .net_report_config(NetReportConfig::default())
                    .relay_mode(RelayMode::Custom(RelayMap::from(default_url)))
                    .clear_address_lookup();
                if let Some(lookup) = memory_lookup {
                    builder = builder.address_lookup(lookup);
                }
            }
            _ => {
                return Err(TransportError::ModeGated(mode));
            }
        }

        Ok(builder)
    }

    async fn bind_role(
        &self,
        seed: &DeviceSeed,
        mode: ConnectivityMode,
        relay_policy: &RelayPolicy,
        role: Role,
        alpns: Vec<Vec<u8>>,
    ) -> Result<BoundEndpoint, TransportError> {
        let lookup = MemoryLookup::new();
        let default_relay = self.resolve_default_relay_url()?;
        let memory_lookup =
            (mode == ConnectivityMode::Internet || role == Role::Client).then(|| lookup.clone());
        let builder = self.build_endpoint_builder(seed, mode, relay_policy, memory_lookup)?;
        let bind = bind_verified(
            builder,
            mode,
            relay_policy,
            self.policy.lan_scope,
            &default_relay,
        );
        if mode == ConnectivityMode::LanOnly {
            let endpoint = bind.await?;
            if role == Role::Host {
                endpoint.set_alpns(alpns);
            }
            return Ok(BoundEndpoint {
                endpoint,
                lookup,
                lease: None,
            });
        }

        let id = SecretKey::from_bytes(seed.as_bytes()).public();
        let relay = relay_policy
            .custom_relay_url()
            .map(CustomRelayUrl::to_iroh_relay_url)
            .unwrap_or_else(|| default_relay.clone());
        let registration = self.internet.get_or_bind(id, relay, lookup, bind).await?;
        let endpoint = registration.endpoint.clone();
        let lookup = registration.lookup.clone();
        let hosting = role == Role::Host;
        let lease = Lease::acquire(registration, role)?;
        if hosting {
            lease.set_alpns(alpns);
        }
        Ok(BoundEndpoint {
            endpoint,
            lookup,
            lease: Some(Arc::new(lease)),
        })
    }

    async fn bind_host_internal(
        &self,
        seed: &DeviceSeed,
        mode: ConnectivityMode,
        relay_policy: &RelayPolicy,
        alpns: Vec<Vec<u8>>,
    ) -> Result<IrohHostEndpoint, TransportError> {
        self.policy
            .validate_host_connectivity(mode, relay_policy.custom_relay_url())
            .map_err(|reason| match reason {
                crate::connectivity::HostUnavailableReason::UnsupportedPlatform => {
                    TransportError::UnsupportedPlatform
                }
                _ => TransportError::ModeGated(mode),
            })?;

        let BoundEndpoint {
            endpoint, lease, ..
        } = self
            .bind_role(seed, mode, relay_policy, Role::Host, alpns)
            .await?;
        let local_peer_id = endpoint_id_to_peer_id(endpoint.id())
            .map_err(|err| TransportError::BindFailed(err.to_string()))?;
        Ok(IrohHostEndpoint {
            endpoint,
            lease,
            local_peer_id,
            mode,
            lan_scope: self.policy.lan_scope,
        })
    }

    async fn bind_client_internal(
        &self,
        seed: &DeviceSeed,
        mode: ConnectivityMode,
        relay_policy: &RelayPolicy,
    ) -> Result<IrohClientEndpoint, TransportError> {
        let BoundEndpoint {
            endpoint,
            lookup,
            lease,
        } = self
            .bind_role(seed, mode, relay_policy, Role::Client, Vec::new())
            .await?;
        let expected_default_relay = self.resolve_default_relay_url()?;

        let local_peer_id = endpoint_id_to_peer_id(endpoint.id())
            .map_err(|err| TransportError::BindFailed(err.to_string()))?;
        Ok(IrohClientEndpoint {
            endpoint,
            lease,
            lookup,
            local_peer_id,
            mode,
            lan_scope: self.policy.lan_scope,
            relay_policy: relay_policy.clone(),
            default_relay_url: expected_default_relay,
        })
    }
}

impl Default for IrohTransport {
    fn default() -> Self {
        Self::new(ConnectivityPolicy::default())
    }
}

impl RemoteTransport for IrohTransport {
    type Host = IrohHostEndpoint;
    type Client = IrohClientEndpoint;

    fn bind_host(
        &self,
        seed: &DeviceSeed,
        mode: ConnectivityMode,
        alpns: Vec<Vec<u8>>,
    ) -> BoxFuture<'_, Result<Self::Host, TransportError>> {
        let this = self.clone();
        let seed = seed.clone();
        Box::pin(async move {
            let relay_policy = this.policy.validate_host_connectivity(mode, None).map_err(
                |reason| match reason {
                    crate::connectivity::HostUnavailableReason::UnsupportedPlatform => {
                        TransportError::UnsupportedPlatform
                    }
                    _ => TransportError::ModeGated(mode),
                },
            )?;
            this.bind_host_internal(&seed, mode, &relay_policy, alpns)
                .await
        })
    }

    fn bind_client(
        &self,
        seed: &DeviceSeed,
        mode: ConnectivityMode,
    ) -> BoxFuture<'_, Result<Self::Client, TransportError>> {
        let this = self.clone();
        let seed = seed.clone();
        Box::pin(async move {
            let relay_policy = this
                .policy
                .validate_client_connectivity(mode, None)
                .map_err(|_| TransportError::ModeGated(mode))?;
            this.bind_client_internal(&seed, mode, &relay_policy).await
        })
    }

    fn bind_host_with_relay(
        &self,
        seed: &DeviceSeed,
        mode: ConnectivityMode,
        relay_policy: &RelayPolicy,
        alpns: Vec<Vec<u8>>,
    ) -> BoxFuture<'_, Result<Self::Host, TransportError>> {
        let this = self.clone();
        let seed = seed.clone();
        let relay_policy = relay_policy.clone();
        Box::pin(async move {
            this.bind_host_internal(&seed, mode, &relay_policy, alpns)
                .await
        })
    }

    fn bind_client_with_relay(
        &self,
        seed: &DeviceSeed,
        mode: ConnectivityMode,
        relay_policy: &RelayPolicy,
    ) -> BoxFuture<'_, Result<Self::Client, TransportError>> {
        let this = self.clone();
        let seed = seed.clone();
        let relay_policy = relay_policy.clone();
        Box::pin(async move { this.bind_client_internal(&seed, mode, &relay_policy).await })
    }
}

struct BoundEndpoint {
    endpoint: Endpoint,
    lookup: MemoryLookup,
    lease: Option<Arc<Lease>>,
}

async fn bind_verified(
    builder: iroh::endpoint::Builder,
    mode: ConnectivityMode,
    relay_policy: &RelayPolicy,
    scope: LanBindScope,
    default_relay: &RelayUrl,
) -> Result<Endpoint, TransportError> {
    let endpoint = builder
        .bind()
        .await
        .map_err(|err| TransportError::BindFailed(err.to_string()))?;
    if let Err(error) =
        verify_endpoint_isolation(&endpoint, mode, relay_policy, scope, default_relay)
    {
        endpoint.close().await;
        return Err(error);
    }
    Ok(endpoint)
}

async fn close_role(endpoint: &Endpoint, lease: Option<&Lease>, timeout: Duration) {
    if let Some(lease) = lease {
        if lease.release().is_none() {
            return;
        }
    }
    if tokio::time::timeout(timeout, endpoint.close())
        .await
        .is_err()
    {
        eprintln!("[Remote] Endpoint shutdown exceeded its drain timeout");
    }
}

fn verify_endpoint_isolation(
    endpoint: &Endpoint,
    mode: ConnectivityMode,
    relay_policy: &RelayPolicy,
    lan_scope: LanBindScope,
    expected_default_relay: &RelayUrl,
) -> Result<(), TransportError> {
    let relay_urls: Vec<RelayUrl> = endpoint.addr().relay_urls().cloned().collect();
    match (mode, relay_policy) {
        (ConnectivityMode::LanOnly, RelayPolicy::Disabled) => {
            if !relay_urls.is_empty() {
                return Err(TransportError::OfflineIsolationFailed(
                    "relay URL configured in LanOnly mode",
                ));
            }
            let sockets = endpoint.bound_sockets();
            if sockets.is_empty() {
                return Err(TransportError::OfflineIsolationFailed(
                    "endpoint bound with no local sockets",
                ));
            }
            if lan_scope == LanBindScope::LoopbackOnly
                && sockets.iter().any(|addr| !addr.ip().is_loopback())
            {
                return Err(TransportError::OfflineIsolationFailed(
                    "non-loopback socket bound under LoopbackOnly scope",
                ));
            }
            if lan_scope == LanBindScope::LocalInterfaces
                && filter_addrs_for_scope(&sockets, LanBindScope::LocalInterfaces).len()
                    != sockets.len()
            {
                return Err(TransportError::OfflineIsolationFailed(
                    "disallowed non-LAN socket bound under LocalInterfaces scope",
                ));
            }
        }
        (ConnectivityMode::Internet, RelayPolicy::CustomOnly(custom_url)) => {
            verify_single_relay_isolation(
                endpoint,
                &relay_urls,
                &custom_url.to_iroh_relay_url(),
                "unexpected relay URL configured in custom-only mode",
                "unexpected home relay status URL in custom-only mode",
            )?;
        }
        (ConnectivityMode::Internet, RelayPolicy::PublicInternet) => {
            verify_single_relay_isolation(
                endpoint,
                &relay_urls,
                expected_default_relay,
                "unexpected relay URL configured in default relay mode",
                "unexpected home relay status URL in default relay mode",
            )?;
        }
        _ => return Err(TransportError::ModeGated(mode)),
    }
    Ok(())
}

fn default_relay_url() -> Result<RelayUrl, TransportError> {
    CustomRelayUrl::parse(DEFAULT_RELAY_URL)
        .map(|url| url.to_iroh_relay_url())
        .map_err(|err| TransportError::InvalidBindAddr(err.to_string()))
}

fn verify_single_relay_isolation(
    endpoint: &Endpoint,
    relay_urls: &[RelayUrl],
    expected: &RelayUrl,
    relay_url_err: &'static str,
    status_err: &'static str,
) -> Result<(), TransportError> {
    // `Endpoint::addr().relay_urls()` is populated only once the endpoint connects to a home
    // relay; any present URL or home-relay status entry must match `expected` (never n0 relays).
    if relay_urls.iter().any(|url| url != expected) {
        return Err(TransportError::OfflineIsolationFailed(relay_url_err));
    }
    if endpoint
        .home_relay_status()
        .get()
        .iter()
        .any(|status| status.url() != expected)
    {
        return Err(TransportError::OfflineIsolationFailed(status_err));
    }
    if endpoint.bound_sockets().is_empty() {
        return Err(TransportError::OfflineIsolationFailed(
            "endpoint bound with no local sockets",
        ));
    }
    Ok(())
}

/// Real `iroh` inbound listener endpoint.
#[derive(Debug, Clone)]
pub struct IrohHostEndpoint {
    endpoint: Endpoint,
    lease: Option<Arc<Lease>>,
    local_peer_id: PeerId,
    mode: ConnectivityMode,
    lan_scope: LanBindScope,
}

impl IrohHostEndpoint {
    pub fn endpoint(&self) -> &Endpoint {
        &self.endpoint
    }
}

impl RemoteHostEndpoint for IrohHostEndpoint {
    fn local_peer_id(&self) -> &PeerId {
        &self.local_peer_id
    }

    fn direct_addrs(&self) -> Vec<SocketAddr> {
        if self.mode == ConnectivityMode::LanOnly {
            let addrs = self.endpoint.bound_sockets();
            filter_addrs_for_scope(&addrs, self.lan_scope)
        } else {
            collect_internet_direct_addrs(&self.endpoint)
        }
    }

    fn relay_urls(&self) -> Vec<String> {
        self.endpoint
            .addr()
            .relay_urls()
            .map(ToString::to_string)
            .collect()
    }

    fn relay_status(&self) -> HostRelayStatus {
        let statuses = self.endpoint.home_relay_status().get();
        if statuses.iter().any(|relay| relay.is_connected()) {
            return HostRelayStatus::Connected;
        }
        if statuses
            .iter()
            .any(|relay| relay.auth_denied_reason().is_some() || relay.is_protocol_incompatible())
        {
            return HostRelayStatus::Rejected;
        }
        HostRelayStatus::Offline
    }

    fn wait_online(&self, timeout: Duration) -> BoxFuture<'_, ()> {
        let endpoint = self.endpoint.clone();
        let mode = self.mode;
        Box::pin(async move {
            if mode == ConnectivityMode::Internet {
                let _ = tokio::time::timeout(timeout, endpoint.online()).await;
            }
        })
    }

    fn set_alpns(&self, alpns: Vec<Vec<u8>>) {
        if let Some(lease) = &self.lease {
            lease.set_alpns(alpns);
        } else {
            self.endpoint.set_alpns(alpns);
        }
    }

    fn accept(&self) -> BoxFuture<'_, Option<Box<dyn PendingIncoming>>> {
        Box::pin(async move {
            let incoming =
                Lease::while_open(self.lease.as_deref(), self.endpoint.accept()).await??;
            let boxed: Box<dyn PendingIncoming> = Box::new(IrohPendingIncoming {
                incoming,
                mode: self.mode,
                lan_scope: self.lan_scope,
            });
            Some(boxed)
        })
    }

    fn close(&self, timeout: Duration) -> BoxFuture<'_, ()> {
        Box::pin(close_role(&self.endpoint, self.lease.as_deref(), timeout))
    }
}

struct IrohPendingIncoming {
    incoming: Incoming,
    mode: ConnectivityMode,
    lan_scope: LanBindScope,
}

impl PendingIncoming for IrohPendingIncoming {
    fn finish_handshake(
        self: Box<Self>,
    ) -> BoxFuture<'static, Result<IncomingConnection, TransportError>> {
        Box::pin(async move {
            let conn = self
                .incoming
                .await
                .map_err(|err| TransportError::HandshakeFailed(err.to_string()))?;
            if self.mode == ConnectivityMode::LanOnly {
                enforce_lan_paths(&conn, self.lan_scope).await?;
            }
            let remote_peer_id = endpoint_id_to_peer_id(conn.remote_id())
                .map_err(|err| TransportError::HandshakeFailed(err.to_string()))?;
            let alpn = conn.alpn().to_vec();
            let connection: Arc<dyn RemoteConnection> = Arc::new(IrohConnection {
                conn,
                remote_peer_id: remote_peer_id.clone(),
                alpn: alpn.clone(),
            });
            Ok(IncomingConnection {
                remote_peer_id,
                alpn,
                connection,
            })
        })
    }

    fn refuse(self: Box<Self>) {
        self.incoming.refuse();
    }
}

async fn selected_paths_allowed(conn: &Connection, scope: LanBindScope) -> bool {
    let interfaces = match scope {
        LanBindScope::LoopbackOnly => Vec::new(),
        LanBindScope::LocalInterfaces => {
            let Ok(interfaces) = tokio::task::spawn_blocking(enumerate_local_lan_interfaces).await
            else {
                return false;
            };
            interfaces
        }
    };
    let mut found = false;
    for path in conn.paths().iter().filter(|path| path.is_selected()) {
        let TransportAddr::Ip(addr) = path.remote_addr() else {
            return false;
        };
        let allowed = match scope {
            LanBindScope::LoopbackOnly => is_addr_allowed_for_scope(*addr, scope),
            LanBindScope::LocalInterfaces => is_addr_on_active_lan(*addr, &interfaces),
        };
        if !allowed {
            return false;
        }
        found = true;
    }
    found
}

async fn enforce_lan_paths(conn: &Connection, scope: LanBindScope) -> Result<(), TransportError> {
    if !selected_paths_allowed(conn, scope).await {
        conn.close(1u32.into(), b"lan-peer-off-link");
        return Err(TransportError::HandshakeFailed(
            "connection has no approved LAN path".to_owned(),
        ));
    }

    // Holding a strong connection between checks would defeat iroh's close-on-drop.
    let weak = conn.weak_handle();
    tokio::spawn(async move {
        loop {
            tokio::time::sleep(Duration::from_secs(2)).await;
            let Some(connection) = weak.upgrade() else {
                break;
            };
            if connection.close_reason().is_some() {
                break;
            }
            if !selected_paths_allowed(&connection, scope).await {
                connection.close(1u32.into(), b"lan-path-became-off-link");
                break;
            }
        }
    });
    Ok(())
}
/// Real `iroh` outbound-only client endpoint.
#[derive(Debug, Clone)]
pub struct IrohClientEndpoint {
    endpoint: Endpoint,
    lease: Option<Arc<Lease>>,
    lookup: MemoryLookup,
    local_peer_id: PeerId,
    mode: ConnectivityMode,
    lan_scope: LanBindScope,
    relay_policy: RelayPolicy,
    default_relay_url: RelayUrl,
}

impl IrohClientEndpoint {
    pub fn endpoint(&self) -> &Endpoint {
        &self.endpoint
    }
}

impl RemoteClientEndpoint for IrohClientEndpoint {
    fn local_peer_id(&self) -> &PeerId {
        &self.local_peer_id
    }

    fn direct_addrs(&self) -> Vec<SocketAddr> {
        if self.mode == ConnectivityMode::LanOnly {
            let addrs = self.endpoint.bound_sockets();
            filter_addrs_for_scope(&addrs, self.lan_scope)
        } else {
            collect_internet_direct_addrs(&self.endpoint)
        }
    }

    fn relay_urls(&self) -> Vec<String> {
        self.endpoint
            .addr()
            .relay_urls()
            .map(ToString::to_string)
            .collect()
    }

    fn connect(
        &self,
        target: PeerDialTarget,
        alpn: Vec<u8>,
        timeout: Duration,
    ) -> BoxFuture<'_, Result<Arc<dyn RemoteConnection>, TransportError>> {
        let dial = async move {
            let direct_addrs = if self.mode == ConnectivityMode::LanOnly {
                let first = target.direct_addrs.first().ok_or_else(|| {
                    TransportError::ConnectFailed("no direct LAN address is available".to_owned())
                })?;
                let allowed = filter_addrs_for_scope(&target.direct_addrs, self.lan_scope);
                if allowed.is_empty() {
                    return Err(TransportError::DisallowedLanAddress(*first));
                }
                allowed
            } else {
                target.direct_addrs
            };

            let deadline = tokio::time::Instant::now() + timeout;
            if self.mode == ConnectivityMode::Internet {
                let online_budget = (timeout / 2).min(Duration::from_secs(4));
                let _ = tokio::time::timeout(online_budget, self.endpoint.online()).await;
            }

            let expected_id = peer_id_to_endpoint_id(&target.peer_id)?;
            let mut transport_addrs: Vec<TransportAddr> = direct_addrs
                .iter()
                .copied()
                .map(TransportAddr::Ip)
                .collect();
            match &self.relay_policy {
                RelayPolicy::CustomOnly(custom_url) => {
                    transport_addrs.push(TransportAddr::Relay(custom_url.to_iroh_relay_url()));
                }
                RelayPolicy::PublicInternet => {
                    transport_addrs.push(TransportAddr::Relay(self.default_relay_url.clone()));
                }
                RelayPolicy::Disabled => {}
            }
            let addr = EndpointAddr::from_parts(expected_id, transport_addrs);
            // `MemoryLookup::add_endpoint_info` merges addresses instead of replacing them,
            // so clear any previous entry to avoid keeping stale IPs across reconnects.
            let _ = self.lookup.remove_endpoint_info(expected_id);
            self.lookup.add_endpoint_info(addr.clone());

            let remaining = deadline.saturating_duration_since(tokio::time::Instant::now());
            let conn = tokio::time::timeout(remaining, self.endpoint.connect(addr, &alpn))
                .await
                .map_err(|_| TransportError::Timeout("iroh client connect"))?
                .map_err(|err| TransportError::ConnectFailed(err.to_string()))?;

            let actual_peer_id = endpoint_id_to_peer_id(conn.remote_id())
                .map_err(|err| TransportError::HandshakeFailed(err.to_string()))?;
            if actual_peer_id != target.peer_id {
                conn.close(1u32.into(), b"peer-id-mismatch");
                return Err(TransportError::PeerIdentityMismatch {
                    expected: target.peer_id,
                    actual: actual_peer_id,
                });
            }

            if self.mode == ConnectivityMode::LanOnly {
                enforce_lan_paths(&conn, self.lan_scope).await?;
            }

            let connection: Arc<dyn RemoteConnection> = Arc::new(IrohConnection {
                alpn: conn.alpn().to_vec(),
                conn,
                remote_peer_id: actual_peer_id,
            });
            Ok(connection)
        };
        Box::pin(async move {
            Lease::while_open(self.lease.as_deref(), dial)
                .await
                .ok_or(TransportError::StreamClosed)?
        })
    }

    fn close(&self, timeout: Duration) -> BoxFuture<'_, ()> {
        Box::pin(close_role(&self.endpoint, self.lease.as_deref(), timeout))
    }
}

struct IrohConnection {
    conn: Connection,
    remote_peer_id: PeerId,
    alpn: Vec<u8>,
}

fn known_close_reason(bytes: &[u8]) -> &'static str {
    const REASONS: &[&str] = &[
        "capacity-exceeded",
        "client-disconnected",
        "client-generation-retired",
        "custom-relay-changed",
        "custom-relay-cleared",
        "host-disabled",
        "inbound-halted",
        "invalid-framing",
        "invalid-stream-control",
        "lan-path-became-off-link",
        "lan-peer-off-link",
        "manager-shutdown",
        "mode-changed",
        "peer-id-mismatch",
        "peer-retired",
        "peer-revoked",
        "reachability-persist-failed",
        "session-retired",
        "too-many-peers",
        "trust-unavailable",
        "unknown-peer",
        "unsupported-alpn",
    ];
    REASONS
        .iter()
        .copied()
        .find(|reason| reason.as_bytes() == bytes)
        .unwrap_or("unspecified")
}

fn close_diagnostic(error: iroh::endpoint::ConnectionError) -> String {
    use iroh::endpoint::ConnectionError;

    match error {
        ConnectionError::ApplicationClosed(close) => {
            let reason = known_close_reason(&close.reason);
            format!(
                "Peer closed the connection (code {}, {reason})",
                close.error_code
            )
        }
        ConnectionError::ConnectionClosed(close) => {
            format!("Peer QUIC error ({})", close.error_code)
        }
        ConnectionError::TransportError(error) => format!("Local QUIC error ({})", error.code),
        ConnectionError::LocallyClosed => "Connection closed locally".to_owned(),
        ConnectionError::TimedOut => "Connection timed out".to_owned(),
        ConnectionError::Reset => "Connection reset by peer".to_owned(),
        ConnectionError::VersionMismatch => "QUIC version mismatch".to_owned(),
        ConnectionError::CidsExhausted => "QUIC connection IDs exhausted".to_owned(),
    }
}

#[test]
fn reports_close_code_without_echoing_untrusted_peer_text() {
    use iroh::endpoint::{ApplicationClose, ConnectionError};

    let diagnostic = |reason: &'static [u8]| {
        close_diagnostic(ConnectionError::ApplicationClosed(ApplicationClose {
            error_code: 42u32.into(),
            reason: reason.into(),
        }))
    };
    assert!(diagnostic(b"invalid-framing").contains("invalid-framing"));
    let untrusted = diagnostic(b"secret\nforged entry");
    assert!(untrusted.contains("42"));
    assert!(!untrusted.contains("secret"));
    assert_ne!(
        close_diagnostic(ConnectionError::TimedOut),
        close_diagnostic(ConnectionError::Reset)
    );
}

impl RemoteConnection for IrohConnection {
    fn remote_peer_id(&self) -> &PeerId {
        &self.remote_peer_id
    }

    fn alpn(&self) -> &[u8] {
        &self.alpn
    }

    fn path_kind(&self) -> ConnectionPathKind {
        let mut has_selected_relay = false;
        for path in self.conn.paths().iter() {
            if !path.is_selected() {
                continue;
            }
            if path.is_ip() && !path.is_relay() {
                return ConnectionPathKind::Direct;
            }
            if path.is_relay() {
                has_selected_relay = true;
            }
        }
        if has_selected_relay {
            ConnectionPathKind::Relay
        } else {
            ConnectionPathKind::Resolving
        }
    }

    fn remote_addrs(&self) -> Vec<SocketAddr> {
        let mut selected = Vec::new();
        let mut fallback = Vec::new();
        for path in self.conn.paths().iter() {
            if let TransportAddr::Ip(addr) = path.remote_addr() {
                if path.is_selected() {
                    if !selected.contains(addr) {
                        selected.push(*addr);
                    }
                } else if !fallback.contains(addr) {
                    fallback.push(*addr);
                }
            }
        }
        for addr in fallback {
            if !selected.contains(&addr) {
                selected.push(addr);
            }
        }
        selected
    }

    fn export_keying_material(
        &self,
        label: &[u8],
        context: &[u8],
        out: &mut [u8],
    ) -> Result<(), TransportError> {
        self.conn
            .export_keying_material(out, label, context)
            .map_err(|_| {
                TransportError::KeyingMaterialExportFailed(
                    "iroh TLS exporter unavailable or output length rejected".to_string(),
                )
            })
    }

    fn open_bi(&self) -> BoxFuture<'_, Result<RemoteBiStream, TransportError>> {
        Box::pin(async move {
            let (send, recv): (SendStream, RecvStream) = self
                .conn
                .open_bi()
                .await
                .map_err(|err| TransportError::StreamOpenFailed(err.to_string()))?;
            Ok(RemoteBiStream {
                send: Box::new(IrohSendStream(send)),
                recv: Box::new(recv),
            })
        })
    }

    fn accept_bi(&self) -> BoxFuture<'_, Result<RemoteBiStream, TransportError>> {
        Box::pin(async move {
            let (send, recv): (SendStream, RecvStream) = self
                .conn
                .accept_bi()
                .await
                .map_err(|err| TransportError::StreamAcceptFailed(err.to_string()))?;
            Ok(RemoteBiStream {
                send: Box::new(IrohSendStream(send)),
                recv: Box::new(recv),
            })
        })
    }

    fn close(&self, code: u32, reason: &[u8]) {
        self.conn.close(code.into(), reason);
    }

    fn closed(&self) -> BoxFuture<'_, ()> {
        Box::pin(async move {
            let _ = self.conn.closed().await;
        })
    }

    fn close_diagnostic(&self) -> Option<String> {
        self.conn.close_reason().map(close_diagnostic)
    }

    fn is_closed(&self) -> bool {
        self.conn.close_reason().is_some()
    }
}

struct IrohSendStream(SendStream);

impl tokio::io::AsyncWrite for IrohSendStream {
    fn poll_write(
        mut self: std::pin::Pin<&mut Self>,
        cx: &mut std::task::Context<'_>,
        buf: &[u8],
    ) -> std::task::Poll<Result<usize, std::io::Error>> {
        <SendStream as tokio::io::AsyncWrite>::poll_write(std::pin::Pin::new(&mut self.0), cx, buf)
    }

    fn poll_flush(
        mut self: std::pin::Pin<&mut Self>,
        cx: &mut std::task::Context<'_>,
    ) -> std::task::Poll<Result<(), std::io::Error>> {
        <SendStream as tokio::io::AsyncWrite>::poll_flush(std::pin::Pin::new(&mut self.0), cx)
    }

    fn poll_shutdown(
        mut self: std::pin::Pin<&mut Self>,
        cx: &mut std::task::Context<'_>,
    ) -> std::task::Poll<Result<(), std::io::Error>> {
        <SendStream as tokio::io::AsyncWrite>::poll_shutdown(std::pin::Pin::new(&mut self.0), cx)
    }
}

impl RemoteSendStream for IrohSendStream {
    fn finish(&mut self) -> Result<(), TransportError> {
        self.0.finish().map_err(|_| TransportError::StreamClosed)
    }
}

fn peer_id_to_endpoint_id(peer_id: &PeerId) -> Result<EndpointId, TransportError> {
    let mut bytes = [0u8; 32];
    let raw = peer_id.as_str().as_bytes();
    for (idx, slot) in bytes.iter_mut().enumerate() {
        let high = decode_hex_nibble(raw[idx * 2]).ok_or_else(|| {
            TransportError::ConnectFailed("peer ID contains invalid hex".to_string())
        })?;
        let low = decode_hex_nibble(raw[idx * 2 + 1]).ok_or_else(|| {
            TransportError::ConnectFailed("peer ID contains invalid hex".to_string())
        })?;
        *slot = (high << 4) | low;
    }
    EndpointId::from_bytes(&bytes)
        .map_err(|err| TransportError::ConnectFailed(format!("invalid endpoint ID: {err}")))
}

fn decode_hex_nibble(byte: u8) -> Option<u8> {
    match byte {
        b'0'..=b'9' => Some(byte - b'0'),
        b'a'..=b'f' => Some(byte - b'a' + 10),
        _ => None,
    }
}

fn bind_local_lan_interfaces(
    mut builder: iroh::endpoint::Builder,
) -> Result<iroh::endpoint::Builder, TransportError> {
    let interfaces = enumerate_local_lan_interfaces();
    if interfaces.is_empty() {
        return builder
            .bind_addr(SocketAddr::from((Ipv4Addr::LOCALHOST, 0)))
            .map_err(|err| TransportError::InvalidBindAddr(err.to_string()));
    }

    let mut v4_ifaces = Vec::new();
    let mut v6_ifaces = Vec::new();
    for iface in interfaces {
        match iface.ip {
            IpAddr::V4(_) => v4_ifaces.push(iface),
            IpAddr::V6(_) => v6_ifaces.push(iface),
        }
    }

    let has_v4 = !v4_ifaces.is_empty();

    // Note: iroh 1.7.0 `Builder::bind_addr_with_opts` rejects any call within an IP family once a
    // default-route transport for that family is already registered, so non-default interface
    // sockets must be added before the single primary default-route socket per family.
    if let Some((primary_v4, secondary_v4)) = v4_ifaces.split_first() {
        for iface in secondary_v4 {
            let prefix = if iface.prefix_len == 0 {
                24
            } else {
                iface.prefix_len
            };
            let opts = BindOpts::default()
                .set_prefix_len(prefix)
                .set_is_default_route(false)
                .set_is_required(false);
            builder = builder
                .bind_addr_with_opts(SocketAddr::from((iface.ip, 0)), opts)
                .map_err(|err| TransportError::InvalidBindAddr(err.to_string()))?;
        }
        let primary_opts = BindOpts::default()
            .set_is_default_route(true)
            .set_is_required(true);
        builder = builder
            .bind_addr_with_opts(SocketAddr::from((primary_v4.ip, 0)), primary_opts)
            .map_err(|err| TransportError::InvalidBindAddr(err.to_string()))?;
    }

    if let Some((primary_v6, secondary_v6)) = v6_ifaces.split_first() {
        for iface in secondary_v6 {
            let IpAddr::V6(v6) = iface.ip else {
                continue;
            };
            let prefix = if iface.prefix_len == 0 {
                64
            } else {
                iface.prefix_len
            };
            let addr = SocketAddr::V6(SocketAddrV6::new(v6, 0, 0, iface.scope_id));
            let opts = BindOpts::default()
                .set_prefix_len(prefix)
                .set_is_default_route(false)
                .set_is_required(false);
            builder = builder
                .bind_addr_with_opts(addr, opts)
                .map_err(|err| TransportError::InvalidBindAddr(err.to_string()))?;
        }
        if let IpAddr::V6(v6) = primary_v6.ip {
            let addr = SocketAddr::V6(SocketAddrV6::new(v6, 0, 0, primary_v6.scope_id));
            let primary_opts = BindOpts::default()
                .set_is_default_route(true)
                .set_is_required(!has_v4);
            builder = builder
                .bind_addr_with_opts(addr, primary_opts)
                .map_err(|err| TransportError::InvalidBindAddr(err.to_string()))?;
        }
    }

    Ok(builder)
}

fn is_link_local_ipv6(ip: IpAddr) -> bool {
    matches!(ip, IpAddr::V6(v6) if (v6.segments()[0] & 0xffc0) == 0xfe80)
}

fn collect_internet_direct_addrs(endpoint: &Endpoint) -> Vec<SocketAddr> {
    let mut addrs: Vec<SocketAddr> = endpoint
        .addr()
        .ip_addrs()
        .copied()
        .filter(|addr| {
            addr.port() != 0
                && !addr.ip().is_unspecified()
                && !addr.ip().is_multicast()
                && !addr.ip().is_loopback()
                && !is_link_local_ipv6(addr.ip())
        })
        .collect();
    let lan_ips = enumerate_local_lan_ips();
    let bound_sockets = endpoint.bound_sockets();
    for &bound in &bound_sockets {
        if bound.port() == 0 {
            continue;
        }
        if !bound.ip().is_unspecified() && !bound.ip().is_multicast() {
            if !bound.ip().is_loopback()
                && !is_link_local_ipv6(bound.ip())
                && !addrs.contains(&bound)
            {
                addrs.push(bound);
            }
            continue;
        }
        // Wildcard bind (`0.0.0.0:port` or `[::]:port`): expand to routable local IPs so callers
        // never emit unroutable unspecified or scope-stripped link-local IPv6 addresses.
        for &ip in &lan_ips {
            if is_link_local_ipv6(ip) {
                continue;
            }
            let matches_family = matches!(
                (bound, ip),
                (SocketAddr::V4(_), IpAddr::V4(_)) | (SocketAddr::V6(_), IpAddr::V6(_))
            );
            if matches_family {
                let candidate = SocketAddr::new(ip, bound.port());
                if !addrs.contains(&candidate) {
                    addrs.push(candidate);
                }
            }
        }
    }
    if addrs.is_empty() {
        for &bound in &bound_sockets {
            if bound.port() == 0 {
                continue;
            }
            let loopback = match bound {
                SocketAddr::V4(_) => SocketAddr::from((Ipv4Addr::LOCALHOST, bound.port())),
                SocketAddr::V6(_) => SocketAddr::from((Ipv6Addr::LOCALHOST, bound.port())),
            };
            if !addrs.contains(&loopback) {
                addrs.push(loopback);
            }
        }
    }
    // Prefer globally routable addresses (e.g. QAD observed IP) ahead of private LAN hints.
    addrs.sort_by_key(|addr| is_lan_or_loopback_ip(addr.ip()));
    addrs
}
