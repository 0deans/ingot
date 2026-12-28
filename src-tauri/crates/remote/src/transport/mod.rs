pub mod iroh_transport;

pub use iroh_transport::IrohTransport;

use std::future::Future;
use std::net::SocketAddr;
use std::pin::Pin;
use std::sync::Arc;
use std::time::Duration;

use serde::{Deserialize, Serialize};
use thiserror::Error;
use tokio::io::{AsyncRead, AsyncWrite};

use crate::connectivity::ConnectivityMode;
use crate::identity::DeviceSeed;
use crate::ids::PeerId;
use crate::relay::RelayPolicy;

/// Heap-allocated `Send` future returned across dynamic transport trait boundaries.
pub type BoxFuture<'a, T> = Pin<Box<dyn Future<Output = T> + Send + 'a>>;

/// Target peer identity and optional direct address hints for outbound dialing.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct PeerDialTarget {
    pub peer_id: PeerId,
    pub direct_addrs: Vec<SocketAddr>,
}

impl PeerDialTarget {
    pub fn new(peer_id: PeerId, direct_addrs: Vec<SocketAddr>) -> Self {
        Self {
            peer_id,
            direct_addrs,
        }
    }
}

/// Errors returned by [`RemoteTransport`], endpoints, connections, or streams.
#[derive(Debug, Clone, PartialEq, Eq, Error)]
pub enum TransportError {
    #[error("connectivity mode '{0}' is gated by policy")]
    ModeGated(ConnectivityMode),
    #[error("transport is unsupported on this platform")]
    UnsupportedPlatform,
    #[error("invalid bind address: {0}")]
    InvalidBindAddr(String),
    #[error("dial address '{0}' is disallowed under LanOnly policy")]
    DisallowedLanAddress(SocketAddr),
    #[error("failed to bind transport endpoint: {0}")]
    BindFailed(String),
    #[error("offline isolation check failed: {0}")]
    OfflineIsolationFailed(&'static str),
    #[error("incoming connection handshake failed: {0}")]
    HandshakeFailed(String),
    #[error("failed to dial peer: {0}")]
    ConnectFailed(String),
    #[error("authenticated peer identity mismatch (expected {expected}, got {actual})")]
    PeerIdentityMismatch { expected: PeerId, actual: PeerId },
    #[error("failed to open bidirectional stream: {0}")]
    StreamOpenFailed(String),
    #[error("failed to accept bidirectional stream: {0}")]
    StreamAcceptFailed(String),
    #[error("stream is closed")]
    StreamClosed,
    #[error("TLS keying material export failed: {0}")]
    KeyingMaterialExportFailed(String),
    #[error("transport operation timed out: {0}")]
    Timeout(&'static str),
}

/// Send half of a bidirectional remote stream.
pub trait RemoteSendStream: AsyncWrite + Unpin + Send {
    fn finish(&mut self) -> Result<(), TransportError>;
}

/// Receive half of a bidirectional remote stream.
pub trait RemoteRecvStream: AsyncRead + Unpin + Send {}

impl<T: AsyncRead + Unpin + Send> RemoteRecvStream for T {}

/// Bidirectional stream opened over an authenticated [`RemoteConnection`].
pub struct RemoteBiStream {
    pub send: Box<dyn RemoteSendStream>,
    pub recv: Box<dyn RemoteRecvStream>,
}

/// Observed transport path classification for a live connection.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum ConnectionPathKind {
    Direct,
    Relay,
    Resolving,
}

/// Authenticated transport connection scoped to a negotiated ALPN.
pub trait RemoteConnection: Send + Sync {
    fn remote_peer_id(&self) -> &PeerId;
    fn alpn(&self) -> &[u8];
    fn path_kind(&self) -> ConnectionPathKind {
        ConnectionPathKind::Resolving
    }
    fn remote_addrs(&self) -> Vec<SocketAddr> {
        Vec::new()
    }
    fn export_keying_material(
        &self,
        label: &[u8],
        context: &[u8],
        out: &mut [u8],
    ) -> Result<(), TransportError>;
    fn open_bi(&self) -> BoxFuture<'_, Result<RemoteBiStream, TransportError>>;
    fn accept_bi(&self) -> BoxFuture<'_, Result<RemoteBiStream, TransportError>>;
    fn close(&self, code: u32, reason: &[u8]);
    fn closed(&self) -> BoxFuture<'_, ()>;
    /// Safe for display and logging. Never include arbitrary peer-provided text.
    fn close_diagnostic(&self) -> Option<String> {
        None
    }
    fn is_closed(&self) -> bool;
}

/// Completed incoming transport connection with verified peer identity and ALPN.
pub struct IncomingConnection {
    pub remote_peer_id: PeerId,
    pub alpn: Vec<u8>,
    pub connection: Arc<dyn RemoteConnection>,
}

/// Pending incoming connection before handshake completion or refusal.
pub trait PendingIncoming: Send {
    fn finish_handshake(
        self: Box<Self>,
    ) -> BoxFuture<'static, Result<IncomingConnection, TransportError>>;
    fn refuse(self: Box<Self>);
}

/// Home relay connectivity, independent of direct QUIC sessions.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum HostRelayStatus {
    Offline,
    Connected,
    Rejected,
}

/// Inbound listener endpoint owned by the host manager.
pub trait RemoteHostEndpoint: Send + Sync {
    fn local_peer_id(&self) -> &PeerId;
    fn direct_addrs(&self) -> Vec<SocketAddr>;
    fn relay_urls(&self) -> Vec<String> {
        Vec::new()
    }
    fn relay_status(&self) -> HostRelayStatus {
        HostRelayStatus::Offline
    }
    fn wait_online(&self, _timeout: Duration) -> BoxFuture<'_, ()> {
        Box::pin(async {})
    }
    fn set_alpns(&self, alpns: Vec<Vec<u8>>);
    fn accept(&self) -> BoxFuture<'_, Option<Box<dyn PendingIncoming>>>;
    fn close(&self, timeout: Duration) -> BoxFuture<'_, ()>;
}

/// Outbound-only client endpoint (must never accept inbound control protocols).
pub trait RemoteClientEndpoint: Send + Sync {
    fn local_peer_id(&self) -> &PeerId;
    fn direct_addrs(&self) -> Vec<SocketAddr>;
    fn relay_urls(&self) -> Vec<String> {
        Vec::new()
    }
    fn connect(
        &self,
        target: PeerDialTarget,
        alpn: Vec<u8>,
        timeout: Duration,
    ) -> BoxFuture<'_, Result<Arc<dyn RemoteConnection>, TransportError>>;
    fn close(&self, timeout: Duration) -> BoxFuture<'_, ()>;
}

/// Transport factory abstracting real `iroh` endpoints and deterministic test fakes.
pub trait RemoteTransport: Send + Sync {
    type Host: RemoteHostEndpoint + 'static;
    type Client: RemoteClientEndpoint + 'static;

    fn bind_host(
        &self,
        seed: &DeviceSeed,
        mode: ConnectivityMode,
        alpns: Vec<Vec<u8>>,
    ) -> BoxFuture<'_, Result<Self::Host, TransportError>>;

    fn bind_client(
        &self,
        seed: &DeviceSeed,
        mode: ConnectivityMode,
    ) -> BoxFuture<'_, Result<Self::Client, TransportError>>;

    fn bind_host_with_relay(
        &self,
        seed: &DeviceSeed,
        mode: ConnectivityMode,
        relay_policy: &RelayPolicy,
        alpns: Vec<Vec<u8>>,
    ) -> BoxFuture<'_, Result<Self::Host, TransportError>> {
        let _ = relay_policy;
        self.bind_host(seed, mode, alpns)
    }

    fn bind_client_with_relay(
        &self,
        seed: &DeviceSeed,
        mode: ConnectivityMode,
        relay_policy: &RelayPolicy,
    ) -> BoxFuture<'_, Result<Self::Client, TransportError>> {
        let _ = relay_policy;
        self.bind_client(seed, mode)
    }
}
