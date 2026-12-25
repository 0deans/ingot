use std::fmt;
use std::str::FromStr;

use ring::hmac;
use serde::{Deserialize, Serialize};

use super::error::MutationValidationError;
use super::ids::{update_len_prefixed, OperationId};
use crate::action::ActionCategory;
use crate::ids::{PeerId, ServerId};
use crate::protocol::MAX_COMMAND_BYTES;
use crate::transport::BoxFuture;
use crate::trust_store::GrantRevision;

/// Maximum UTF-8 byte length for a validated player target identifier.
pub const MAX_PLAYER_TARGET_LEN: usize = 64;

/// Maximum UTF-8 byte length for a Minecraft username target.
pub const MAX_PLAYER_USERNAME_LEN: usize = 32;

/// Validated single-line console command payload bounded by [`MAX_COMMAND_BYTES`].
///
/// Redacts the command body from `Debug` output so logs never expose secret arguments.
#[derive(Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(try_from = "String", into = "String")]
pub struct ValidatedConsoleCommand(String);

impl ValidatedConsoleCommand {
    pub fn new(value: impl Into<String>) -> Result<Self, MutationValidationError> {
        let value = value.into();
        if value.trim().is_empty() {
            return Err(MutationValidationError::EmptyCommand);
        }
        if value.len() > MAX_COMMAND_BYTES {
            return Err(MutationValidationError::CommandTooLong {
                max: MAX_COMMAND_BYTES,
                actual: value.len(),
            });
        }
        if value
            .chars()
            .any(|ch| ch == '\0' || ch == '\r' || ch == '\n' || ch.is_control())
        {
            return Err(MutationValidationError::InvalidCommandCharacters);
        }
        if value.trim_start().starts_with('/') {
            return Err(MutationValidationError::LeadingSlashNotAllowed);
        }
        Ok(Self(value))
    }

    pub fn as_str(&self) -> &str {
        &self.0
    }
}

impl fmt::Debug for ValidatedConsoleCommand {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        formatter.write_str("ValidatedConsoleCommand([REDACTED])")
    }
}

impl From<ValidatedConsoleCommand> for String {
    fn from(value: ValidatedConsoleCommand) -> Self {
        value.0
    }
}

impl TryFrom<String> for ValidatedConsoleCommand {
    type Error = MutationValidationError;

    fn try_from(value: String) -> Result<Self, Self::Error> {
        Self::new(value)
    }
}

impl TryFrom<&str> for ValidatedConsoleCommand {
    type Error = MutationValidationError;

    fn try_from(value: &str) -> Result<Self, Self::Error> {
        Self::new(value)
    }
}

impl FromStr for ValidatedConsoleCommand {
    type Err = MutationValidationError;

    fn from_str(value: &str) -> Result<Self, Self::Err> {
        Self::new(value)
    }
}

/// Validated player target name or UUID token without whitespace, control chars, or separators.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(try_from = "String", into = "String")]
pub struct ValidatedPlayerTarget(String);

impl ValidatedPlayerTarget {
    pub fn new(value: impl Into<String>) -> Result<Self, MutationValidationError> {
        let value = value.into();
        if value.is_empty() {
            return Err(MutationValidationError::EmptyPlayerTarget);
        }
        if value.len() > MAX_PLAYER_TARGET_LEN {
            return Err(MutationValidationError::PlayerTargetTooLong {
                max: MAX_PLAYER_TARGET_LEN,
                actual: value.len(),
            });
        }
        if value.chars().any(is_disallowed_player_target_char) {
            return Err(MutationValidationError::InvalidPlayerTargetCharacters);
        }
        if !is_valid_player_target_token(&value) {
            return Err(MutationValidationError::InvalidPlayerTargetFormat);
        }
        Ok(Self(value))
    }

    pub fn as_str(&self) -> &str {
        &self.0
    }

    pub fn is_username(&self) -> bool {
        is_valid_minecraft_username(&self.0)
    }

    pub fn is_uuid(&self) -> bool {
        is_valid_hyphenated_uuid(&self.0)
    }
}

fn is_disallowed_player_target_char(ch: char) -> bool {
    ch.is_control() || ch.is_whitespace() || matches!(ch, '/' | '\\' | '\0' | ';' | '&' | '|')
}

fn is_valid_player_target_token(value: &str) -> bool {
    is_valid_minecraft_username(value) || is_valid_hyphenated_uuid(value)
}

fn is_valid_minecraft_username(value: &str) -> bool {
    !value.is_empty()
        && value.len() <= MAX_PLAYER_USERNAME_LEN
        && value
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || byte == b'_')
}

fn is_valid_hyphenated_uuid(value: &str) -> bool {
    let bytes = value.as_bytes();
    if bytes.len() != 36 {
        return false;
    }
    for (idx, byte) in bytes.iter().enumerate() {
        if matches!(idx, 8 | 13 | 18 | 23) {
            if *byte != b'-' {
                return false;
            }
        } else if !byte.is_ascii_hexdigit() {
            return false;
        }
    }
    true
}

impl From<ValidatedPlayerTarget> for String {
    fn from(value: ValidatedPlayerTarget) -> Self {
        value.0
    }
}

impl TryFrom<String> for ValidatedPlayerTarget {
    type Error = MutationValidationError;

    fn try_from(value: String) -> Result<Self, Self::Error> {
        Self::new(value)
    }
}

impl TryFrom<&str> for ValidatedPlayerTarget {
    type Error = MutationValidationError;

    fn try_from(value: &str) -> Result<Self, Self::Error> {
        Self::new(value)
    }
}

impl FromStr for ValidatedPlayerTarget {
    type Err = MutationValidationError;

    fn from_str(value: &str) -> Result<Self, Self::Err> {
        Self::new(value)
    }
}

/// Fixed player administration verbs supported by remote Admin actions.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum PlayerAdminVerb {
    Kick,
    Ban,
    Pardon,
    WhitelistAdd,
    WhitelistRemove,
    Op,
    Deop,
}

impl PlayerAdminVerb {
    const fn tag_byte(self) -> u8 {
        match self {
            Self::Kick => 1,
            Self::Ban => 2,
            Self::Pardon => 3,
            Self::WhitelistAdd => 4,
            Self::WhitelistRemove => 5,
            Self::Op => 6,
            Self::Deop => 7,
        }
    }
}

/// Typed mutation payload validated and bound into [`super::PayloadFingerprint`].
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase", deny_unknown_fields)]
pub enum MutationAction {
    Start,
    Stop,
    Sleep,
    Restart,
    ConsoleCommand {
        command: ValidatedConsoleCommand,
    },
    PlayerAdmin {
        verb: PlayerAdminVerb,
        target: ValidatedPlayerTarget,
    },
}

impl MutationAction {
    pub const fn category(&self) -> ActionCategory {
        match self {
            Self::Start => ActionCategory::Start,
            Self::Stop => ActionCategory::Stop,
            Self::Sleep => ActionCategory::Sleep,
            Self::Restart => ActionCategory::Restart,
            Self::ConsoleCommand { .. } => ActionCategory::ConsoleCommand,
            Self::PlayerAdmin { .. } => ActionCategory::PlayerAdmin,
        }
    }

    pub fn validate(&self) -> Result<(), MutationValidationError> {
        match self {
            Self::Start | Self::Stop | Self::Sleep | Self::Restart => Ok(()),
            Self::ConsoleCommand { command } => {
                let _ = ValidatedConsoleCommand::new(command.as_str())?;
                Ok(())
            }
            Self::PlayerAdmin { target, .. } => {
                let _ = ValidatedPlayerTarget::new(target.as_str())?;
                Ok(())
            }
        }
    }

    pub(super) fn write_canonical_bytes(&self, ctx: &mut hmac::Context) {
        match self {
            Self::Start => ctx.update(&[1]),
            Self::Stop => ctx.update(&[2]),
            Self::Sleep => ctx.update(&[3]),
            Self::Restart => ctx.update(&[4]),
            Self::ConsoleCommand { command } => {
                ctx.update(&[5]);
                update_len_prefixed(ctx, command.as_str().as_bytes());
            }
            Self::PlayerAdmin { verb, target } => {
                ctx.update(&[6, verb.tag_byte()]);
                update_len_prefixed(ctx, target.as_str().as_bytes());
            }
        }
    }
}

/// Bounded failure category reported by an effect executor without exposing raw internal error text.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum EffectFailureKind {
    Busy,
    Conflict,
    Unavailable,
    Unsupported,
    Rejected,
    Timeout,
    ExecutionFailed,
}

/// Typed result returned by a host effect adapter after dispatch.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase", deny_unknown_fields)]
pub enum EffectOutcome {
    Succeeded,
    Failed { reason: EffectFailureKind },
    Partial { reason: EffectFailureKind },
    Uncertain,
}

use std::sync::Arc;

/// Mid-effect authorization and operation-ownership recheck invoked before multi-step
/// effects (such as guarded restart) start a new server process.
pub trait PreStartAuthCheck: Send + Sync {
    fn verify_pre_start(
        &self,
        action: ActionCategory,
    ) -> BoxFuture<'_, Result<GrantRevision, EffectFailureKind>>;
}

/// Context passed to [`OperationEffectExecutor::execute`] after authorization and intent persistence.
#[derive(Clone)]
pub struct EffectExecutionContext {
    pub peer_id: PeerId,
    pub server_id: ServerId,
    pub operation_id: OperationId,
    pub action: MutationAction,
    pub grant_revision: GrantRevision,
    pub pre_start_check: Option<Arc<dyn PreStartAuthCheck>>,
}

impl fmt::Debug for EffectExecutionContext {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        formatter
            .debug_struct("EffectExecutionContext")
            .field("peer_id", &self.peer_id)
            .field("server_id", &self.server_id)
            .field("operation_id", &self.operation_id)
            .field("action", &self.action)
            .field("grant_revision", &self.grant_revision)
            .field("has_pre_start_check", &self.pre_start_check.is_some())
            .finish()
    }
}

/// Host effect execution boundary invoked after durable intent recording and auth recheck.
pub trait OperationEffectExecutor: Send + Sync {
    fn execute(&self, ctx: EffectExecutionContext) -> BoxFuture<'_, EffectOutcome>;
}
