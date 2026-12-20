use crate::app::instances::{ensure_instance_dir, update_last_played};
use ingot_minecraft::instance::InstanceConfig;
use ingot_minecraft::launcher::models::{InstanceStatusEvent, StatusFn};
use ingot_minecraft::launcher::process::{ExitClaim, ProcessManager};
use ingot_minecraft::launcher::quick_play::cleanup_quick_play_junction;
use std::fs;
use std::time::{SystemTime, UNIX_EPOCH};
use tauri::{AppHandle, Manager, Runtime};

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum PostExitAction {
    QuitApp,
    RestoreWindow,
    StayHidden,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) struct PostExitContext {
    pub(crate) direct_launch_session: bool,
    pub(crate) launched_from_cli: bool,
    pub(crate) hide_to_tray: bool,
    pub(crate) window_visible: bool,
    pub(crate) has_busy_servers: bool,
    pub(crate) had_version_crash: bool,
}

pub(crate) fn decide_post_exit_action(ctx: PostExitContext) -> PostExitAction {
    if ctx.had_version_crash {
        return PostExitAction::RestoreWindow;
    }
    if ctx.direct_launch_session {
        if ctx.has_busy_servers {
            return PostExitAction::StayHidden;
        }
        return PostExitAction::QuitApp;
    }
    if ctx.launched_from_cli {
        return PostExitAction::StayHidden;
    }
    if ctx.hide_to_tray || !ctx.window_visible {
        return PostExitAction::RestoreWindow;
    }
    PostExitAction::StayHidden
}

pub fn handle_launcher_behavior_on_launch<R: Runtime>(
    app: &AppHandle<R>,
    behavior: &str,
    instance_id: &str,
    launched_from_cli: bool,
) {
    #[cfg(target_os = "android")]
    {
        let _ = (app, behavior, instance_id, launched_from_cli);
    }

    #[cfg(not(target_os = "android"))]
    {
        if crate::app::lifecycle::is_direct_launch_session(app) || launched_from_cli {
            if matches!(
                behavior,
                crate::system::BEHAVIOR_HIDE_TO_TRAY | crate::system::BEHAVIOR_CLOSE
            ) {
                if let Some(window) = app.get_webview_window("main") {
                    let _ = window.hide();
                }
            }
            return;
        }

        match behavior {
            crate::system::BEHAVIOR_HIDE_TO_TRAY => {
                if let Some(window) = app.get_webview_window("main") {
                    let _ = window.hide();
                }
            }
            crate::system::BEHAVIOR_CLOSE => {
                let _ = update_last_played(app, instance_id, 0);
                let app_clone = app.clone();
                tokio::spawn(async move {
                    if crate::app::lifecycle::busy_servers(&app_clone)
                        .await
                        .is_empty()
                    {
                        tokio::time::sleep(std::time::Duration::from_millis(500)).await;
                        crate::app::lifecycle::quit_now(&app_clone);
                    } else if let Some(window) = app_clone.get_webview_window("main") {
                        let _ = window.hide();
                    }
                });
            }
            _ => {}
        }
    }
}

#[allow(clippy::too_many_arguments)]
pub async fn finish_game<R: Runtime>(
    app: &AppHandle<R>,
    pm: &ProcessManager,
    instance: &InstanceConfig,
    pid: u32,
    started_at: u64,
    ended_at: u64,
    clean: bool,
    exit_code: Option<i32>,
    launched_from_cli: bool,
    on_status: &StatusFn,
) {
    let instance_id = instance.id.clone();
    let Some(exit_claim) = pm.claim_exit(&instance_id, pid) else {
        return;
    };
    let (is_last_for_instance, exit_ownership) = match exit_claim {
        ExitClaim::LastExited(guard) => (true, Some(guard)),
        ExitClaim::StillActive => (false, None),
    };

    let app_exit = app.clone();
    let instance_exit = instance.clone();
    let played_seconds = ended_at.saturating_sub(started_at);
    let since = UNIX_EPOCH + std::time::Duration::from_secs(started_at.saturating_sub(1));
    let (had_version_crash, crash_version_event, crash_instance_event) =
        match tokio::task::spawn_blocking(move || {
            crate::running::remove(
                &app_exit,
                crate::running::Kind::Game,
                &instance_exit.id,
                pid,
            );
            #[cfg(target_os = "android")]
            crate::app::games::cleanup_horizon_android_session(&app_exit, &instance_exit.id, pid);
            let mut had_crash = false;
            let mut vc_crash = None;
            let mut inst_crash = None;
            if let Ok(instance_dir) = ensure_instance_dir(&app_exit, &instance_exit.id) {
                if is_last_for_instance {
                    cleanup_quick_play_junction(&instance_dir);

                    if let Err(e) =
                        crate::app::sync::sync_after_exit(&app_exit, &instance_exit, &instance_dir)
                    {
                        eprintln!("[Launcher] Warning: Post-exit sync failed: {e}");
                    }
                }

                if let Some(crash) = ingot_artifacts::crash::after_exit(
                    &instance_dir,
                    clean,
                    ingot_version_change::TargetKind::Instance,
                    &instance_exit.id,
                    &instance_exit.name,
                    &["mods"],
                    since,
                ) {
                    had_crash = true;
                    vc_crash = Some(crash);
                } else if let Some(crash) = ingot_minecraft::logs::analyze_instance_crash(
                    &instance_dir,
                    &instance_exit.id,
                    &instance_exit.name,
                    clean,
                    exit_code,
                    since,
                ) {
                    had_crash = true;
                    inst_crash = Some(crash);
                }
            }

            if let Err(err) = update_last_played(&app_exit, &instance_exit.id, played_seconds) {
                eprintln!("[Launcher] Warning: Failed to update last played stats: {err}");
            }
            (had_crash, vc_crash, inst_crash)
        })
        .await
        {
            Ok(outcome) => outcome,
            Err(err) => {
                eprintln!("[Launcher] Warning: Exit cleanup worker failed: {err}");
                (false, None, None)
            }
        };

    if let Some(crash) = crash_version_event {
        crate::app::events::version_change_crash(app, crash);
    } else if let Some(crash) = crash_instance_event {
        crate::app::events::instance_crash(app, crash);
    }

    on_status(InstanceStatusEvent {
        instance_id,
        is_running: false,
        pid,
        started_at: 0,
    });
    drop(exit_ownership);
    let no_more_running = !pm.has_active_entries();

    let app_settings = app.clone();
    let hide_to_tray = match tokio::task::spawn_blocking(move || {
        crate::system::load_settings(&app_settings)
    })
    .await
    {
        Ok(Ok(settings)) => {
            settings.launcher_behavior.as_str() == crate::system::BEHAVIOR_HIDE_TO_TRAY
        }
        Ok(Err(error)) => {
            eprintln!("[Settings] Cannot read launcher behavior on game exit: {error}");
            false
        }
        Err(error) => {
            eprintln!("[Settings] Cannot join settings worker on game exit: {error}");
            false
        }
    };

    if no_more_running {
        let window_visible = app
            .get_webview_window("main")
            .map(|w| w.is_visible().unwrap_or(true))
            .unwrap_or(false);
        let has_busy_servers = !crate::app::lifecycle::busy_servers(app).await.is_empty();
        let action = decide_post_exit_action(PostExitContext {
            direct_launch_session: crate::app::lifecycle::is_direct_launch_session(app),
            launched_from_cli,
            hide_to_tray,
            window_visible,
            has_busy_servers,
            had_version_crash,
        });
        match action {
            PostExitAction::QuitApp => {
                crate::app::lifecycle::quit_now(app);
            }
            PostExitAction::RestoreWindow => {
                #[cfg(desktop)]
                crate::tray::restore_main_window(app);
                #[cfg(not(desktop))]
                if let Some(window) = app.get_webview_window("main") {
                    let _ = window.show();
                    let _ = window.set_focus();
                }
            }
            PostExitAction::StayHidden => {}
        }
    }
}

pub async fn adopt_running<R: Runtime>(app: AppHandle<R>, pm: ProcessManager, on_status: StatusFn) {
    let app_adopt = app.clone();
    let pm_adopt = pm.clone();
    let actions = match tokio::task::spawn_blocking(move || {
        let entries = crate::running::load(&app_adopt, crate::running::Kind::Game);
        if entries.is_empty() {
            return Vec::new();
        }
        let instances = match crate::app::instances::load_instances(&app_adopt) {
            Ok(instances) => instances,
            Err(error) => {
                eprintln!("[Launcher] Cannot inspect running games: {error}");
                return Vec::new();
            }
        };
        let mut results = Vec::new();
        for entry in entries {
            let Some(instance) = instances.iter().find(|i| i.id == entry.id).cloned() else {
                crate::running::remove(
                    &app_adopt,
                    crate::running::Kind::Game,
                    &entry.id,
                    entry.pid,
                );
                continue;
            };
            if !pm_adopt.adopt_if_vacant(
                &entry.id,
                entry.pid,
                entry.started_at,
                Some(entry.proc_start),
            ) {
                continue;
            }
            let ended = if !crate::running::is_alive(&entry) {
                let ended_ts = ensure_instance_dir(&app_adopt, &entry.id)
                    .ok()
                    .and_then(|dir| fs::metadata(dir.join("logs").join("latest.log")).ok())
                    .and_then(|m| m.modified().ok())
                    .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
                    .map(|d| d.as_secs())
                    .filter(|&t| t > entry.started_at)
                    .unwrap_or(entry.started_at);
                Some(ended_ts)
            } else {
                None
            };
            results.push((instance, entry, ended));
        }
        results
    })
    .await
    {
        Ok(actions) => actions,
        Err(error) => {
            eprintln!("[Launcher] Failed to inspect running games on startup: {error}");
            return;
        }
    };

    for (instance, entry, dead_ended) in actions {
        if let Some(ended) = dead_ended {
            finish_game(
                &app,
                &pm,
                &instance,
                entry.pid,
                entry.started_at,
                ended,
                true,
                Some(0),
                false,
                &on_status,
            )
            .await;
            continue;
        }

        println!(
            "[Launcher] Re-attached to {} (pid {})",
            instance.name, entry.pid
        );
        on_status(InstanceStatusEvent {
            instance_id: entry.id.clone(),
            is_running: true,
            pid: entry.pid,
            started_at: entry.started_at,
        });

        let (app, pm, on_status) = (app.clone(), pm.clone(), on_status.clone());
        tokio::spawn(async move {
            loop {
                let check_entry = entry.clone();
                let alive = match tokio::task::spawn_blocking(move || {
                    crate::running::is_alive(&check_entry)
                })
                .await
                {
                    Ok(alive) => alive,
                    Err(join_err) => {
                        eprintln!(
                            "[Launcher] Warning: liveness check task failed for {} (pid {}): {join_err}",
                            instance.name, entry.pid
                        );
                        if join_err.is_cancelled() {
                            return;
                        }
                        true
                    }
                };
                if !alive {
                    break;
                }
                tokio::time::sleep(std::time::Duration::from_secs(2)).await;
            }
            let ended = SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .map(|d| d.as_secs())
                .unwrap_or(entry.started_at);
            finish_game(
                &app,
                &pm,
                &instance,
                entry.pid,
                entry.started_at,
                ended,
                true,
                Some(0),
                false,
                &on_status,
            )
            .await;
        });
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn cold_direct_launch_quits_app_when_idle_and_clean() {
        let action = decide_post_exit_action(PostExitContext {
            direct_launch_session: true,
            launched_from_cli: true,
            hide_to_tray: false,
            window_visible: false,
            has_busy_servers: false,
            had_version_crash: false,
        });
        assert_eq!(action, PostExitAction::QuitApp);
    }

    #[test]
    fn cold_direct_launch_stays_hidden_when_servers_are_busy() {
        let action = decide_post_exit_action(PostExitContext {
            direct_launch_session: true,
            launched_from_cli: true,
            hide_to_tray: false,
            window_visible: false,
            has_busy_servers: true,
            had_version_crash: false,
        });
        assert_eq!(action, PostExitAction::StayHidden);
    }

    #[test]
    fn version_crash_restores_window_even_in_direct_launch_session() {
        let action = decide_post_exit_action(PostExitContext {
            direct_launch_session: true,
            launched_from_cli: true,
            hide_to_tray: false,
            window_visible: false,
            has_busy_servers: false,
            had_version_crash: true,
        });
        assert_eq!(action, PostExitAction::RestoreWindow);
    }

    #[test]
    fn warm_cli_launch_does_not_quit_or_pop_hidden_tray_window() {
        let action = decide_post_exit_action(PostExitContext {
            direct_launch_session: false,
            launched_from_cli: true,
            hide_to_tray: true,
            window_visible: false,
            has_busy_servers: false,
            had_version_crash: false,
        });
        assert_eq!(action, PostExitAction::StayHidden);
    }

    #[test]
    fn normal_gui_launch_restores_window_when_hidden_to_tray() {
        let action = decide_post_exit_action(PostExitContext {
            direct_launch_session: false,
            launched_from_cli: false,
            hide_to_tray: true,
            window_visible: false,
            has_busy_servers: false,
            had_version_crash: false,
        });
        assert_eq!(action, PostExitAction::RestoreWindow);
    }
}
