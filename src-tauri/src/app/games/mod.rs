mod exit;
#[cfg(not(target_os = "android"))]
mod horizon;
mod launch;
mod preparation;

#[cfg(target_os = "android")]
mod android;
#[cfg(target_os = "android")]
mod java_android;
pub(crate) use exit::adopt_running;
pub(crate) use launch::{
    launch_instance_with_events, launch_instance_with_options, GameLaunchError,
    LaunchSessionOptions,
};

#[cfg(target_os = "android")]
pub(crate) fn request_horizon_android_stop(
    app: &tauri::AppHandle<impl tauri::Runtime>,
    instance_id: &str,
    expected_pid: Option<u32>,
) -> Result<bool, ingot_minecraft::launcher::LaunchError> {
    android::request_stop(app, instance_id, expected_pid)
}

#[cfg(target_os = "android")]
pub(crate) fn cleanup_horizon_android_session(
    app: &tauri::AppHandle<impl tauri::Runtime>,
    instance_id: &str,
    pid: u32,
) {
    android::cleanup_finished_session(app, instance_id, pid);
}
