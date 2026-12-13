pub mod client;
pub mod handler;
pub mod hub;
mod stream_runner;
pub mod stream_wire;
pub mod wire;

pub use client::{
    ControlClientError, LogStreamUpdate, LogsSubscription, MetricsStreamUpdate,
    MetricsSubscription, RemoteControlClient, StatusStreamUpdate, StatusSubscription,
};
pub use handler::{
    ControlPolicyError, ControlPolicySnapshot, ControlPolicySource, CoordinatorPolicySource,
    HostControlChannelHandler,
};
pub use hub::{
    HostStreamHub, HostStreamHubConfig, LogDrainItem, LogSubscriptionHandle,
    MetricsSubscriptionHandle, PeerSubscriptionLease, QueuedLogLine, StatusSubscriptionHandle,
};
pub use stream_wire::{
    reconcile_events_after_cursor, sanitize_and_truncate_log_line, RemoteLogSeverity,
    StreamClientAction, StreamClientControl, StreamEvent, StreamFrameEnvelope,
    SubscriptionBaseline, SubscriptionId, LOG_TRUNCATION_MARKER, MAX_SUBSCRIPTION_ID_LEN,
};
pub use wire::{
    sanitize_server_display_name, CapabilitiesInfo, CatalogCursor, ControlCapability,
    ControlRequest, ControlRequestEnvelope, ControlResponse, ControlResponseEnvelope,
    ControlResponseResult, RemoteServerStatus, RemoteWireError, RequestId, ServerMetrics,
    ServerSummary, ServersPage, WireGrantRevision, CONTROL_PROTOCOL_VERSION,
    DEFAULT_CATALOG_PAGE_LIMIT, DEFAULT_CONTROL_DEADLINE_MS, MAX_CAPABILITIES_COUNT,
    MAX_CAPABILITY_NAME_LEN, MAX_CATALOG_PAGE_LIMIT, MAX_CONTROL_DEADLINE_MS, MAX_CURSOR_LEN,
    MAX_REQUEST_ID_LEN, MAX_SERVER_DISPLAY_NAME_LEN,
};

use crate::action::{ActionCategory, SupportedActions};
use crate::audit::AuditError;
use crate::ids::{PeerId, ServerId};
use crate::manager::CancelToken;
use crate::operations::{
    OperationError, OperationId, OperationSnapshot, OperationTicket, SubmitOperationRequest,
};
use crate::transport::BoxFuture;

/// Host-local server record projected by [`HostCatalogSource`] before per-peer filtering.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct HostServerRecord {
    pub server_id: ServerId,
    pub display_name: String,
    pub lifecycle_state: RemoteServerStatus,
    pub supported_actions: SupportedActions,
}

/// Typed host-side read failure mapped to safe [`RemoteWireError`] values at the wire boundary.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum HostReadError {
    NotFound,
    Unavailable,
    StorageFailure,
    Busy,
    Timeout,
}

/// Application-independent read interface providing host server inventory, status, and metrics
/// to [`HostControlChannelHandler`].
pub trait HostCatalogSource: Send + Sync {
    fn list_servers(&self) -> BoxFuture<'_, Result<Vec<HostServerRecord>, HostReadError>>;

    fn get_server_summary(
        &self,
        server_id: &ServerId,
    ) -> BoxFuture<'_, Result<HostServerRecord, HostReadError>>;

    fn get_server_metrics(
        &self,
        server_id: &ServerId,
    ) -> BoxFuture<'_, Result<ServerMetrics, HostReadError>>;
}

/// Application-independent mutation execution and outcome query boundary wired into
/// [`HostControlChannelHandler`].
pub trait HostOperationService: Send + Sync {
    fn issue_operation_ticket(
        &self,
        peer_id: &PeerId,
    ) -> BoxFuture<'_, Result<OperationTicket, OperationError>>;

    fn submit_operation(
        &self,
        request: SubmitOperationRequest,
        cancel_token: Option<CancelToken>,
    ) -> BoxFuture<'_, Result<OperationSnapshot, OperationError>>;

    fn get_operation(
        &self,
        peer_id: &PeerId,
        operation_id: &OperationId,
    ) -> Result<OperationSnapshot, OperationError>;

    fn record_audit_denial(
        &self,
        peer_id: PeerId,
        server_id: Option<ServerId>,
        operation_id: Option<OperationId>,
        action_category: ActionCategory,
    ) -> Result<(), AuditError>;
}
