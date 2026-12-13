use serde::{Deserialize, Serialize};

/// Cumulative permission level granted to a paired peer for a specific server.
///
/// Variants are ordered strictly by capability:
/// `None < View < Operate < Admin`.
#[derive(
    Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash, Default, Serialize, Deserialize,
)]
#[serde(rename_all = "camelCase")]
pub enum GrantLevel {
    #[default]
    None,
    View,
    Operate,
    Admin,
}

impl GrantLevel {
    /// All grant levels in ascending order.
    pub const ALL: [Self; 4] = [Self::None, Self::View, Self::Operate, Self::Admin];

    /// Returns `true` when this grant satisfies `required` under cumulative rules.
    pub const fn allows(self, required: Self) -> bool {
        (self as u8) >= (required as u8)
    }

    /// Returns `true` when the peer has at least read visibility (`View` or higher).
    pub const fn is_granted(self) -> bool {
        !matches!(self, Self::None)
    }
}
