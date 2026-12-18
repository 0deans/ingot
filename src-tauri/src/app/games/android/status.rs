use serde::{Deserialize, Serialize};

#[derive(Debug, Deserialize, Serialize, PartialEq, Eq)]
#[serde(
    tag = "state",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
pub(super) enum HorizonAndroidLaunchState {
    Preparing {
        #[serde(default, skip_serializing_if = "Option::is_none")]
        pid: Option<u32>,
        phase: String,
        current_step: u64,
        total_steps: u64,
        detail: String,
    },
    Running {
        pid: u32,
    },
    Exited {
        exit_code: i32,
        #[serde(default, skip_serializing_if = "std::ops::Not::not")]
        restart: bool,
    },
    Failed {
        message: String,
    },
}
