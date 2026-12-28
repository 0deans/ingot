#![cfg(desktop)]

use tauri::menu::{IconMenuItem, Menu, MenuItem, PredefinedMenuItem};
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::{AppHandle, Manager, Runtime};

pub const TRAY_ID: &str = "main-tray";
pub const REMOTE_STATUS_MENU_ID: &str = "remote-status";

struct TrayRemoteStatusItem<R: Runtime>(MenuItem<R>);

#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct RemoteTrayDisplay {
    pub(crate) menu_label: String,
    pub(crate) tooltip: String,
    pub(crate) hosting_active: bool,
}

/// Formats tray menu and tooltip text from the remote runtime snapshot.
/// Outbound-only viewer sessions never report active remote hosting.
pub(crate) fn format_remote_tray_display(
    snapshot: &ingot_remote::RemoteRuntimeSnapshot,
) -> RemoteTrayDisplay {
    match snapshot.host_state {
        ingot_remote::HostState::Disabled => RemoteTrayDisplay {
            menu_label: "Remote: Off".to_owned(),
            tooltip: "Ingot".to_owned(),
            hosting_active: false,
        },
        ingot_remote::HostState::Starting => RemoteTrayDisplay {
            menu_label: "Remote: Starting".to_owned(),
            tooltip: "Ingot — Remote: Starting".to_owned(),
            hosting_active: true,
        },
        ingot_remote::HostState::Listening => {
            let count = snapshot.active_inbound_sessions;
            let unit = if count == 1 { "session" } else { "sessions" };
            let menu_label = format!("Remote: Listening ({count} {unit})");
            let tooltip = format!("Ingot — {menu_label}");
            RemoteTrayDisplay {
                menu_label,
                tooltip,
                hosting_active: true,
            }
        }
        ingot_remote::HostState::Unavailable(_) => RemoteTrayDisplay {
            menu_label: "Remote: Unavailable".to_owned(),
            tooltip: "Ingot — Remote: Unavailable".to_owned(),
            hosting_active: false,
        },
    }
}

pub(crate) fn read_remote_tray_display<R: Runtime>(app: &AppHandle<R>) -> RemoteTrayDisplay {
    let Some(app_state) = app.try_state::<crate::app::AppState>() else {
        return RemoteTrayDisplay {
            menu_label: "Remote: Off".to_owned(),
            tooltip: "Ingot".to_owned(),
            hosting_active: false,
        };
    };
    match app_state.remote.snapshot() {
        Ok(snapshot) => format_remote_tray_display(&snapshot),
        Err(_) => RemoteTrayDisplay {
            menu_label: "Remote: Unavailable".to_owned(),
            tooltip: "Ingot — Remote: Unavailable".to_owned(),
            hosting_active: false,
        },
    }
}

pub fn refresh_tray_remote_status<R: Runtime>(app: &AppHandle<R>) {
    let display = read_remote_tray_display(app);
    if let Some(status_item) = app.try_state::<TrayRemoteStatusItem<R>>() {
        let _ = status_item.0.set_text(&display.menu_label);
    }
    if let Some(tray) = app.tray_by_id(TRAY_ID) {
        let _ = tray.set_tooltip(Some(&display.tooltip));
    }
}

pub fn setup_tray<R: Runtime>(app: &AppHandle<R>) -> Result<(), Box<dyn std::error::Error>> {
    let icon = if let Some(default_icon) = app.default_window_icon() {
        default_icon.clone()
    } else {
        let bytes = include_bytes!("../icons/32x32.png");
        tauri::image::Image::from_bytes(bytes)?
    };

    let initial_display = read_remote_tray_display(app);
    let remote_status_item = MenuItem::with_id(
        app,
        REMOTE_STATUS_MENU_ID,
        &initial_display.menu_label,
        false,
        None::<&str>,
    )?;
    let status_sep = PredefinedMenuItem::separator(app)?;
    let show_item = IconMenuItem::with_id(
        app,
        "show",
        "Open Ingot",
        true,
        Some(icon.clone()),
        Some("CmdOrCtrl+O"),
    )?;
    let sep = PredefinedMenuItem::separator(app)?;
    let quit_item = MenuItem::with_id(app, "quit", "Quit Ingot", true, Some("CmdOrCtrl+Q"))?;
    let menu = Menu::with_items(
        app,
        &[
            &remote_status_item,
            &status_sep,
            &show_item,
            &sep,
            &quit_item,
        ],
    )?;
    app.manage(TrayRemoteStatusItem(remote_status_item));

    // On macOS, menu bar icons are expected to show the menu on left click (Apple HIG).
    // On Windows and Linux, left click restores the window while right click opens the menu.
    #[cfg(target_os = "macos")]
    let show_menu_on_left = true;
    #[cfg(not(target_os = "macos"))]
    let show_menu_on_left = false;

    let _tray = TrayIconBuilder::with_id(TRAY_ID)
        .icon(icon)
        .tooltip(&initial_display.tooltip)
        .menu(&menu)
        .show_menu_on_left_click(show_menu_on_left)
        .on_menu_event(|app, event| {
            refresh_tray_remote_status(app);
            match event.id.as_ref() {
                "show" => {
                    restore_main_window(app);
                }
                "quit" => {
                    crate::app::lifecycle::request_quit(app);
                }
                _ => {}
            }
        })
        .on_tray_icon_event(|tray, event| {
            refresh_tray_remote_status(tray.app_handle());
            if let TrayIconEvent::Click {
                button: MouseButton::Left,
                button_state: MouseButtonState::Up,
                ..
            } = event
            {
                #[cfg(not(target_os = "macos"))]
                restore_main_window(tray.app_handle());
            }
        })
        .build(app)?;

    Ok(())
}

pub fn hide_main_window<R: Runtime>(app: &AppHandle<R>) {
    if let Some(window) = app.get_webview_window("main") {
        let _ = window.hide();
    }
    refresh_tray_remote_status(app);
}

pub fn restore_main_window<R: Runtime>(app: &AppHandle<R>) {
    crate::app::lifecycle::clear_direct_launch_session(app);
    if let Some(window) = app.get_webview_window("main") {
        let _ = window.show();
        let _ = window.unminimize();
        let _ = window.set_focus();
    }
    refresh_tray_remote_status(app);
}

#[cfg(test)]
mod tests {
    use super::*;
    use ingot_remote::{
        ConnectivityMode, HostState, HostUnavailableReason, RelayPolicy, RemoteRuntimeSnapshot,
    };
    use tauri::test::MockRuntime;

    fn snapshot_with(
        host_state: HostState,
        active_inbound_sessions: usize,
        active_outbound_sessions: usize,
    ) -> RemoteRuntimeSnapshot {
        RemoteRuntimeSnapshot {
            host_state,
            requested_mode: ConnectivityMode::LanOnly,
            effective_mode: matches!(host_state, HostState::Listening)
                .then_some(ConnectivityMode::LanOnly),
            lan_scope: ingot_remote::LanBindScope::LocalInterfaces,
            lan_discovery_active: false,
            local_listen_addrs: Vec::new(),
            custom_relay_url: None,
            relay_policy: RelayPolicy::Disabled,
            host_generation: 1,
            client_generation: 0,
            pairing_active: false,
            has_host_listener: matches!(host_state, HostState::Listening),
            host_relay_status: None,
            has_client_endpoint: active_outbound_sessions > 0,
            host_direct_addrs: Vec::new(),
            client_direct_addrs: Vec::new(),
            active_inbound_sessions,
            active_outbound_sessions,
        }
    }

    #[test]
    fn tray_display_formats_disabled_and_outbound_only_without_reporting_hosting() {
        let disabled = format_remote_tray_display(&snapshot_with(HostState::Disabled, 0, 0));
        assert_eq!(disabled.menu_label, "Remote: Off");
        assert_eq!(disabled.tooltip, "Ingot");
        assert!(!disabled.hosting_active);

        let outbound_only = format_remote_tray_display(&snapshot_with(HostState::Disabled, 0, 3));
        assert_eq!(outbound_only, disabled);
    }

    #[test]
    fn tray_display_formats_starting_listening_counts_and_unavailable() {
        let starting = format_remote_tray_display(&snapshot_with(HostState::Starting, 0, 0));
        assert_eq!(starting.menu_label, "Remote: Starting");
        assert_eq!(starting.tooltip, "Ingot — Remote: Starting");
        assert!(starting.hosting_active);

        let zero = format_remote_tray_display(&snapshot_with(HostState::Listening, 0, 0));
        assert_eq!(zero.menu_label, "Remote: Listening (0 sessions)");
        assert_eq!(zero.tooltip, "Ingot — Remote: Listening (0 sessions)");
        assert!(zero.hosting_active);

        let one = format_remote_tray_display(&snapshot_with(HostState::Listening, 1, 2));
        assert_eq!(one.menu_label, "Remote: Listening (1 session)");
        assert_eq!(one.tooltip, "Ingot — Remote: Listening (1 session)");
        assert!(one.hosting_active);

        let many = format_remote_tray_display(&snapshot_with(HostState::Listening, 4, 0));
        assert_eq!(many.menu_label, "Remote: Listening (4 sessions)");
        assert_eq!(many.tooltip, "Ingot — Remote: Listening (4 sessions)");
        assert!(many.hosting_active);

        let unavailable = format_remote_tray_display(&snapshot_with(
            HostState::Unavailable(HostUnavailableReason::VaultLocked),
            0,
            1,
        ));
        assert_eq!(unavailable.menu_label, "Remote: Unavailable");
        assert_eq!(unavailable.tooltip, "Ingot — Remote: Unavailable");
        assert!(!unavailable.hosting_active);
    }

    #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
    async fn read_remote_tray_display_reads_app_state_and_refresh_is_safe_without_tray() {
        let dir = tempfile::tempdir().unwrap();
        let app = tauri::test::mock_builder()
            .build(tauri::test::mock_context(tauri::test::noop_assets()))
            .unwrap();
        assert_eq!(
            read_remote_tray_display(app.handle()),
            RemoteTrayDisplay {
                menu_label: "Remote: Off".to_owned(),
                tooltip: "Ingot".to_owned(),
                hosting_active: false,
            }
        );

        let state =
            crate::app::AppState::new(crate::app::AppPaths::new(dir.path().to_owned())).unwrap();
        app.manage(state);
        let initial = read_remote_tray_display::<MockRuntime>(app.handle());
        assert_eq!(initial.menu_label, "Remote: Off");
        assert!(!initial.hosting_active);

        refresh_tray_remote_status(app.handle());
    }
}
