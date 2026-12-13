use std::fmt;
use std::str::FromStr;

use serde::{Deserialize, Serialize};

use super::wire::{
    RemoteServerStatus, RemoteWireError, ServerMetrics, ServerSummary, CONTROL_PROTOCOL_VERSION,
};
use crate::protocol::{MAX_FRAME_BYTES, MAX_LOG_LINE_BYTES};

/// Maximum length of a `SubscriptionId` in UTF-8 bytes.
pub const MAX_SUBSCRIPTION_ID_LEN: usize = 64;

/// Explicit suffix appended when an oversized log display line is truncated.
pub const LOG_TRUNCATION_MARKER: &str = "... [truncated]";

/// Validated subscription identifier scoped to one control session or host hub.
#[derive(Debug, Clone, PartialEq, Eq, PartialOrd, Ord, Hash, Serialize, Deserialize)]
#[serde(try_from = "String", into = "String")]
pub struct SubscriptionId(String);

impl SubscriptionId {
    pub fn new(value: impl Into<String>) -> Result<Self, &'static str> {
        let value = value.into();
        if value.is_empty() || value.len() > MAX_SUBSCRIPTION_ID_LEN {
            return Err("subscription_id length out of bounds");
        }
        if !value
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'-' | b'_'))
        {
            return Err("subscription_id contains disallowed characters");
        }
        Ok(Self(value))
    }

    pub fn from_u64(seq: u64) -> Self {
        Self(format!("sub-{seq}"))
    }

    pub fn as_str(&self) -> &str {
        &self.0
    }
}

impl fmt::Display for SubscriptionId {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        formatter.write_str(&self.0)
    }
}

impl From<SubscriptionId> for String {
    fn from(value: SubscriptionId) -> Self {
        value.0
    }
}

impl TryFrom<String> for SubscriptionId {
    type Error = &'static str;

    fn try_from(value: String) -> Result<Self, Self::Error> {
        Self::new(value)
    }
}

impl FromStr for SubscriptionId {
    type Err = &'static str;

    fn from_str(value: &str) -> Result<Self, Self::Err> {
        Self::new(value)
    }
}

/// Severity projected for live remote log lines.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum RemoteLogSeverity {
    Info,
    Warn,
    Error,
}

impl RemoteLogSeverity {
    pub fn from_level_str(level: &str) -> Self {
        if level.eq_ignore_ascii_case("warn") || level.eq_ignore_ascii_case("warning") {
            return Self::Warn;
        }
        if level.eq_ignore_ascii_case("error") {
            return Self::Error;
        }
        Self::Info
    }
}

/// Initial baseline payload returned synchronously in `SubscriptionAccepted`.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase", deny_unknown_fields)]
pub enum SubscriptionBaseline {
    Status {
        summary: ServerSummary,
    },
    Metrics {
        summary: ServerSummary,
        metrics: Option<ServerMetrics>,
    },
    Logs,
}

impl SubscriptionBaseline {
    pub fn validate(&self) -> Result<(), RemoteWireError> {
        match self {
            Self::Status { summary } => summary
                .validate()
                .map_err(|_| RemoteWireError::InvalidInput),
            Self::Metrics { summary, metrics } => {
                summary
                    .validate()
                    .map_err(|_| RemoteWireError::InvalidInput)?;
                if let Some(metrics) = metrics {
                    metrics
                        .validate()
                        .map_err(|_| RemoteWireError::InvalidInput)?;
                }
                Ok(())
            }
            Self::Logs => Ok(()),
        }
    }
}

/// Bounded streaming frame emitted from host to client on an active subscription bi-stream.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct StreamFrameEnvelope {
    pub version: u16,
    pub subscription_id: SubscriptionId,
    pub sequence: u64,
    pub event: StreamEvent,
}

impl StreamFrameEnvelope {
    pub fn new(subscription_id: SubscriptionId, sequence: u64, event: StreamEvent) -> Self {
        Self {
            version: CONTROL_PROTOCOL_VERSION,
            subscription_id,
            sequence,
            event,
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
        let probe: StreamVersionProbe =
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
        if self.sequence == 0 {
            return Err(RemoteWireError::InvalidInput);
        }
        self.event.validate()
    }
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct StreamVersionProbe {
    version: u16,
}

/// Typed live stream events delivered after `SubscriptionAccepted`.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(tag = "type", rename_all = "camelCase", deny_unknown_fields)]
pub enum StreamEvent {
    StatusChanged {
        lifecycle_state: RemoteServerStatus,
        #[serde(default)]
        coalesced: bool,
    },
    MetricsSample {
        metrics: Option<ServerMetrics>,
        #[serde(default)]
        coalesced: bool,
    },
    LogLine {
        severity: RemoteLogSeverity,
        text: String,
        #[serde(default)]
        truncated: bool,
    },
    LogGap {
        dropped_count: u64,
    },
    Closed {
        #[serde(default, skip_serializing_if = "Option::is_none")]
        error: Option<RemoteWireError>,
    },
}

impl StreamEvent {
    pub fn validate(&self) -> Result<(), RemoteWireError> {
        match self {
            Self::StatusChanged { .. } | Self::Closed { .. } => Ok(()),
            Self::MetricsSample {
                metrics: Some(metrics),
                ..
            } => metrics
                .validate()
                .map_err(|_| RemoteWireError::InvalidInput),
            Self::MetricsSample { metrics: None, .. } => Ok(()),
            Self::LogLine { text, .. } => {
                if text.len() > MAX_LOG_LINE_BYTES || has_disallowed_log_control_chars(text) {
                    return Err(RemoteWireError::InvalidInput);
                }
                Ok(())
            }
            Self::LogGap { dropped_count } => {
                if *dropped_count == 0 {
                    return Err(RemoteWireError::InvalidInput);
                }
                Ok(())
            }
        }
    }
}

/// Client-to-host control frame sent over an open subscription bi-stream.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct StreamClientControl {
    pub version: u16,
    pub action: StreamClientAction,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum StreamClientAction {
    Unsubscribe,
}

impl StreamClientControl {
    pub fn unsubscribe() -> Self {
        Self {
            version: CONTROL_PROTOCOL_VERSION,
            action: StreamClientAction::Unsubscribe,
        }
    }

    pub fn encode(&self) -> Result<Vec<u8>, RemoteWireError> {
        if self.version != CONTROL_PROTOCOL_VERSION {
            return Err(RemoteWireError::IncompatibleVersion);
        }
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
        let probe: StreamVersionProbe =
            serde_json::from_slice(bytes).map_err(|_| RemoteWireError::InvalidInput)?;
        if probe.version != CONTROL_PROTOCOL_VERSION {
            return Err(RemoteWireError::IncompatibleVersion);
        }
        let control: Self =
            serde_json::from_slice(bytes).map_err(|_| RemoteWireError::InvalidInput)?;
        if control.version != CONTROL_PROTOCOL_VERSION {
            return Err(RemoteWireError::IncompatibleVersion);
        }
        Ok(control)
    }
}

fn has_disallowed_log_control_chars(text: &str) -> bool {
    text.chars()
        .any(|ch| ch == '\0' || (ch.is_control() && ch != '\t'))
}

/// Sanitizes untrusted display log text and truncates lines exceeding [`MAX_LOG_LINE_BYTES`]
/// cleanly on a valid UTF-8 scalar boundary with an explicit [`LOG_TRUNCATION_MARKER`].
pub fn sanitize_and_truncate_log_line(raw: &str) -> (String, bool) {
    let cleaned: String = raw
        .chars()
        .filter(|ch| *ch != '\0' && (!ch.is_control() || *ch == '\t'))
        .collect();
    if cleaned.len() <= MAX_LOG_LINE_BYTES {
        return (cleaned, false);
    }

    let max_prefix = MAX_LOG_LINE_BYTES.saturating_sub(LOG_TRUNCATION_MARKER.len());
    let mut end = 0usize;
    for (idx, ch) in cleaned.char_indices() {
        let next = idx + ch.len_utf8();
        if next > max_prefix {
            break;
        }
        end = next;
    }
    let mut out = cleaned[..end].to_owned();
    out.push_str(LOG_TRUNCATION_MARKER);
    (out, true)
}

/// Reconciles buffered events captured before/during baseline reading by discarding any
/// event at or before `baseline_cursor` and preserving strictly newer events in order.
pub fn reconcile_events_after_cursor<T>(
    baseline_cursor: u64,
    buffered: impl IntoIterator<Item = (u64, T)>,
) -> Vec<(u64, T)> {
    buffered
        .into_iter()
        .filter(|(seq, _)| *seq > baseline_cursor)
        .collect()
}
