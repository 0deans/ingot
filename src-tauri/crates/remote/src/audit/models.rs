use std::collections::VecDeque;
use std::fmt;
use std::str::FromStr;

use serde::{Deserialize, Serialize};

use super::error::{AuditError, AuditValidationError};
use crate::action::ActionCategory;
use crate::ids::{PeerId, ServerId};
use crate::operations::OperationId;

/// Current persisted schema version for `audit.json`.
pub const AUDIT_SCHEMA_VERSION: u32 = 1;

/// Default maximum number of retained audit entries before oldest entries rotate out.
pub const DEFAULT_AUDIT_MAX_ENTRIES: usize = 1_000;

/// Default time window (in milliseconds) for aggregating repeated denials.
pub const DEFAULT_DENIAL_AGGREGATION_WINDOW_MS: u64 = 60_000;

/// Default number of audit entries returned per page.
pub const DEFAULT_AUDIT_PAGE_LIMIT: u16 = 50;

/// Maximum number of audit entries allowed in one page.
pub const MAX_AUDIT_PAGE_LIMIT: u16 = 200;

const CURSOR_PREFIX_V1: &str = "v1:";

/// Bounded outcome recorded in the local audit log.
///
/// Intentionally contains no free-form strings so raw command bodies, logs,
/// invitation secrets, or internal error messages can never be persisted here.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum AuditOutcome {
    Accepted,
    Succeeded,
    Failed,
    Partial,
    Denied,
    Cancelled,
    Uncertain,
}

/// Configuration controlling bounded audit retention and denial aggregation.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct AuditConfig {
    pub max_entries: usize,
    pub denial_aggregation_window_ms: u64,
}

impl Default for AuditConfig {
    fn default() -> Self {
        Self {
            max_entries: DEFAULT_AUDIT_MAX_ENTRIES,
            denial_aggregation_window_ms: DEFAULT_DENIAL_AGGREGATION_WINDOW_MS,
        }
    }
}

impl AuditConfig {
    pub fn validate(&self) -> Result<(), AuditError> {
        if self.max_entries == 0 {
            return Err(AuditError::InvalidConfig(
                "max_entries must be greater than zero",
            ));
        }
        Ok(())
    }
}

/// Validated keyset pagination cursor for newest-first local audit queries.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash, Serialize, Deserialize)]
#[serde(try_from = "String", into = "String")]
pub struct AuditCursor(u64);

impl AuditCursor {
    /// Creates a cursor selecting entries strictly older than `entry_id`.
    pub fn before(entry_id: u64) -> Result<Self, AuditError> {
        if entry_id == 0 {
            return Err(AuditError::InvalidCursor);
        }
        Ok(Self(entry_id))
    }

    pub const fn before_entry_id(self) -> u64 {
        self.0
    }
}

impl fmt::Display for AuditCursor {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(formatter, "{CURSOR_PREFIX_V1}{}", self.0)
    }
}

impl From<AuditCursor> for String {
    fn from(cursor: AuditCursor) -> Self {
        cursor.to_string()
    }
}

impl TryFrom<String> for AuditCursor {
    type Error = AuditError;

    fn try_from(value: String) -> Result<Self, Self::Error> {
        Self::from_str(&value)
    }
}

impl FromStr for AuditCursor {
    type Err = AuditError;

    fn from_str(value: &str) -> Result<Self, Self::Err> {
        let raw = value
            .strip_prefix(CURSOR_PREFIX_V1)
            .ok_or(AuditError::InvalidCursor)?;
        if raw.is_empty() || raw.len() > 20 || !raw.bytes().all(|byte| byte.is_ascii_digit()) {
            return Err(AuditError::InvalidCursor);
        }
        if raw.len() > 1 && raw.starts_with('0') {
            return Err(AuditError::InvalidCursor);
        }
        let parsed = raw.parse::<u64>().map_err(|_| AuditError::InvalidCursor)?;
        Self::before(parsed)
    }
}

/// Typed input for recording an entry in the local audit log.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct AuditRecordInput {
    pub peer_id: PeerId,
    pub server_id: Option<ServerId>,
    pub operation_id: Option<OperationId>,
    pub action_category: ActionCategory,
    pub outcome: AuditOutcome,
}

/// Persisted local audit record excluding command text, logs, secrets, and raw errors.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct AuditEntry {
    pub id: u64,
    pub timestamp_unix_ms: u64,
    pub last_seen_unix_ms: u64,
    pub peer_id: PeerId,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub server_id: Option<ServerId>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub operation_id: Option<OperationId>,
    pub action_category: ActionCategory,
    pub outcome: AuditOutcome,
    pub repeat_count: u64,
}

impl AuditEntry {
    pub fn validate(&self) -> Result<(), AuditValidationError> {
        if self.id == 0 {
            return Err(AuditValidationError::ZeroEntryId);
        }
        if self.repeat_count == 0 {
            return Err(AuditValidationError::ZeroRepeatCount);
        }
        if self.last_seen_unix_ms < self.timestamp_unix_ms {
            return Err(AuditValidationError::InvalidTimestampOrder);
        }
        Ok(())
    }

    fn matches_denial_group(&self, input: &AuditRecordInput) -> bool {
        self.outcome == AuditOutcome::Denied
            && input.outcome == AuditOutcome::Denied
            && self.peer_id == input.peer_id
            && self.server_id == input.server_id
            && self.action_category == input.action_category
    }
}

/// Paginated local audit slice ordered newest-first.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct AuditPage {
    pub entries: Vec<AuditEntry>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub next_cursor: Option<AuditCursor>,
    pub total_retained: usize,
}

/// Versioned audit persistence document stored in `remote/audit.json`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct AuditState {
    pub schema_version: u32,
    pub next_entry_id: u64,
    pub entries: VecDeque<AuditEntry>,
}

impl AuditState {
    pub fn empty() -> Self {
        Self {
            schema_version: AUDIT_SCHEMA_VERSION,
            next_entry_id: 1,
            entries: VecDeque::new(),
        }
    }

    pub fn validate(&self) -> Result<(), AuditValidationError> {
        if self.schema_version == 0 {
            return Err(AuditValidationError::InvalidSchemaVersion(
                self.schema_version,
            ));
        }
        if self.schema_version > AUDIT_SCHEMA_VERSION {
            return Err(AuditValidationError::UnsupportedSchemaVersion {
                found: self.schema_version,
                supported: AUDIT_SCHEMA_VERSION,
            });
        }
        if self.next_entry_id == 0 {
            return Err(AuditValidationError::ZeroEntryId);
        }

        let mut prev_id = 0u64;
        for entry in &self.entries {
            entry.validate()?;
            if entry.id <= prev_id {
                return Err(AuditValidationError::NonMonotonicEntryIds);
            }
            if entry.id >= self.next_entry_id {
                return Err(AuditValidationError::NextEntryIdBehindEntries);
            }
            prev_id = entry.id;
        }

        Ok(())
    }

    /// Appends a new audit record or aggregates a repeated denial within the configured window.
    pub fn record_entry(
        &mut self,
        input: AuditRecordInput,
        now_unix_ms: u64,
        config: AuditConfig,
    ) -> Result<AuditEntry, AuditError> {
        config.validate()?;

        if input.outcome == AuditOutcome::Denied {
            if let Some(existing) = self.find_aggregatable_denial_mut(
                &input,
                now_unix_ms,
                config.denial_aggregation_window_ms,
            ) {
                existing.repeat_count = existing.repeat_count.saturating_add(1);
                if now_unix_ms > existing.last_seen_unix_ms {
                    existing.last_seen_unix_ms = now_unix_ms;
                }
                return Ok(existing.clone());
            }
        }

        let id = self.next_entry_id;
        self.next_entry_id = self
            .next_entry_id
            .checked_add(1)
            .ok_or(AuditValidationError::NextEntryIdBehindEntries)?;

        let entry = AuditEntry {
            id,
            timestamp_unix_ms: now_unix_ms,
            last_seen_unix_ms: now_unix_ms,
            peer_id: input.peer_id,
            server_id: input.server_id,
            operation_id: input.operation_id,
            action_category: input.action_category,
            outcome: input.outcome,
            repeat_count: 1,
        };

        while self.entries.len() >= config.max_entries {
            let _ = self.entries.pop_front();
        }
        self.entries.push_back(entry.clone());
        Ok(entry)
    }

    /// Queries retained entries newest-first starting strictly older than `cursor`.
    pub fn list_page(
        &self,
        cursor: Option<AuditCursor>,
        limit: u16,
    ) -> Result<AuditPage, AuditError> {
        if limit == 0 || limit > MAX_AUDIT_PAGE_LIMIT {
            return Err(AuditError::InvalidPageLimit {
                limit,
                max: MAX_AUDIT_PAGE_LIMIT,
            });
        }

        let limit_usize = usize::from(limit);
        let mut selected = Vec::with_capacity(limit_usize);
        let mut has_more = false;

        for entry in self.entries.iter().rev() {
            if let Some(cursor) = cursor {
                if entry.id >= cursor.before_entry_id() {
                    continue;
                }
            }
            if selected.len() < limit_usize {
                selected.push(entry.clone());
            } else {
                has_more = true;
                break;
            }
        }

        let next_cursor = if has_more {
            selected
                .last()
                .and_then(|last| AuditCursor::before(last.id).ok())
        } else {
            None
        };

        Ok(AuditPage {
            entries: selected,
            next_cursor,
            total_retained: self.entries.len(),
        })
    }

    fn find_aggregatable_denial_mut(
        &mut self,
        input: &AuditRecordInput,
        now_unix_ms: u64,
        window_ms: u64,
    ) -> Option<&mut AuditEntry> {
        for entry in self.entries.iter_mut().rev() {
            let within_window = if now_unix_ms >= entry.last_seen_unix_ms {
                now_unix_ms - entry.last_seen_unix_ms <= window_ms
            } else {
                // Minor backward clock step does not split an active burst, but stays bounded.
                entry.last_seen_unix_ms - now_unix_ms <= window_ms
            };

            if !within_window {
                break;
            }
            if entry.matches_denial_group(input) {
                return Some(entry);
            }
        }
        None
    }
}
