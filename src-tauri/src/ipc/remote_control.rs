//! Serializable TauRPC DTOs and conversions for C3 remote control sessions and streams.

use ingot_remote::{
    ActionCategory, AuditEntry, AuditOutcome, AuditPage, ConnectionPathKind, ControlCapability,
    EffectFailureKind, MutationAction, MutationValidationError, OperationOutcomeDetail,
    OperationSnapshot, OperationStatus, PlayerAdminVerb, ReconciliationResolution,
    RemoteLogSeverity, RemoteServerStatus, ServerMetrics, ServerSummary, ValidatedConsoleCommand,
    ValidatedPlayerTarget,
};
use serde::{Deserialize, Serialize};
use specta::Type;

use crate::app::remote::{
    RemoteConnectOutcome, RemoteConnectionNotice, RemoteConnectionState as AppConnectionState,
    RemoteStreamErrorKind, RemoteStreamNotice, RemoteStreamNoticePayload, RemoteSubscribeOutcome,
    RemoteSubscriptionBaselineData, RemoteSubscriptionKind as AppSubscriptionKind,
};

use super::RemoteGrantLevel;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub enum RemoteConnectionState {
    Connecting,
    Connected,
    Disconnected,
}

impl From<AppConnectionState> for RemoteConnectionState {
    fn from(state: AppConnectionState) -> Self {
        match state {
            AppConnectionState::Connecting => Self::Connecting,
            AppConnectionState::Connected => Self::Connected,
            AppConnectionState::Disconnected => Self::Disconnected,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub enum RemotePathKind {
    Direct,
    Relay,
    Resolving,
}

impl From<ConnectionPathKind> for RemotePathKind {
    fn from(kind: ConnectionPathKind) -> Self {
        match kind {
            ConnectionPathKind::Direct => Self::Direct,
            ConnectionPathKind::Relay => Self::Relay,
            ConnectionPathKind::Resolving => Self::Resolving,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub enum RemoteControlCapability {
    Catalog,
    Metrics,
    StatusStream,
    MetricsStream,
    LogStream,
    Mutations,
}

impl From<ControlCapability> for RemoteControlCapability {
    fn from(cap: ControlCapability) -> Self {
        match cap {
            ControlCapability::Catalog => Self::Catalog,
            ControlCapability::Metrics => Self::Metrics,
            ControlCapability::StatusStream => Self::StatusStream,
            ControlCapability::MetricsStream => Self::MetricsStream,
            ControlCapability::LogStream => Self::LogStream,
            ControlCapability::Mutations => Self::Mutations,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct RemoteConnectResult {
    pub session_id: String,
    pub peer_id: String,
    pub state: RemoteConnectionState,
    pub path_kind: RemotePathKind,
    pub negotiated_capabilities: Vec<RemoteControlCapability>,
}

impl From<RemoteConnectOutcome> for RemoteConnectResult {
    fn from(outcome: RemoteConnectOutcome) -> Self {
        Self {
            session_id: outcome.session_id.to_string(),
            peer_id: outcome.peer_id.into(),
            state: outcome.state.into(),
            path_kind: outcome.path_kind.into(),
            negotiated_capabilities: outcome
                .negotiated_capabilities
                .into_iter()
                .map(Into::into)
                .collect(),
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct RemoteConnectionChangedEvent {
    pub session_id: String,
    pub peer_id: String,
    pub state: RemoteConnectionState,
    pub path_kind: RemotePathKind,
    pub reason: Option<String>,
}

impl From<RemoteConnectionNotice> for RemoteConnectionChangedEvent {
    fn from(notice: RemoteConnectionNotice) -> Self {
        Self {
            session_id: notice.session_id.to_string(),
            peer_id: notice.peer_id.into(),
            state: notice.state.into(),
            path_kind: notice.path_kind.into(),
            reason: notice.reason,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub enum RemoteServerLifecycleState {
    Stopped,
    Starting,
    Running,
    Stopping,
    Sleeping,
    Unavailable,
    Stale,
}

impl From<RemoteServerStatus> for RemoteServerLifecycleState {
    fn from(status: RemoteServerStatus) -> Self {
        match status {
            RemoteServerStatus::Stopped => Self::Stopped,
            RemoteServerStatus::Starting => Self::Starting,
            RemoteServerStatus::Running => Self::Running,
            RemoteServerStatus::Stopping => Self::Stopping,
            RemoteServerStatus::Sleeping => Self::Sleeping,
            RemoteServerStatus::Unavailable => Self::Unavailable,
            RemoteServerStatus::Stale => Self::Stale,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub enum RemoteActionCategory {
    List,
    ViewStatus,
    SubscribeMetrics,
    Start,
    Stop,
    Sleep,
    Restart,
    SubscribeLogs,
    ConsoleCommand,
    PlayerAdmin,
}

impl From<ActionCategory> for RemoteActionCategory {
    fn from(action: ActionCategory) -> Self {
        match action {
            ActionCategory::List => Self::List,
            ActionCategory::ViewStatus => Self::ViewStatus,
            ActionCategory::SubscribeMetrics => Self::SubscribeMetrics,
            ActionCategory::Start => Self::Start,
            ActionCategory::Stop => Self::Stop,
            ActionCategory::Sleep => Self::Sleep,
            ActionCategory::Restart => Self::Restart,
            ActionCategory::SubscribeLogs => Self::SubscribeLogs,
            ActionCategory::ConsoleCommand => Self::ConsoleCommand,
            ActionCategory::PlayerAdmin => Self::PlayerAdmin,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct RemoteServerSummary {
    pub server_id: String,
    pub display_name: String,
    pub lifecycle_state: RemoteServerLifecycleState,
    pub effective_grant: RemoteGrantLevel,
    pub supported_actions: Vec<RemoteActionCategory>,
}

impl From<ServerSummary> for RemoteServerSummary {
    fn from(summary: ServerSummary) -> Self {
        Self {
            server_id: summary.server_id.into(),
            display_name: summary.display_name,
            lifecycle_state: summary.lifecycle_state.into(),
            effective_grant: summary.effective_grant.into(),
            supported_actions: summary.supported_actions.iter().map(Into::into).collect(),
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct RemoteServersPage {
    pub session_id: String,
    pub peer_id: String,
    pub servers: Vec<RemoteServerSummary>,
    pub next_cursor: Option<String>,
    pub grant_revision: String,
    pub authorized: bool,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct RemoteServerMetrics {
    pub sample_time_unix_ms: u64,
    pub cpu_percent: f64,
    pub memory_mb: f64,
    pub tps: Option<f64>,
    pub online_players: Option<u32>,
}

impl From<ServerMetrics> for RemoteServerMetrics {
    fn from(metrics: ServerMetrics) -> Self {
        Self {
            sample_time_unix_ms: metrics.sample_time_unix_ms,
            cpu_percent: metrics.cpu_percent,
            memory_mb: metrics.memory_mb,
            tps: metrics.tps,
            online_players: metrics.online_players,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub enum RemoteSubscriptionKind {
    Status,
    Metrics,
    Logs,
}

impl From<RemoteSubscriptionKind> for AppSubscriptionKind {
    fn from(kind: RemoteSubscriptionKind) -> Self {
        match kind {
            RemoteSubscriptionKind::Status => Self::Status,
            RemoteSubscriptionKind::Metrics => Self::Metrics,
            RemoteSubscriptionKind::Logs => Self::Logs,
        }
    }
}

impl From<AppSubscriptionKind> for RemoteSubscriptionKind {
    fn from(kind: AppSubscriptionKind) -> Self {
        match kind {
            AppSubscriptionKind::Status => Self::Status,
            AppSubscriptionKind::Metrics => Self::Metrics,
            AppSubscriptionKind::Logs => Self::Logs,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Type)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum RemoteSubscriptionBaseline {
    #[serde(rename_all = "camelCase")]
    Status {
        summary: RemoteServerSummary,
    },
    #[serde(rename_all = "camelCase")]
    Metrics {
        summary: RemoteServerSummary,
        metrics: Option<RemoteServerMetrics>,
    },
    Logs,
}

impl From<RemoteSubscriptionBaselineData> for RemoteSubscriptionBaseline {
    fn from(baseline: RemoteSubscriptionBaselineData) -> Self {
        match baseline {
            RemoteSubscriptionBaselineData::Status { summary } => Self::Status {
                summary: summary.into(),
            },
            RemoteSubscriptionBaselineData::Metrics { summary, metrics } => Self::Metrics {
                summary: summary.into(),
                metrics: metrics.map(Into::into),
            },
            RemoteSubscriptionBaselineData::Logs => Self::Logs,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct RemoteSubscribeResult {
    pub subscription_id: String,
    pub session_id: String,
    pub server_id: String,
    pub kind: RemoteSubscriptionKind,
    pub baseline_cursor: u64,
    pub baseline: RemoteSubscriptionBaseline,
}

impl From<RemoteSubscribeOutcome> for RemoteSubscribeResult {
    fn from(outcome: RemoteSubscribeOutcome) -> Self {
        Self {
            subscription_id: outcome.subscription_id.into(),
            session_id: outcome.session_id.to_string(),
            server_id: outcome.server_id.into(),
            kind: outcome.kind.into(),
            baseline_cursor: outcome.baseline_cursor,
            baseline: outcome.baseline.into(),
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub enum RemoteStreamLogSeverity {
    Info,
    Warn,
    Error,
}

impl From<RemoteLogSeverity> for RemoteStreamLogSeverity {
    fn from(severity: RemoteLogSeverity) -> Self {
        match severity {
            RemoteLogSeverity::Info => Self::Info,
            RemoteLogSeverity::Warn => Self::Warn,
            RemoteLogSeverity::Error => Self::Error,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub enum RemoteStreamErrorCode {
    IncompatibleVersion,
    InvalidInput,
    Unavailable,
    Denied,
    Unsupported,
    Busy,
    RateLimited,
    Disconnected,
    Timeout,
    StorageFailure,
    UncertainOutcome,
    ProtocolViolation,
}

impl From<RemoteStreamErrorKind> for RemoteStreamErrorCode {
    fn from(kind: RemoteStreamErrorKind) -> Self {
        match kind {
            RemoteStreamErrorKind::IncompatibleVersion => Self::IncompatibleVersion,
            RemoteStreamErrorKind::InvalidInput => Self::InvalidInput,
            RemoteStreamErrorKind::Unavailable => Self::Unavailable,
            RemoteStreamErrorKind::Denied => Self::Denied,
            RemoteStreamErrorKind::Unsupported => Self::Unsupported,
            RemoteStreamErrorKind::Busy => Self::Busy,
            RemoteStreamErrorKind::RateLimited => Self::RateLimited,
            RemoteStreamErrorKind::Disconnected => Self::Disconnected,
            RemoteStreamErrorKind::Timeout => Self::Timeout,
            RemoteStreamErrorKind::StorageFailure => Self::StorageFailure,
            RemoteStreamErrorKind::UncertainOutcome => Self::UncertainOutcome,
            RemoteStreamErrorKind::ProtocolViolation => Self::ProtocolViolation,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Type)]
#[serde(tag = "type", rename_all = "camelCase")]
pub enum RemoteStreamPayload {
    #[serde(rename_all = "camelCase")]
    StatusChanged {
        lifecycle_state: RemoteServerLifecycleState,
        coalesced: bool,
    },
    #[serde(rename_all = "camelCase")]
    StatusReconciled { summary: RemoteServerSummary },
    #[serde(rename_all = "camelCase")]
    MetricsSample {
        metrics: Option<RemoteServerMetrics>,
        coalesced: bool,
    },
    #[serde(rename_all = "camelCase")]
    MetricsReconciled {
        metrics: Option<RemoteServerMetrics>,
    },
    #[serde(rename_all = "camelCase")]
    LogLine {
        severity: RemoteStreamLogSeverity,
        text: String,
        truncated: bool,
    },
    #[serde(rename_all = "camelCase")]
    LogGap { dropped_count: u64 },
    #[serde(rename_all = "camelCase")]
    Closed {
        error: Option<RemoteStreamErrorCode>,
    },
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct RemoteStreamEvent {
    pub session_id: String,
    pub subscription_id: String,
    pub server_id: String,
    pub kind: RemoteSubscriptionKind,
    pub sequence: u64,
    pub payload: RemoteStreamPayload,
}

impl From<RemoteStreamNotice> for RemoteStreamEvent {
    fn from(notice: RemoteStreamNotice) -> Self {
        let payload = match notice.payload {
            RemoteStreamNoticePayload::StatusChanged {
                lifecycle_state,
                coalesced,
            } => RemoteStreamPayload::StatusChanged {
                lifecycle_state: lifecycle_state.into(),
                coalesced,
            },
            RemoteStreamNoticePayload::StatusReconciled { summary } => {
                RemoteStreamPayload::StatusReconciled {
                    summary: summary.into(),
                }
            }
            RemoteStreamNoticePayload::MetricsSample { metrics, coalesced } => {
                RemoteStreamPayload::MetricsSample {
                    metrics: metrics.map(Into::into),
                    coalesced,
                }
            }
            RemoteStreamNoticePayload::MetricsReconciled { metrics } => {
                RemoteStreamPayload::MetricsReconciled {
                    metrics: metrics.map(Into::into),
                }
            }
            RemoteStreamNoticePayload::LogLine {
                severity,
                text,
                truncated,
            } => RemoteStreamPayload::LogLine {
                severity: severity.into(),
                text,
                truncated,
            },
            RemoteStreamNoticePayload::LogGap { dropped_count } => {
                RemoteStreamPayload::LogGap { dropped_count }
            }
            RemoteStreamNoticePayload::Closed { error } => RemoteStreamPayload::Closed {
                error: error.map(Into::into),
            },
        };
        Self {
            session_id: notice.session_id.to_string(),
            subscription_id: notice.subscription_id.into(),
            server_id: notice.server_id.into(),
            kind: notice.kind.into(),
            sequence: notice.sequence,
            payload,
        }
    }
}

/// Fixed player administration actions exposed on the remote Admin IPC surface.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub enum RemotePlayerAdminVerb {
    Kick,
    Ban,
    Pardon,
    WhitelistAdd,
    WhitelistRemove,
    Op,
    Deop,
}

impl From<RemotePlayerAdminVerb> for PlayerAdminVerb {
    fn from(verb: RemotePlayerAdminVerb) -> Self {
        match verb {
            RemotePlayerAdminVerb::Kick => Self::Kick,
            RemotePlayerAdminVerb::Ban => Self::Ban,
            RemotePlayerAdminVerb::Pardon => Self::Pardon,
            RemotePlayerAdminVerb::WhitelistAdd => Self::WhitelistAdd,
            RemotePlayerAdminVerb::WhitelistRemove => Self::WhitelistRemove,
            RemotePlayerAdminVerb::Op => Self::Op,
            RemotePlayerAdminVerb::Deop => Self::Deop,
        }
    }
}

/// D2–D4 remote mutation action union.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum RemoteMutationAction {
    Start,
    Stop,
    Sleep,
    Restart,
    #[serde(rename_all = "camelCase")]
    ConsoleCommand {
        command: String,
    },
    #[serde(rename_all = "camelCase")]
    PlayerAdmin {
        verb: RemotePlayerAdminVerb,
        target: String,
    },
}

impl TryFrom<RemoteMutationAction> for MutationAction {
    type Error = MutationValidationError;

    fn try_from(action: RemoteMutationAction) -> Result<Self, Self::Error> {
        match action {
            RemoteMutationAction::Start => Ok(Self::Start),
            RemoteMutationAction::Stop => Ok(Self::Stop),
            RemoteMutationAction::Sleep => Ok(Self::Sleep),
            RemoteMutationAction::Restart => Ok(Self::Restart),
            RemoteMutationAction::ConsoleCommand { command } => {
                let validated = ValidatedConsoleCommand::new(command)?;
                Ok(Self::ConsoleCommand { command: validated })
            }
            RemoteMutationAction::PlayerAdmin { verb, target } => {
                let validated = ValidatedPlayerTarget::new(target)?;
                Ok(Self::PlayerAdmin {
                    verb: verb.into(),
                    target: validated,
                })
            }
        }
    }
}

/// Explicit outcome qualification separating console delivery from verified in-game enforcement.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub enum RemoteOperationOutcomeDetail {
    CommandDelivered,
}

impl From<OperationOutcomeDetail> for RemoteOperationOutcomeDetail {
    fn from(detail: OperationOutcomeDetail) -> Self {
        match detail {
            OperationOutcomeDetail::CommandDelivered => Self::CommandDelivered,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub enum RemoteOperationFailureKind {
    Busy,
    Conflict,
    Unavailable,
    Unsupported,
    Rejected,
    Timeout,
    ExecutionFailed,
}

impl From<EffectFailureKind> for RemoteOperationFailureKind {
    fn from(kind: EffectFailureKind) -> Self {
        match kind {
            EffectFailureKind::Busy => Self::Busy,
            EffectFailureKind::Conflict => Self::Conflict,
            EffectFailureKind::Unavailable => Self::Unavailable,
            EffectFailureKind::Unsupported => Self::Unsupported,
            EffectFailureKind::Rejected => Self::Rejected,
            EffectFailureKind::Timeout => Self::Timeout,
            EffectFailureKind::ExecutionFailed => Self::ExecutionFailed,
        }
    }
}

impl From<RemoteOperationFailureKind> for EffectFailureKind {
    fn from(kind: RemoteOperationFailureKind) -> Self {
        match kind {
            RemoteOperationFailureKind::Busy => Self::Busy,
            RemoteOperationFailureKind::Conflict => Self::Conflict,
            RemoteOperationFailureKind::Unavailable => Self::Unavailable,
            RemoteOperationFailureKind::Unsupported => Self::Unsupported,
            RemoteOperationFailureKind::Rejected => Self::Rejected,
            RemoteOperationFailureKind::Timeout => Self::Timeout,
            RemoteOperationFailureKind::ExecutionFailed => Self::ExecutionFailed,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum RemoteOperationStatus {
    Pending,
    Succeeded,
    #[serde(rename_all = "camelCase")]
    Failed {
        reason: RemoteOperationFailureKind,
    },
    #[serde(rename_all = "camelCase")]
    Partial {
        reason: RemoteOperationFailureKind,
    },
    Denied,
    Cancelled,
    Uncertain,
}

impl From<OperationStatus> for RemoteOperationStatus {
    fn from(status: OperationStatus) -> Self {
        match status {
            OperationStatus::Pending => Self::Pending,
            OperationStatus::Succeeded => Self::Succeeded,
            OperationStatus::Failed { reason } => Self::Failed {
                reason: reason.into(),
            },
            OperationStatus::Partial { reason } => Self::Partial {
                reason: reason.into(),
            },
            OperationStatus::Denied => Self::Denied,
            OperationStatus::Cancelled => Self::Cancelled,
            OperationStatus::Uncertain => Self::Uncertain,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct RemoteOperationResult {
    pub session_id: String,
    pub peer_id: String,
    pub operation_id: String,
    pub server_id: String,
    pub action_category: RemoteActionCategory,
    pub status: RemoteOperationStatus,
    pub outcome_detail: Option<RemoteOperationOutcomeDetail>,
    pub issued_at_unix_ms: u64,
    pub created_at_unix_ms: u64,
    pub expires_at_unix_ms: u64,
    pub updated_at_unix_ms: u64,
}

impl RemoteOperationResult {
    pub(crate) fn from_snapshot(session_id: String, snapshot: OperationSnapshot) -> Self {
        Self {
            session_id,
            peer_id: snapshot.peer_id.into(),
            operation_id: snapshot.operation_id.into(),
            server_id: snapshot.server_id.into(),
            action_category: snapshot.action_category.into(),
            status: snapshot.status.into(),
            outcome_detail: snapshot.outcome_detail.map(Into::into),
            issued_at_unix_ms: snapshot.issued_at_unix_ms,
            created_at_unix_ms: snapshot.created_at_unix_ms,
            expires_at_unix_ms: snapshot.expires_at_unix_ms,
            updated_at_unix_ms: snapshot.updated_at_unix_ms,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct RemoteUnresolvedOperation {
    pub peer_id: String,
    pub operation_id: String,
    pub server_id: String,
    pub action_category: RemoteActionCategory,
    pub status: RemoteOperationStatus,
    pub outcome_detail: Option<RemoteOperationOutcomeDetail>,
    pub issued_at_unix_ms: u64,
    pub created_at_unix_ms: u64,
    pub expires_at_unix_ms: u64,
    pub updated_at_unix_ms: u64,
}

impl From<OperationSnapshot> for RemoteUnresolvedOperation {
    fn from(snapshot: OperationSnapshot) -> Self {
        Self {
            peer_id: snapshot.peer_id.into(),
            operation_id: snapshot.operation_id.into(),
            server_id: snapshot.server_id.into(),
            action_category: snapshot.action_category.into(),
            status: snapshot.status.into(),
            outcome_detail: snapshot.outcome_detail.map(Into::into),
            issued_at_unix_ms: snapshot.issued_at_unix_ms,
            created_at_unix_ms: snapshot.created_at_unix_ms,
            expires_at_unix_ms: snapshot.expires_at_unix_ms,
            updated_at_unix_ms: snapshot.updated_at_unix_ms,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(tag = "kind", rename_all = "camelCase")]
#[allow(clippy::enum_variant_names)]
pub enum RemoteReconciliationResolution {
    ConfirmedSucceeded,
    #[serde(rename_all = "camelCase")]
    ConfirmedFailed {
        reason: RemoteOperationFailureKind,
    },
    #[serde(rename_all = "camelCase")]
    ConfirmedPartial {
        reason: RemoteOperationFailureKind,
    },
    ConfirmedNotExecuted,
}

impl From<RemoteReconciliationResolution> for ReconciliationResolution {
    fn from(resolution: RemoteReconciliationResolution) -> Self {
        match resolution {
            RemoteReconciliationResolution::ConfirmedSucceeded => Self::ConfirmedSucceeded,
            RemoteReconciliationResolution::ConfirmedFailed { reason } => Self::ConfirmedFailed {
                reason: reason.into(),
            },
            RemoteReconciliationResolution::ConfirmedPartial { reason } => Self::ConfirmedPartial {
                reason: reason.into(),
            },
            RemoteReconciliationResolution::ConfirmedNotExecuted => Self::ConfirmedNotExecuted,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub enum RemoteAuditOutcome {
    Accepted,
    Succeeded,
    Failed,
    Partial,
    Denied,
    Cancelled,
    Uncertain,
}

impl From<AuditOutcome> for RemoteAuditOutcome {
    fn from(outcome: AuditOutcome) -> Self {
        match outcome {
            AuditOutcome::Accepted => Self::Accepted,
            AuditOutcome::Succeeded => Self::Succeeded,
            AuditOutcome::Failed => Self::Failed,
            AuditOutcome::Partial => Self::Partial,
            AuditOutcome::Denied => Self::Denied,
            AuditOutcome::Cancelled => Self::Cancelled,
            AuditOutcome::Uncertain => Self::Uncertain,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct RemoteAuditEntry {
    pub id: String,
    pub timestamp_unix_ms: u64,
    pub last_seen_unix_ms: u64,
    pub peer_id: String,
    pub server_id: Option<String>,
    pub operation_id: Option<String>,
    pub action_category: RemoteActionCategory,
    pub outcome: RemoteAuditOutcome,
    pub repeat_count: u64,
}

impl From<AuditEntry> for RemoteAuditEntry {
    fn from(entry: AuditEntry) -> Self {
        Self {
            id: entry.id.to_string(),
            timestamp_unix_ms: entry.timestamp_unix_ms,
            last_seen_unix_ms: entry.last_seen_unix_ms,
            peer_id: entry.peer_id.into(),
            server_id: entry.server_id.map(Into::into),
            operation_id: entry.operation_id.map(Into::into),
            action_category: entry.action_category.into(),
            outcome: entry.outcome.into(),
            repeat_count: entry.repeat_count,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct RemoteAuditPage {
    pub entries: Vec<RemoteAuditEntry>,
    pub next_cursor: Option<String>,
    pub total_retained: u32,
}

impl From<AuditPage> for RemoteAuditPage {
    fn from(page: AuditPage) -> Self {
        Self {
            entries: page.entries.into_iter().map(Into::into).collect(),
            next_cursor: page.next_cursor.map(String::from),
            total_retained: u32::try_from(page.total_retained).unwrap_or(u32::MAX),
        }
    }
}
