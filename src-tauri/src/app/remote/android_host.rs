use jni::objects::{JClass, JObject, JValue};
use jni::{errors::Result, JavaVM};
use std::time::{Duration, Instant};
use tauri::{AppHandle, Manager, RunEvent, WebviewWindowBuilder};

pub(crate) use super::host_lifetime::LauncherLifetime;
use super::host_lifetime::{lan_health, listener_health, HostCheck, ListenerHealth, RelayRecovery};
use super::AppRemoteManager;
use ingot_remote::transport::HostRelayStatus;
use ingot_remote::{ConnectivityMode, LanBindScope, RemoteRuntimeSnapshot};

impl LauncherLifetime {
    pub(crate) fn handle_event(&mut self, app: &AppHandle, event: &RunEvent) {
        match event {
            RunEvent::ExitRequested {
                code: None, api, ..
            } => {
                let remote = &crate::app::state(app).remote;
                let requested = *remote.persistent_host.borrow();
                if self.retain_host(requested, crate::app::lifecycle::is_quitting(app)) {
                    api.prevent_exit();
                    remote.launcher_changed.notify_one();
                }
            }
            // A fresh Activity has no Tauri window ID yet, so its Resume event is
            // not dispatched to window listeners. Attach after Tao drains its events.
            RunEvent::MainEventsCleared if self.needs_window() => {
                self.attach_launcher(app);
                if !self.needs_window() {
                    crate::app::state(app).remote.launcher_changed.notify_one();
                }
            }
            RunEvent::Exit => crate::app::state(app).remote.bridge_cancel.cancel(),
            _ => {}
        }
    }

    fn attach_launcher(&mut self, app: &AppHandle) {
        match has_launcher() {
            Ok(false) => return,
            Err(error) => {
                eprintln!("[Remote] Launcher lookup failed: {error}");
                return;
            }
            Ok(true) => {}
        }
        if app.get_webview_window("main").is_some() {
            self.attached();
            return;
        }
        let Some(config) = app
            .config()
            .app
            .windows
            .iter()
            .find(|window| window.label == "main")
        else {
            eprintln!("[Remote] Missing launcher window configuration");
            return;
        };
        match WebviewWindowBuilder::from_config(app, config).and_then(|builder| builder.build()) {
            Ok(_) => self.attached(),
            Err(error) => eprintln!("[Remote] Failed to attach launcher: {error}"),
        }
    }
}

pub(crate) fn supervise(app: AppHandle) {
    let remote = &crate::app::state(&app).remote;
    let cancel = remote.bridge_cancel.clone();
    let mut demand = remote.persistent_host.subscribe();
    tauri::async_runtime::spawn(async move {
        let remote = &crate::app::state(&app).remote;
        let mut recovery = RelayRecovery::default();
        loop {
            let enabled = *demand.borrow_and_update();
            let check = tokio::select! {
                biased;
                _ = cancel.cancelled() => break,
                changed = demand.changed() => {
                    if changed.is_err() {
                        break;
                    }
                    recovery = RelayRecovery::default();
                    continue;
                }
                _ = remote.launcher_changed.notified() => HostCheck::LauncherChanged,
                _ = tokio::time::sleep(Duration::from_secs(5)), if enabled => HostCheck::Periodic,
            };
            inspect_host(remote, &mut recovery, check).await;
        }
    });
}

async fn inspect_host(remote: &AppRemoteManager, recovery: &mut RelayRecovery, check: HostCheck) {
    // Serialize checks and rebinds with user opt-out and transport changes.
    let _transition = remote.host_transition.lock().await;
    if !*remote.persistent_host.borrow() || remote.bridge_cancel.is_cancelled() {
        return;
    }
    let snapshot = match remote.snapshot() {
        Ok(snapshot) => snapshot,
        Err(error) => {
            eprintln!("[Remote] Host status unavailable: {error}");
            publish_health(false);
            return;
        }
    };
    let health = current_health(&snapshot);
    publish_health(health == ListenerHealth::Listening);
    if snapshot.host_state.is_listening()
        && snapshot.effective_mode == Some(ConnectivityMode::Internet)
    {
        if snapshot.active_inbound_sessions > 0 || snapshot.pairing_active {
            return;
        }
        if recovery.should_refresh(snapshot.host_relay_status, check, Instant::now())
            || health == ListenerHealth::Rebind
        {
            let result = remote
                .backend
                .refresh_idle_internet_host(snapshot.host_generation)
                .await;
            match result {
                Ok(updated) => {
                    publish_health(current_health(&updated) == ListenerHealth::Listening)
                }
                Err(error) => {
                    publish_health(false);
                    eprintln!("[Remote] Internet listener refresh failed: {error}");
                }
            }
        }
        return;
    }
    match health {
        ListenerHealth::Unavailable | ListenerHealth::Listening => return,
        ListenerHealth::NetworkChanged => {
            // Pairing shares this endpoint. Wait until its invitation no longer
            // refers to the original socket before replacing it.
            if snapshot.pairing_active {
                return;
            }
            match remote.disable_host().await {
                Ok(stopped) if stopped.host_state.is_disabled() => {}
                Ok(_) => return,
                Err(error) => {
                    eprintln!("[Remote] Retiring stale LAN listener failed: {error}");
                    return;
                }
            }
        }
        ListenerHealth::Rebind => {}
    }
    match remote.enable_host().await {
        Ok(snapshot) => publish_health(current_health(&snapshot) == ListenerHealth::Listening),
        Err(error) => eprintln!("[Remote] Listener recovery failed: {error}"),
    }
}

fn current_health(snapshot: &RemoteRuntimeSnapshot) -> ListenerHealth {
    let health = listener_health(snapshot.host_state, snapshot.has_host_listener);
    if health != ListenerHealth::Listening {
        return health;
    }
    if snapshot.effective_mode == Some(ConnectivityMode::Internet)
        && snapshot.host_relay_status != Some(HostRelayStatus::Connected)
    {
        return ListenerHealth::Unavailable;
    }
    if snapshot.effective_mode == Some(ConnectivityMode::LanOnly)
        && snapshot.lan_scope == LanBindScope::LocalInterfaces
    {
        return lan_health(
            &snapshot.host_direct_addrs,
            &ingot_remote::enumerate_local_lan_ips(),
        );
    }
    health
}

fn publish_health(listening: bool) {
    if let Err(error) = update_service("setRemoteHealth", listening) {
        eprintln!("[Remote] Could not update foreground service health: {error}");
    }
}

pub(super) fn set_demand(enabled: bool) -> Result<()> {
    update_service("setRemoteHosting", enabled)
}

fn update_service(method: &str, value: bool) -> Result<()> {
    with_class(
        "me.odean.ingot.ServerHostService",
        |env, service, context| {
            env.call_static_method(
                service,
                method,
                "(Landroid/content/Context;Z)V",
                &[JValue::Object(context), JValue::Bool(value.into())],
            )?;
            Ok(())
        },
    )
}

fn has_launcher() -> Result<bool> {
    with_class("me.odean.ingot.MainActivity", |env, activity, _| {
        env.call_static_method(activity, "hasLauncher", "()Z", &[])?
            .z()
    })
}

fn with_class<T>(
    class_name: &str,
    call: impl FnOnce(&mut jni::JNIEnv<'_>, JClass<'_>, &JObject<'_>) -> Result<T>,
) -> Result<T> {
    let android = ndk_context::android_context();
    // SAFETY: Tao initializes both pointers before app setup and retains a global
    // application context reference for the runtime lifetime. Neither is released here.
    let vm = unsafe { JavaVM::from_raw(android.vm().cast()) }?;
    let context = unsafe { JObject::from_raw(android.context().cast()) };
    let mut env = vm.attach_current_thread()?;
    let result = env.with_local_frame(8, |env| {
        // Attached Tokio threads use the bootstrap loader, which cannot see app classes.
        let loader = env
            .call_method(&context, "getClassLoader", "()Ljava/lang/ClassLoader;", &[])?
            .l()?;
        let name = env.new_string(class_name)?;
        let class = env
            .call_method(
                loader,
                "loadClass",
                "(Ljava/lang/String;)Ljava/lang/Class;",
                &[JValue::Object(&name)],
            )?
            .l()?;
        call(env, JClass::from(class), &context)
    });
    if result.is_err() && env.exception_check()? {
        env.exception_clear()?;
    }
    result
}
