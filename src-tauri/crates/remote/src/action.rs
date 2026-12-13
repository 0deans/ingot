use std::collections::BTreeSet;

use serde::{Deserialize, Serialize};

use crate::grant::GrantLevel;

/// Remote server action categories evaluated by host authorization.
///
/// Admin actions apply only to explicitly granted servers. No remote action
/// exists for pairing or trust-policy management, so Admin never grants them.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum ActionCategory {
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

impl ActionCategory {
    /// All remote action categories supported by the authorization model.
    pub const ALL: [Self; 10] = [
        Self::List,
        Self::ViewStatus,
        Self::SubscribeMetrics,
        Self::Start,
        Self::Stop,
        Self::Sleep,
        Self::Restart,
        Self::SubscribeLogs,
        Self::ConsoleCommand,
        Self::PlayerAdmin,
    ];

    /// Minimum cumulative grant required to execute this action.
    pub const fn required_grant(self) -> GrantLevel {
        match self {
            Self::List | Self::ViewStatus | Self::SubscribeMetrics => GrantLevel::View,
            Self::Start | Self::Stop | Self::Sleep | Self::Restart => GrantLevel::Operate,
            Self::SubscribeLogs | Self::ConsoleCommand | Self::PlayerAdmin => GrantLevel::Admin,
        }
    }
}

/// Set of [`ActionCategory`] values supported by a host or target server.
#[derive(Debug, Clone, PartialEq, Eq, Default, Serialize, Deserialize)]
pub struct SupportedActions(BTreeSet<ActionCategory>);

impl SupportedActions {
    pub fn empty() -> Self {
        Self(BTreeSet::new())
    }

    pub fn all() -> Self {
        Self(ActionCategory::ALL.into_iter().collect())
    }

    pub fn from_actions(actions: impl IntoIterator<Item = ActionCategory>) -> Self {
        Self(actions.into_iter().collect())
    }

    pub fn insert(&mut self, action: ActionCategory) -> bool {
        self.0.insert(action)
    }

    pub fn with(mut self, action: ActionCategory) -> Self {
        self.0.insert(action);
        self
    }

    pub fn contains(&self, action: ActionCategory) -> bool {
        self.0.contains(&action)
    }

    pub fn is_empty(&self) -> bool {
        self.0.is_empty()
    }

    pub fn len(&self) -> usize {
        self.0.len()
    }

    pub fn iter(&self) -> impl Iterator<Item = ActionCategory> + '_ {
        self.0.iter().copied()
    }
}

impl FromIterator<ActionCategory> for SupportedActions {
    fn from_iter<T: IntoIterator<Item = ActionCategory>>(iter: T) -> Self {
        Self::from_actions(iter)
    }
}
