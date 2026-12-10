use serde::{Deserialize, Serialize};

#[derive(Debug, Deserialize, Serialize)]
#[serde(
    tag = "state",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
pub(super) enum HorizonAndroidLaunchState {
    Preparing {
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
    },
    Failed {
        message: String,
    },
}
