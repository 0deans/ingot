use std::fmt;
use std::str::FromStr;

use serde::{Deserialize, Serialize};
use thiserror::Error;

use super::stream_wire::{SubscriptionBaseline, SubscriptionId};
use crate::action::SupportedActions;
use crate::grant::GrantLevel;
use crate::ids::ServerId;
use crate::operations::{MutationAction, OperationId, OperationSnapshot, OperationTicket};
use crate::protocol::MAX_FRAME_BYTES;
use crate::trust_store::GrantRevision;

/// Wire protocol version for `ingot/remote/1` control streams.
pub const CONTROL_PROTOCOL_VERSION: u16 = 1;

/// Default per-request deadline in milliseconds when callers do not override it.
pub const DEFAULT_CONTROL_DEADLINE_MS: u64 = 5_000;

/// Maximum per-request deadline accepted by the host (30 seconds).
pub const MAX_CONTROL_DEADLINE_MS: u64 = 30_000;

/// Default number of server summaries returned per `ListServers` page.
pub const DEFAULT_CATALOG_PAGE_LIMIT: u16 = 32;

/// Maximum number of server summaries allowed in one `ListServers` page.
///
/// Bounded to keep full pages comfortably under [`MAX_FRAME_BYTES`].
pub const MAX_CATALOG_PAGE_LIMIT: u16 = 64;

/// Maximum length of a sanitized display name in `ServerSummary`.
pub const MAX_SERVER_DISPLAY_NAME_LEN: usize = 128;

/// Maximum length of a `RequestId` in UTF-8 bytes.
pub const MAX_REQUEST_ID_LEN: usize = 64;

/// Maximum length of a wire capability string.
pub const MAX_CAPABILITY_NAME_LEN: usize = 64;

/// Maximum number of capability entries accepted in a request.
pub const MAX_CAPABILITIES_COUNT: usize = 32;

/// Maximum length of an encoded pagination cursor.
pub const MAX_CURSOR_LEN: usize = 160;

const CURSOR_PREFIX_V1: &str = "v1:";

/// Validated request correlation identifier scoped to one control session.
#[derive(Debug, Clone, PartialEq, Eq, PartialOrd, Ord, Hash, Serialize, Deserialize)]
#[serde(try_from = "String", into = "String")]
pub struct RequestId(String);

impl RequestId {
    pub fn new(value: impl Into<String>) -> Result<Self, &'static str> {
        let value = value.into();
        if value.is_empty() || value.len() > MAX_REQUEST_ID_LEN {
            return Err("request_id length out of bounds");
        }
        if !value
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'-' | b'_'))
        {
            return Err("request_id contains disallowed characters");
        }
        Ok(Self(value))
    }

    pub fn from_u64(seq: u64) -> Self {
        Self(format!("req-{seq}"))
    }

    pub fn as_str(&self) -> &str {
        &self.0
    }
}

impl fmt::Display for RequestId {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        formatter.write_str(&self.0)
    }
}

impl From<RequestId> for String {
    fn from(value: RequestId) -> Self {
        value.0
    }
}

impl TryFrom<String> for RequestId {
    type Error = &'static str;

    fn try_from(value: String) -> Result<Self, Self::Error> {
        Self::new(value)
    }
}

impl FromStr for RequestId {
    type Err = &'static str;

    fn from_str(value: &str) -> Result<Self, Self::Err> {
        Self::new(value)
    }
}

/// Validated keyset pagination cursor referencing the last returned [`ServerId`].
#[derive(Debug, Clone, PartialEq, Eq, PartialOrd, Ord, Hash, Serialize, Deserialize)]
#[serde(try_from = "String", into = "String")]
pub struct CatalogCursor(ServerId);

impl CatalogCursor {
    pub fn after(server_id: ServerId) -> Self {
        Self(server_id)
    }

    pub fn after_server_id(&self) -> &ServerId {
        &self.0
    }
}

impl fmt::Display for CatalogCursor {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(formatter, "{CURSOR_PREFIX_V1}{}", self.0)
    }
}

impl From<CatalogCursor> for String {
    fn from(cursor: CatalogCursor) -> Self {
        cursor.to_string()
    }
}

impl TryFrom<String> for CatalogCursor {
    type Error = &'static str;

    fn try_from(value: String) -> Result<Self, Self::Error> {
        if value.len() > MAX_CURSOR_LEN {
            return Err("catalog cursor exceeds maximum length");
        }
        let raw_id = value
            .strip_prefix(CURSOR_PREFIX_V1)
            .ok_or("catalog cursor must begin with v1:")?;
        let server_id =
            ServerId::new(raw_id).map_err(|_| "catalog cursor has invalid server_id")?;
        Ok(Self(server_id))
    }
}

/// Canonical decimal string encoding of a host [`GrantRevision`] on the wire.
///
/// Represented as a validated ASCII decimal string so values exceeding
/// JavaScript's `Number.MAX_SAFE_INTEGER` remain lossless and compare numerically.
#[derive(
    Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash, Default, Serialize, Deserialize,
)]
#[serde(try_from = "String", into = "String")]
pub struct WireGrantRevision(u64);

impl WireGrantRevision {
    pub const ZERO: Self = Self(0);

    pub const fn new(value: u64) -> Self {
        Self(value)
    }

    pub const fn as_u64(self) -> u64 {
        self.0
    }

    pub fn parse_decimal(value: &str) -> Result<Self, &'static str> {
        if value.is_empty() || value.len() > 20 || !value.bytes().all(|b| b.is_ascii_digit()) {
            return Err("grant_revision must be a non-empty ASCII decimal string");
        }
        if value.len() > 1 && value.starts_with('0') {
            return Err("grant_revision cannot have leading zeros");
        }
        let parsed = value
            .parse::<u64>()
            .map_err(|_| "grant_revision exceeds u64 range")?;
        Ok(Self(parsed))
    }
}

impl fmt::Display for WireGrantRevision {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(formatter, "{}", self.0)
    }
}

impl From<GrantRevision> for WireGrantRevision {
    fn from(revision: GrantRevision) -> Self {
        Self(revision.as_u64())
    }
}

impl From<WireGrantRevision> for GrantRevision {
    fn from(revision: WireGrantRevision) -> Self {
        Self::new(revision.0)
    }
}

impl From<WireGrantRevision> for String {
    fn from(revision: WireGrantRevision) -> Self {
        revision.0.to_string()
    }
}

impl TryFrom<String> for WireGrantRevision {
    type Error = &'static str;

    fn try_from(value: String) -> Result<Self, Self::Error> {
        Self::parse_decimal(&value)
    }
}

/// Capabilities negotiated over `ingot/remote/1`.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum ControlCapability {
    Catalog,
    Metrics,
    StatusStream,
    MetricsStream,
    LogStream,
    Mutations,
}

impl ControlCapability {
    pub const READ_AND_STREAM_SUPPORTED: [Self; 5] = [
        Self::Catalog,
        Self::Metrics,
        Self::StatusStream,
        Self::MetricsStream,
        Self::LogStream,
    ];

    pub const HOST_SUPPORTED: [Self; 6] = [
        Self::Catalog,
        Self::Metrics,
        Self::StatusStream,
        Self::MetricsStream,
        Self::LogStream,
        Self::Mutations,
    ];

    pub const fn as_str(self) -> &'static str {
        match self {
            Self::Catalog => "catalog",
            Self::Metrics => "metrics",
            Self::StatusStream => "statusStream",
            Self::MetricsStream => "metricsStream",
            Self::LogStream => "logStream",
            Self::Mutations => "mutations",
        }
    }

    pub fn from_wire_str(value: &str) -> Option<Self> {
        match value {
            "catalog" => Some(Self::Catalog),
            "metrics" => Some(Self::Metrics),
            "statusStream" => Some(Self::StatusStream),
            "metricsStream" => Some(Self::MetricsStream),
            "logStream" => Some(Self::LogStream),
            "mutations" => Some(Self::Mutations),
            _ => None,
        }
    }
}

/// Lifecycle state projected on the remote control wire.
///
/// Mirrors the 5 `ServerStatus` variants (`Stopped`, `Starting`, `Running`,
/// `Stopping`, `Sleeping`) plus explicit `Unavailable` and `Stale` observation
/// states so missing or unreadable runtime state is never inferred as `Stopped`.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum RemoteServerStatus {
    Stopped,
    Starting,
    Running,
    Stopping,
    Sleeping,
    Unavailable,
    Stale,
}

/// Allowlisted server summary projected for authorized peers.
///
/// Excludes raw configs, filesystem paths, Java paths/flags, ports, network
/// addresses, PIDs, passwords, and secret tokens.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ServerSummary {
    pub server_id: ServerId,
    pub display_name: String,
    pub lifecycle_state: RemoteServerStatus,
    pub effective_grant: GrantLevel,
    pub supported_actions: SupportedActions,
}

impl ServerSummary {
    pub fn validate(&self) -> Result<(), &'static str> {
        if self.display_name.len() > MAX_SERVER_DISPLAY_NAME_LEN
            || self
                .display_name
                .chars()
                .any(|ch| ch.is_control() || ch == '\0')
        {
            return Err("display_name is invalid or oversized");
        }
        Ok(())
    }
}

/// Allowlisted live server metrics projected for authorized peers.
///
/// Preserves fractional CPU/memory/TPS values and distinguishes `None`
/// (unavailable) from `Some(0)` / `Some(0.0)`. Excludes whole-device memory,
/// PIDs, filesystem paths, network addresses, and player rosters.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ServerMetrics {
    pub sample_time_unix_ms: u64,
    pub cpu_percent: f64,
    pub memory_mb: f64,
    pub tps: Option<f64>,
    pub online_players: Option<u32>,
}

impl ServerMetrics {
    pub fn validate(&self) -> Result<(), &'static str> {
        if !self.cpu_percent.is_finite() || self.cpu_percent < 0.0 {
            return Err("cpu_percent must be finite and non-negative");
        }
        if !self.memory_mb.is_finite() || self.memory_mb < 0.0 {
            return Err("memory_mb must be finite and non-negative");
        }
        if let Some(tps) = self.tps {
            if !tps.is_finite() || tps < 0.0 {
                return Err("tps must be finite and non-negative");
            }
        }
        Ok(())
    }
}

/// Typed wire error variants sent over `ingot/remote/1` without exposing
/// internal exception text, filesystem paths, or peer/server internals.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Error)]
#[serde(tag = "code", rename_all = "camelCase", deny_unknown_fields)]
pub enum RemoteWireError {
    #[error("incompatible remote control protocol version")]
    IncompatibleVersion,
    #[error("invalid remote control request")]
    InvalidInput,
    #[error("requested remote target is unavailable")]
    Unavailable,
    #[error("remote control request denied")]
    Denied,
    #[error("requested remote capability or action is unsupported")]
    Unsupported,
    #[error("remote target is busy")]
    Busy,
    #[error("remote requests are rate-limited")]
    RateLimited {
        #[serde(default, skip_serializing_if = "Option::is_none")]
        retry_after_ms: Option<u64>,
    },
    #[error("remote session disconnected")]
    Disconnected,
    #[error("remote control request timed out")]
    Timeout,
    #[error("remote host storage failure")]
    StorageFailure,
    #[error("remote operation outcome is uncertain")]
    UncertainOutcome,
}

/// Bounded versioned request envelope on `ingot/remote/1`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ControlRequestEnvelope {
    pub version: u16,
    pub request_id: RequestId,
    pub deadline_ms: u64,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub required_capabilities: Vec<String>,
    pub payload: ControlRequest,
}

impl ControlRequestEnvelope {
    pub fn new(request_id: RequestId, deadline_ms: u64, payload: ControlRequest) -> Self {
        Self {
            version: CONTROL_PROTOCOL_VERSION,
            request_id,
            deadline_ms,
            required_capabilities: Vec::new(),
            payload,
        }
    }

    pub fn with_required_capabilities(mut self, capabilities: Vec<String>) -> Self {
        self.required_capabilities = capabilities;
        self
    }

    pub fn encode(&self) -> Result<Vec<u8>, RemoteWireError> {
        self.validate()?;
        let bytes = serde_json::to_vec(self).map_err(|_| RemoteWireError::InvalidInput)?;
        if bytes.len() > MAX_FRAME_BYTES {
            return Err(RemoteWireError::InvalidInput);
        }
        Ok(bytes)
    }

    /// Validates frame size, protocol version, envelope bounds, and required
    /// capabilities before dispatching to host authorization or adapters.
    pub fn decode(bytes: &[u8]) -> Result<Self, (Option<RequestId>, RemoteWireError)> {
        if bytes.is_empty() || bytes.len() > MAX_FRAME_BYTES {
            return Err((None, RemoteWireError::InvalidInput));
        }

        let probe: RequestHeaderProbe =
            serde_json::from_slice(bytes).map_err(|_| (None, RemoteWireError::InvalidInput))?;
        let probed_request_id = probe.request_id.and_then(|raw| RequestId::new(raw).ok());

        if probe.version != CONTROL_PROTOCOL_VERSION {
            return Err((probed_request_id, RemoteWireError::IncompatibleVersion));
        }

        let envelope: Self = serde_json::from_slice(bytes)
            .map_err(|_| (probed_request_id.clone(), RemoteWireError::InvalidInput))?;
        envelope
            .validate()
            .map_err(|err| (Some(envelope.request_id.clone()), err))?;
        Ok(envelope)
    }

    pub fn validate(&self) -> Result<(), RemoteWireError> {
        if self.version != CONTROL_PROTOCOL_VERSION {
            return Err(RemoteWireError::IncompatibleVersion);
        }
        if self.deadline_ms == 0 || self.deadline_ms > MAX_CONTROL_DEADLINE_MS {
            return Err(RemoteWireError::InvalidInput);
        }
        validate_capability_names(&self.required_capabilities)?;
        for name in &self.required_capabilities {
            let Some(cap) = ControlCapability::from_wire_str(name) else {
                return Err(RemoteWireError::Unsupported);
            };
            if !ControlCapability::HOST_SUPPORTED.contains(&cap) {
                return Err(RemoteWireError::Unsupported);
            }
        }
        self.payload.validate()
    }
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct RequestHeaderProbe {
    version: u16,
    #[serde(default)]
    request_id: Option<String>,
}

/// Request payloads supported by `ingot/remote/1` control streams.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "type", rename_all = "camelCase", deny_unknown_fields)]
pub enum ControlRequest {
    Negotiate {
        #[serde(default)]
        offered_capabilities: Vec<String>,
    },
    ListServers {
        #[serde(default)]
        cursor: Option<CatalogCursor>,
        #[serde(default)]
        limit: Option<u16>,
    },
    GetServerSummary {
        server_id: ServerId,
    },
    GetServerMetrics {
        server_id: ServerId,
    },
    SubscribeStatus {
        server_id: ServerId,
    },
    SubscribeMetrics {
        server_id: ServerId,
    },
    SubscribeLogs {
        server_id: ServerId,
    },
    Unsubscribe {
        subscription_id: SubscriptionId,
    },
    IssueOperationTicket,
    RunAction {
        server_id: ServerId,
        operation_id: OperationId,
        action: MutationAction,
        issued_at_unix_ms: u64,
        ticket: OperationTicket,
    },
    GetOperation {
        operation_id: OperationId,
    },
}

impl ControlRequest {
    pub fn validate(&self) -> Result<(), RemoteWireError> {
        match self {
            Self::Negotiate {
                offered_capabilities,
            } => validate_capability_names(offered_capabilities),
            Self::ListServers { limit, .. } => {
                if let Some(limit) = limit {
                    if *limit == 0 || *limit > MAX_CATALOG_PAGE_LIMIT {
                        return Err(RemoteWireError::InvalidInput);
                    }
                }
                Ok(())
            }
            Self::RunAction { action, .. } => {
                action.validate().map_err(|_| RemoteWireError::InvalidInput)
            }
            Self::IssueOperationTicket
            | Self::GetServerSummary { .. }
            | Self::GetServerMetrics { .. }
            | Self::SubscribeStatus { .. }
            | Self::SubscribeMetrics { .. }
            | Self::SubscribeLogs { .. }
            | Self::Unsubscribe { .. }
            | Self::GetOperation { .. } => Ok(()),
        }
    }
}

/// Bounded versioned response envelope on `ingot/remote/1`.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ControlResponseEnvelope {
    pub version: u16,
    pub request_id: Option<RequestId>,
    pub result: ControlResponseResult,
}

impl ControlResponseEnvelope {
    pub fn ok(request_id: RequestId, response: ControlResponse) -> Self {
        Self {
            version: CONTROL_PROTOCOL_VERSION,
            request_id: Some(request_id),
            result: ControlResponseResult::Ok { response },
        }
    }

    pub fn err(request_id: Option<RequestId>, error: RemoteWireError) -> Self {
        Self {
            version: CONTROL_PROTOCOL_VERSION,
            request_id,
            result: ControlResponseResult::Err { error },
        }
    }

    pub fn encode(&self) -> Result<Vec<u8>, RemoteWireError> {
        self.validate()?;
        let bytes = serde_json::to_vec(self).map_err(|_| RemoteWireError::InvalidInput)?;
        if bytes.len() > MAX_FRAME_BYTES {
            return Err(RemoteWireError::InvalidInput);
        }
        Ok(bytes)
    }

    pub fn decode(bytes: &[u8]) -> Result<Self, RemoteWireError> {
        if bytes.is_empty() || bytes.len() > MAX_FRAME_BYTES {
            return Err(RemoteWireError::InvalidInput);
        }

        let probe: ResponseVersionProbe =
            serde_json::from_slice(bytes).map_err(|_| RemoteWireError::InvalidInput)?;
        if probe.version != CONTROL_PROTOCOL_VERSION {
            return Err(RemoteWireError::IncompatibleVersion);
        }

        let envelope: Self =
            serde_json::from_slice(bytes).map_err(|_| RemoteWireError::InvalidInput)?;
        envelope.validate()?;
        Ok(envelope)
    }

    pub fn validate(&self) -> Result<(), RemoteWireError> {
        if self.version != CONTROL_PROTOCOL_VERSION {
            return Err(RemoteWireError::IncompatibleVersion);
        }
        if let ControlResponseResult::Ok { response } = &self.result {
            response.validate()?;
        }
        Ok(())
    }
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct ResponseVersionProbe {
    version: u16,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(tag = "status", rename_all = "camelCase", deny_unknown_fields)]
pub enum ControlResponseResult {
    Ok { response: ControlResponse },
    Err { error: RemoteWireError },
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(tag = "type", rename_all = "camelCase", deny_unknown_fields)]
pub enum ControlResponse {
    Capabilities {
        supported_capabilities: Vec<ControlCapability>,
        max_frame_bytes: u32,
        max_page_limit: u16,
    },
    ServersPage {
        servers: Vec<ServerSummary>,
        next_cursor: Option<CatalogCursor>,
        grant_revision: WireGrantRevision,
    },
    ServerSummary {
        server: ServerSummary,
    },
    ServerMetrics {
        server_id: ServerId,
        metrics: ServerMetrics,
    },
    SubscriptionAccepted {
        subscription_id: SubscriptionId,
        baseline_cursor: u64,
        baseline: SubscriptionBaseline,
    },
    Unsubscribed {
        subscription_id: SubscriptionId,
    },
    OperationTicket {
        ticket: OperationTicket,
    },
    OperationResult {
        operation: OperationSnapshot,
    },
}

impl ControlResponse {
    pub fn validate(&self) -> Result<(), RemoteWireError> {
        match self {
            Self::Capabilities { .. } | Self::Unsubscribed { .. } => Ok(()),
            Self::OperationTicket { ticket } => {
                if ticket.ticket_seq == 0 || ticket.expires_at_unix_ms < ticket.issued_at_unix_ms {
                    return Err(RemoteWireError::InvalidInput);
                }
                Ok(())
            }
            Self::ServersPage { servers, .. } => {
                if servers.len() > usize::from(MAX_CATALOG_PAGE_LIMIT) {
                    return Err(RemoteWireError::InvalidInput);
                }
                for summary in servers {
                    summary
                        .validate()
                        .map_err(|_| RemoteWireError::InvalidInput)?;
                }
                Ok(())
            }
            Self::ServerSummary { server } => {
                server.validate().map_err(|_| RemoteWireError::InvalidInput)
            }
            Self::ServerMetrics { metrics, .. } => metrics
                .validate()
                .map_err(|_| RemoteWireError::InvalidInput),
            Self::SubscriptionAccepted { baseline, .. } => baseline.validate(),
            Self::OperationResult { operation } => {
                if operation.expires_at_unix_ms < operation.created_at_unix_ms
                    || operation.updated_at_unix_ms < operation.created_at_unix_ms
                {
                    return Err(RemoteWireError::InvalidInput);
                }
                Ok(())
            }
        }
    }
}

/// Negotiated control protocol capabilities and frame/pagination bounds.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct CapabilitiesInfo {
    pub supported_capabilities: Vec<ControlCapability>,
    pub max_frame_bytes: u32,
    pub max_page_limit: u16,
}

/// Paginated authorized catalog slice returned by `ListServers`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ServersPage {
    pub servers: Vec<ServerSummary>,
    pub next_cursor: Option<CatalogCursor>,
    pub grant_revision: WireGrantRevision,
}

/// Sanitizes a server display name so control characters are removed and long
/// names truncate cleanly at a UTF-8 character boundary within [`MAX_SERVER_DISPLAY_NAME_LEN`].
pub fn sanitize_server_display_name(raw: &str) -> String {
    let cleaned: String = raw
        .chars()
        .filter(|ch| !ch.is_control() && *ch != '\0')
        .collect();
    if cleaned.len() <= MAX_SERVER_DISPLAY_NAME_LEN {
        return cleaned;
    }

    let suffix = "...";
    let max_prefix = MAX_SERVER_DISPLAY_NAME_LEN.saturating_sub(suffix.len());
    let mut end = 0usize;
    for (idx, ch) in cleaned.char_indices() {
        let next = idx + ch.len_utf8();
        if next > max_prefix {
            break;
        }
        end = next;
    }
    let mut out = cleaned[..end].to_owned();
    out.push_str(suffix);
    out
}

fn validate_capability_names(names: &[String]) -> Result<(), RemoteWireError> {
    if names.len() > MAX_CAPABILITIES_COUNT {
        return Err(RemoteWireError::InvalidInput);
    }
    for name in names {
        if name.is_empty()
            || name.len() > MAX_CAPABILITY_NAME_LEN
            || !name
                .bytes()
                .all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'-' | b'_' | b'.'))
        {
            return Err(RemoteWireError::InvalidInput);
        }
    }
    Ok(())
}
