use std::collections::HashSet;
use std::net::{IpAddr, Ipv4Addr, SocketAddr};
use std::sync::Arc;
use std::time::Duration;

use serde::{Deserialize, Serialize};
use thiserror::Error;
use tokio::net::UdpSocket;
use tokio::task::{JoinHandle, JoinSet};
use tokio::time::Instant;

use crate::connectivity::{ConnectivityMode, LanBindScope};
use crate::ids::PeerId;
use crate::lan::{enumerate_local_lan_ips, filter_addrs_for_scope, is_addr_allowed_on_current_lan};
use crate::manager::CancelToken;

/// Link-local IPv4 multicast group used for Ingot LAN peer discovery.
pub const LAN_DISCOVERY_MULTICAST_ADDR: Ipv4Addr = Ipv4Addr::new(239, 255, 73, 71);

/// Default UDP port used for Ingot LAN peer discovery.
pub const LAN_DISCOVERY_PORT: u16 = 41937;

/// Discovery wire protocol version.
pub const LAN_DISCOVERY_PROTOCOL_VERSION: u8 = 1;

/// Strict upper bound on a single discovery UDP datagram payload.
pub const MAX_DISCOVERY_DATAGRAM_BYTES: usize = 512;

/// Maximum number of active QUIC listen ports announced in one response.
pub const MAX_DISCOVERY_LISTEN_PORTS: usize = 4;

/// Default bounded wait duration for a single LAN discovery probe.
pub const DEFAULT_DISCOVERY_PROBE_TIMEOUT: Duration = Duration::from_millis(1_000);

/// Operating mode for [`LanDiscoveryConfig`].
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum LanDiscoveryMode {
    /// Disable UDP LAN discovery responder and prober sockets.
    Disabled,
    /// Use link-local IPv4 multicast (`239.255.73.71:41937`, `IP_MULTICAST_TTL = 1`).
    Multicast,
    /// Use explicit unicast UDP endpoints for deterministic isolated tests.
    Unicast {
        responder_bind_addr: SocketAddr,
        probe_target_addr: SocketAddr,
        probe_bind_addr: SocketAddr,
    },
}

/// Configuration governing [`LanDiscoveryService`] responder and prober behavior.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct LanDiscoveryConfig {
    pub mode: LanDiscoveryMode,
    pub probe_timeout: Duration,
}

impl Default for LanDiscoveryConfig {
    fn default() -> Self {
        Self::disabled()
    }
}

impl LanDiscoveryConfig {
    pub fn disabled() -> Self {
        Self {
            mode: LanDiscoveryMode::Disabled,
            probe_timeout: DEFAULT_DISCOVERY_PROBE_TIMEOUT,
        }
    }

    pub fn multicast() -> Self {
        Self {
            mode: LanDiscoveryMode::Multicast,
            probe_timeout: DEFAULT_DISCOVERY_PROBE_TIMEOUT,
        }
    }

    pub fn unicast(responder_bind_addr: SocketAddr, probe_target_addr: SocketAddr) -> Self {
        let probe_bind_addr = match responder_bind_addr {
            SocketAddr::V4(_) => SocketAddr::from((Ipv4Addr::LOCALHOST, 0)),
            SocketAddr::V6(_) => SocketAddr::from((std::net::Ipv6Addr::LOCALHOST, 0)),
        };
        Self {
            mode: LanDiscoveryMode::Unicast {
                responder_bind_addr,
                probe_target_addr,
                probe_bind_addr,
            },
            probe_timeout: DEFAULT_DISCOVERY_PROBE_TIMEOUT,
        }
    }

    pub fn for_lan_scope(scope: LanBindScope) -> Self {
        match scope {
            LanBindScope::LoopbackOnly => Self::disabled(),
            LanBindScope::LocalInterfaces => Self::multicast(),
        }
    }
}

/// Bounded discovery datagrams carrying only protocol version, peer ID, and QUIC ports.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "type", rename_all = "camelCase", deny_unknown_fields)]
pub enum DiscoveryMessage {
    Probe {
        version: u8,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        target_peer_id: Option<PeerId>,
    },
    Announce {
        version: u8,
        peer_id: PeerId,
        listen_ports: Vec<u16>,
    },
}

impl DiscoveryMessage {
    pub fn encode(&self) -> Result<Vec<u8>, DiscoveryError> {
        self.validate()?;
        let bytes = serde_json::to_vec(self)?;
        if bytes.len() > MAX_DISCOVERY_DATAGRAM_BYTES {
            return Err(DiscoveryError::DatagramTooLarge {
                len: bytes.len(),
                max: MAX_DISCOVERY_DATAGRAM_BYTES,
            });
        }
        Ok(bytes)
    }

    pub fn decode(bytes: &[u8]) -> Result<Self, DiscoveryError> {
        if bytes.is_empty() {
            return Err(DiscoveryError::EmptyDatagram);
        }
        if bytes.len() > MAX_DISCOVERY_DATAGRAM_BYTES {
            return Err(DiscoveryError::DatagramTooLarge {
                len: bytes.len(),
                max: MAX_DISCOVERY_DATAGRAM_BYTES,
            });
        }
        let msg: Self = serde_json::from_slice(bytes)?;
        msg.validate()?;
        Ok(msg)
    }

    fn validate(&self) -> Result<(), DiscoveryError> {
        match self {
            Self::Probe { version, .. } => {
                if *version != LAN_DISCOVERY_PROTOCOL_VERSION {
                    return Err(DiscoveryError::UnsupportedVersion(*version));
                }
            }
            Self::Announce {
                version,
                listen_ports,
                ..
            } => {
                if *version != LAN_DISCOVERY_PROTOCOL_VERSION {
                    return Err(DiscoveryError::UnsupportedVersion(*version));
                }
                if listen_ports.is_empty() || listen_ports.len() > MAX_DISCOVERY_LISTEN_PORTS {
                    return Err(DiscoveryError::InvalidPortCount {
                        count: listen_ports.len(),
                        max: MAX_DISCOVERY_LISTEN_PORTS,
                    });
                }
                if listen_ports.contains(&0) {
                    return Err(DiscoveryError::ZeroListenPort);
                }
            }
        }
        Ok(())
    }
}

/// Errors returned by [`DiscoveryMessage`] validation or [`LanDiscoveryService`] sockets.
#[derive(Debug, Error)]
pub enum DiscoveryError {
    #[error("discovery datagram is empty")]
    EmptyDatagram,
    #[error("discovery datagram length {len} exceeds maximum {max} bytes")]
    DatagramTooLarge { len: usize, max: usize },
    #[error("unsupported discovery protocol version {0}")]
    UnsupportedVersion(u8),
    #[error("discovery announce port count {count} must be between 1 and {max}")]
    InvalidPortCount { count: usize, max: usize },
    #[error("discovery announce contains invalid zero port")]
    ZeroListenPort,
    #[error("discovery datagram JSON decode/encode error: {0}")]
    Json(#[from] serde_json::Error),
    #[error("discovery UDP socket I/O error: {0}")]
    Io(#[from] std::io::Error),
}

/// Pure-Tokio UDP LAN discovery responder handle and bounded prober.
pub struct LanDiscoveryService {
    local_addr: SocketAddr,
    cancel: CancelToken,
    task: Option<JoinHandle<()>>,
}

impl LanDiscoveryService {
    /// Starts the discovery responder when `mode == ConnectivityMode::LanOnly` and
    /// `config.mode != LanDiscoveryMode::Disabled`.
    pub async fn start_responder<F>(
        local_peer_id: PeerId,
        mode: ConnectivityMode,
        lan_scope: LanBindScope,
        config: &LanDiscoveryConfig,
        listen_addrs_provider: F,
    ) -> Result<Option<Self>, DiscoveryError>
    where
        F: Fn() -> Vec<SocketAddr> + Send + Sync + 'static,
    {
        if mode != ConnectivityMode::LanOnly {
            return Ok(None);
        }

        let socket = match &config.mode {
            LanDiscoveryMode::Disabled => return Ok(None),
            LanDiscoveryMode::Multicast => {
                if lan_scope == LanBindScope::LoopbackOnly {
                    return Ok(None);
                }
                bind_multicast_responder_socket().await?
            }
            LanDiscoveryMode::Unicast {
                responder_bind_addr,
                ..
            } => UdpSocket::bind(*responder_bind_addr).await?,
        };

        let local_addr = socket.local_addr()?;
        let cancel = CancelToken::new();
        let loop_cancel = cancel.clone();

        let task = tokio::spawn(async move {
            let mut buf = [0u8; MAX_DISCOVERY_DATAGRAM_BYTES + 1];
            loop {
                let recv = tokio::select! {
                    biased;
                    _ = loop_cancel.cancelled() => break,
                    res = socket.recv_from(&mut buf) => res,
                };
                let Ok((len, src_addr)) = recv else {
                    continue;
                };
                if len > MAX_DISCOVERY_DATAGRAM_BYTES
                    || !is_addr_allowed_on_current_lan(src_addr, lan_scope)
                {
                    continue;
                }
                let Ok(DiscoveryMessage::Probe { target_peer_id, .. }) =
                    DiscoveryMessage::decode(&buf[..len])
                else {
                    continue;
                };
                if target_peer_id
                    .as_ref()
                    .is_some_and(|target| target != &local_peer_id)
                {
                    continue;
                }

                let listen_addrs = filter_addrs_for_scope(&listen_addrs_provider(), lan_scope);
                let listen_ports = extract_unique_ports(&listen_addrs);
                if listen_ports.is_empty() {
                    continue;
                }

                let announce = DiscoveryMessage::Announce {
                    version: LAN_DISCOVERY_PROTOCOL_VERSION,
                    peer_id: local_peer_id.clone(),
                    listen_ports,
                };
                if let Ok(encoded) = announce.encode() {
                    let _ = socket.send_to(&encoded, src_addr).await;
                }
            }
        });

        Ok(Some(Self {
            local_addr,
            cancel,
            task: Some(task),
        }))
    }

    pub fn local_addr(&self) -> SocketAddr {
        self.local_addr
    }

    pub async fn shutdown(mut self, timeout: Duration) {
        self.cancel.cancel();
        if let Some(task) = self.task.take() {
            let abort_handle = task.abort_handle();
            if tokio::time::timeout(timeout, task).await.is_err() {
                abort_handle.abort();
            }
        }
    }

    /// Probes the local LAN (or configured unicast target) for `target_peer_id`, returning
    /// untrusted direct address hints filtered by `lan_scope`.
    pub async fn probe_peer(
        target_peer_id: &PeerId,
        mode: ConnectivityMode,
        lan_scope: LanBindScope,
        config: &LanDiscoveryConfig,
    ) -> Result<Vec<SocketAddr>, DiscoveryError> {
        if mode != ConnectivityMode::LanOnly {
            return Ok(Vec::new());
        }

        let (sockets, target_addr) = match &config.mode {
            LanDiscoveryMode::Disabled => return Ok(Vec::new()),
            LanDiscoveryMode::Multicast => {
                if lan_scope == LanBindScope::LoopbackOnly {
                    return Ok(Vec::new());
                }
                let sockets = bind_multicast_probe_sockets().await?;
                let target = SocketAddr::from((LAN_DISCOVERY_MULTICAST_ADDR, LAN_DISCOVERY_PORT));
                (sockets, target)
            }
            LanDiscoveryMode::Unicast {
                probe_target_addr,
                probe_bind_addr,
                ..
            } => {
                if !is_addr_allowed_on_current_lan(*probe_target_addr, lan_scope) {
                    return Ok(Vec::new());
                }
                let socket = Arc::new(UdpSocket::bind(*probe_bind_addr).await?);
                (vec![socket], *probe_target_addr)
            }
        };

        let probe = DiscoveryMessage::Probe {
            version: LAN_DISCOVERY_PROTOCOL_VERSION,
            target_peer_id: Some(target_peer_id.clone()),
        };
        let encoded = probe.encode()?;
        send_probe_on_sockets(&sockets, &encoded, target_addr).await?;

        let now = Instant::now();
        let deadline = now + config.probe_timeout;
        let retry_interval = (config.probe_timeout / 3).max(Duration::from_millis(50));
        let mut next_retry = now + retry_interval;

        let mut receivers = JoinSet::new();
        for socket in &sockets {
            let recv_socket = Arc::clone(socket);
            let expected_peer = target_peer_id.clone();
            receivers.spawn(async move {
                receive_matching_announce(recv_socket, expected_peer, lan_scope).await
            });
        }

        loop {
            let retry_enabled = next_retry < deadline;
            tokio::select! {
                biased;
                res = receivers.join_next() => {
                    match res {
                        Some(Ok(addrs)) if !addrs.is_empty() => {
                            receivers.abort_all();
                            return Ok(addrs);
                        }
                        Some(_) => {}
                        None => return Ok(Vec::new()),
                    }
                }
                _ = tokio::time::sleep_until(next_retry), if retry_enabled => {
                    let _ = send_probe_on_sockets(&sockets, &encoded, target_addr).await;
                    next_retry += retry_interval;
                }
                _ = tokio::time::sleep_until(deadline) => {
                    receivers.abort_all();
                    return Ok(Vec::new());
                }
            }
        }
    }
}

async fn bind_multicast_probe_sockets() -> Result<Vec<Arc<UdpSocket>>, DiscoveryError> {
    let mut sockets = Vec::new();
    for ip in enumerate_local_lan_ips() {
        let IpAddr::V4(v4) = ip else {
            continue;
        };
        let Ok(socket) = UdpSocket::bind(SocketAddr::from((v4, 0))).await else {
            continue;
        };
        if socket.set_multicast_ttl_v4(1).is_err() || socket.set_multicast_loop_v4(true).is_err() {
            continue;
        }
        sockets.push(Arc::new(socket));
    }

    if sockets.is_empty() {
        let socket = UdpSocket::bind(SocketAddr::from((Ipv4Addr::UNSPECIFIED, 0))).await?;
        socket.set_multicast_ttl_v4(1)?;
        socket.set_multicast_loop_v4(true)?;
        sockets.push(Arc::new(socket));
    }

    Ok(sockets)
}

async fn send_probe_on_sockets(
    sockets: &[Arc<UdpSocket>],
    encoded: &[u8],
    target_addr: SocketAddr,
) -> Result<(), DiscoveryError> {
    let mut sent_any = false;
    let mut last_err = None;
    for socket in sockets {
        match socket.send_to(encoded, target_addr).await {
            Ok(_) => sent_any = true,
            Err(err) => last_err = Some(err),
        }
    }
    if sent_any {
        return Ok(());
    }
    match last_err {
        Some(err) => Err(DiscoveryError::Io(err)),
        None => Ok(()),
    }
}

async fn receive_matching_announce(
    socket: Arc<UdpSocket>,
    target_peer_id: PeerId,
    lan_scope: LanBindScope,
) -> Vec<SocketAddr> {
    let mut buf = [0u8; MAX_DISCOVERY_DATAGRAM_BYTES + 1];
    loop {
        let Ok((len, src_addr)) = socket.recv_from(&mut buf).await else {
            continue;
        };
        if len > MAX_DISCOVERY_DATAGRAM_BYTES
            || !is_addr_allowed_on_current_lan(src_addr, lan_scope)
        {
            continue;
        }
        let Ok(DiscoveryMessage::Announce {
            peer_id,
            listen_ports,
            ..
        }) = DiscoveryMessage::decode(&buf[..len])
        else {
            continue;
        };
        if peer_id != target_peer_id {
            continue;
        }

        let candidates: Vec<SocketAddr> = listen_ports
            .into_iter()
            .take(MAX_DISCOVERY_LISTEN_PORTS)
            .map(|port| SocketAddr::new(src_addr.ip(), port))
            .collect();
        let filtered = filter_addrs_for_scope(&candidates, lan_scope);
        if !filtered.is_empty() {
            return filtered;
        }
    }
}

async fn bind_multicast_responder_socket() -> Result<UdpSocket, DiscoveryError> {
    let socket = UdpSocket::bind(SocketAddr::from((
        Ipv4Addr::UNSPECIFIED,
        LAN_DISCOVERY_PORT,
    )))
    .await?;
    socket.set_multicast_ttl_v4(1)?;
    socket.set_multicast_loop_v4(true)?;

    let mut joined_any = false;
    for ip in enumerate_local_lan_ips() {
        if let IpAddr::V4(v4) = ip {
            if socket
                .join_multicast_v4(LAN_DISCOVERY_MULTICAST_ADDR, v4)
                .is_ok()
            {
                joined_any = true;
            }
        }
    }
    if !joined_any {
        socket.join_multicast_v4(LAN_DISCOVERY_MULTICAST_ADDR, Ipv4Addr::UNSPECIFIED)?;
    }

    Ok(socket)
}

fn extract_unique_ports(addrs: &[SocketAddr]) -> Vec<u16> {
    let mut ports = Vec::with_capacity(MAX_DISCOVERY_LISTEN_PORTS);
    let mut seen = HashSet::with_capacity(MAX_DISCOVERY_LISTEN_PORTS);
    for addr in addrs {
        let port = addr.port();
        if port != 0 && seen.insert(port) {
            ports.push(port);
            if ports.len() >= MAX_DISCOVERY_LISTEN_PORTS {
                break;
            }
        }
    }
    ports
}

#[cfg(test)]
mod tests {
    use super::*;

    fn peer(byte: u8) -> PeerId {
        PeerId::new(format!("{byte:02x}").repeat(32)).expect("valid peer id")
    }

    #[test]
    fn discovery_messages_enforce_bounds_version_and_no_secret_fields() {
        let peer_a = peer(0xaa);
        let probe = DiscoveryMessage::Probe {
            version: 1,
            target_peer_id: Some(peer_a.clone()),
        };
        let encoded_probe = probe.encode().expect("encode probe");
        assert!(encoded_probe.len() <= MAX_DISCOVERY_DATAGRAM_BYTES);
        assert_eq!(
            DiscoveryMessage::decode(&encoded_probe).expect("decode probe"),
            probe
        );

        let announce = DiscoveryMessage::Announce {
            version: 1,
            peer_id: peer_a.clone(),
            listen_ports: vec![41000, 41001],
        };
        let encoded_announce = announce.encode().expect("encode announce");
        assert!(encoded_announce.len() <= MAX_DISCOVERY_DATAGRAM_BYTES);
        let text = std::str::from_utf8(&encoded_announce).unwrap();
        assert!(!text.contains("secret"));
        assert!(!text.contains("grant"));
        assert!(!text.contains("server"));

        assert!(matches!(
            DiscoveryMessage::decode(&[b'x'; MAX_DISCOVERY_DATAGRAM_BYTES + 1]),
            Err(DiscoveryError::DatagramTooLarge { .. })
        ));
        assert!(matches!(
            DiscoveryMessage::decode(br#"{"type":"probe","version":2,"target_peer_id":null}"#),
            Err(DiscoveryError::UnsupportedVersion(2))
        ));
        assert!(matches!(
            DiscoveryMessage::decode(
                format!(
                    r#"{{"type":"announce","version":1,"peer_id":"{peer_a}","listen_ports":[1,2,3,4,5]}}"#
                )
                .as_bytes()
            ),
            Err(DiscoveryError::InvalidPortCount { count: 5, max: 4 })
        ));
        assert!(matches!(
            DiscoveryMessage::decode(
                format!(
                    r#"{{"type":"announce","version":1,"peer_id":"{peer_a}","listen_ports":[0]}}"#
                )
                .as_bytes()
            ),
            Err(DiscoveryError::ZeroListenPort)
        ));
        assert!(matches!(
            DiscoveryMessage::decode(
                format!(
                    r#"{{"type":"announce","version":1,"peer_id":"{peer_a}","listen_ports":[4100],"grant":"admin"}}"#
                )
                .as_bytes()
            ),
            Err(DiscoveryError::Json(_))
        ));
    }

    #[tokio::test]
    async fn unicast_discovery_responder_replies_with_scoped_addrs_and_shuts_down() {
        let peer_a = peer(0x11);
        let peer_b = peer(0x22);
        let quic_addr: SocketAddr = "127.0.0.1:45555".parse().unwrap();

        let responder_cfg = LanDiscoveryConfig::unicast(
            "127.0.0.1:0".parse().unwrap(),
            "127.0.0.1:0".parse().unwrap(),
        );
        let service = LanDiscoveryService::start_responder(
            peer_a.clone(),
            ConnectivityMode::LanOnly,
            LanBindScope::LoopbackOnly,
            &responder_cfg,
            move || vec![quic_addr, "8.8.8.8:443".parse().unwrap()],
        )
        .await
        .expect("start responder")
        .expect("responder active");

        let probe_cfg = LanDiscoveryConfig {
            probe_timeout: Duration::from_millis(500),
            ..LanDiscoveryConfig::unicast("127.0.0.1:0".parse().unwrap(), service.local_addr())
        };

        let discovered = LanDiscoveryService::probe_peer(
            &peer_a,
            ConnectivityMode::LanOnly,
            LanBindScope::LoopbackOnly,
            &probe_cfg,
        )
        .await
        .expect("probe succeeds");
        assert_eq!(discovered, vec![quic_addr]);

        let mismatch_probe_cfg = LanDiscoveryConfig {
            probe_timeout: Duration::from_millis(80),
            ..probe_cfg.clone()
        };
        let wrong_peer = LanDiscoveryService::probe_peer(
            &peer_b,
            ConnectivityMode::LanOnly,
            LanBindScope::LoopbackOnly,
            &mismatch_probe_cfg,
        )
        .await
        .expect("probe settles");
        assert!(wrong_peer.is_empty());

        // Discovery is inactive in Internet mode.
        let internet_probe = LanDiscoveryService::probe_peer(
            &peer_a,
            ConnectivityMode::Internet,
            LanBindScope::LocalInterfaces,
            &probe_cfg,
        )
        .await
        .expect("internet probe is noop");
        assert!(internet_probe.is_empty());

        service.shutdown(Duration::from_secs(1)).await;
    }

    #[tokio::test]
    async fn probe_peer_retries_when_initial_datagram_is_dropped() {
        let peer_a = peer(0x33);
        let quic_addr: SocketAddr = "127.0.0.1:45556".parse().unwrap();

        let responder = UdpSocket::bind(SocketAddr::from((Ipv4Addr::LOCALHOST, 0)))
            .await
            .expect("bind fake responder");
        let responder_addr = responder.local_addr().expect("responder local addr");
        let peer_for_task = peer_a.clone();

        let responder_task = tokio::spawn(async move {
            let mut buf = [0u8; MAX_DISCOVERY_DATAGRAM_BYTES + 1];
            // Drop the first probe to simulate Wi-Fi multicast packet loss.
            let _ = responder.recv_from(&mut buf).await;
            // Reply to the retry probe.
            if let Ok((len, src_addr)) = responder.recv_from(&mut buf).await {
                if let Ok(DiscoveryMessage::Probe { .. }) = DiscoveryMessage::decode(&buf[..len]) {
                    let announce = DiscoveryMessage::Announce {
                        version: LAN_DISCOVERY_PROTOCOL_VERSION,
                        peer_id: peer_for_task,
                        listen_ports: vec![quic_addr.port()],
                    };
                    let encoded = announce.encode().expect("encode announce");
                    let _ = responder.send_to(&encoded, src_addr).await;
                }
            }
        });

        let probe_cfg = LanDiscoveryConfig {
            probe_timeout: Duration::from_millis(400),
            ..LanDiscoveryConfig::unicast("127.0.0.1:0".parse().unwrap(), responder_addr)
        };
        let discovered = LanDiscoveryService::probe_peer(
            &peer_a,
            ConnectivityMode::LanOnly,
            LanBindScope::LoopbackOnly,
            &probe_cfg,
        )
        .await
        .expect("probe succeeds on retry");
        assert_eq!(discovered, vec![quic_addr]);

        responder_task.await.expect("responder task finishes");
    }
}
