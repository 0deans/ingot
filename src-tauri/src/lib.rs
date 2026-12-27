mod app;
pub mod ipc;
#[cfg(test)]
mod ipc_contract;
pub mod running;
pub mod system;
#[cfg(desktop)]
pub mod tray;

use tauri::Manager;

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    // Workspace uses rustls's `ring` provider (no `aws-lc-rs` dependency).
    #[allow(deprecated)]
    let _ = rustls::crypto::ring::default_provider().install_default();

    #[cfg(windows)]
    {
        use std::os::windows::ffi::OsStrExt;
        #[link(name = "shell32")]
        extern "system" {
            fn SetCurrentProcessExplicitAppUserModelID(app_id: *const u16) -> i32;
        }

        let app_id: Vec<u16> = std::ffi::OsStr::new("ingot")
            .encode_wide()
            .chain(std::iter::once(0))
            .collect();
        unsafe {
            let _ = SetCurrentProcessExplicitAppUserModelID(app_id.as_ptr());
        }
    }

    let _rt = if tokio::runtime::Handle::try_current().is_err() {
        let rt = tokio::runtime::Builder::new_multi_thread()
            .enable_all()
            .build()
            .expect("failed to build tokio runtime");
        Some(rt)
    } else {
        None
    };
    let _guard = _rt.as_ref().map(|rt| rt.enter());

    #[cfg(desktop)]
    {
        let startup_args: Vec<String> = std::env::args().collect();
        if app::cli::parse_cli_launch_instance(&startup_args).is_some() {
            let delegated = tokio::task::block_in_place(|| {
                tokio::runtime::Handle::current().block_on(
                    app::cli_waiter::try_delegate_to_running_instance(&startup_args),
                )
            });
            if let Some(exit_code) = delegated {
                std::process::exit(exit_code);
            }
        }
    }

    let router = ipc::router::<tauri::Wry>();

    #[cfg(all(debug_assertions, desktop))]
    if let Err(error) = taurpc::Exporter::new().export(&router, "../src/bindings.ts") {
        eprintln!("[IPC] Failed to export TypeScript bindings: {error}");
    }

    #[allow(unused_mut)]
    let mut builder = tauri::Builder::default();

    #[cfg(desktop)]
    {
        builder = builder.plugin(tauri_plugin_single_instance::init(|app, args, _cwd| {
            let is_shortcut = app::cli::parse_cli_launch_instance(&args).is_some();
            if !is_shortcut {
                app::lifecycle::clear_direct_launch_session(app);
                if let Some(window) = app.get_webview_window("main") {
                    let _ = window.show();
                    let _ = window.unminimize();
                    let _ = window.set_focus();
                }
            }
            app::cli::handle_cli_args(app, &args);
        }));
    }

    #[cfg(target_os = "android")]
    let mut launcher = app::remote::android_host::LauncherLifetime::default();

    builder
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_process::init())
        .setup(|_app| {
            let paths = app::AppPaths::new(_app.path().app_data_dir()?);
            let app_state = app::AppState::new(paths)?;
            app_state
                .server_lifecycle
                .attach_tauri_event_sink(_app.handle());
            _app.manage(app_state);
            #[cfg(target_os = "android")]
            app::remote::android_host::supervise(_app.handle().clone());
            let startup_args: Vec<String> = std::env::args().collect();
            let is_direct_launch = app::cli::parse_cli_launch_instance(&startup_args).is_some();
            app::lifecycle::set_direct_launch_session(_app.handle(), is_direct_launch);
            #[cfg(desktop)]
            {
                app::discord_presence::start(_app.handle().clone());
                app::cli_waiter::start_server(_app.handle());
                if let Err(e) = _app
                    .handle()
                    .plugin(tauri_plugin_updater::Builder::new().build())
                {
                    eprintln!("[Updater] Failed to initialize updater plugin: {e}");
                }
                if let Err(e) = tray::setup_tray(_app.handle()) {
                    eprintln!("[Tray] Failed to setup tray: {e}");
                }
            }
            // Games still running from last time show as running again
            let handle = _app.handle().clone();
            tauri::async_runtime::spawn(async move {
                app::lifecycle::adopt_running_games(&handle).await;
                app::cli::handle_cli_args(&handle, &startup_args);
                if cfg!(any(desktop, target_os = "android")) {
                    let state = app::state(&handle);
                    if let Err(error) = state.remote.restore_host(&state.settings).await {
                        eprintln!("[Remote] Failed to restore hosting: {error}");
                    }
                }
            });
            Ok(())
        })
        .on_window_event(|window, event| {
            // Closing the window quits unless active remote hosting keeps Ingot in the tray;
            // running local servers still prompt first so consoles are never left out of reach.
            if let tauri::WindowEvent::CloseRequested { api, .. } = event {
                if window.label() == "main" && !app::lifecycle::is_quitting(window.app_handle()) {
                    api.prevent_close();
                    app::lifecycle::request_window_close(tauri::Manager::app_handle(window));
                }
            }
        })
        .invoke_handler(router.into_handler())
        .build(tauri::generate_context!())
        .expect("error while building tauri application")
        .run(move |_app, _event| {
            #[cfg(target_os = "android")]
            launcher.handle_event(_app, &_event);
            // Any other way out (the tray, the launcher closing itself) goes through the same check
            #[cfg(desktop)]
            match _event {
                tauri::RunEvent::ExitRequested {
                    api, code: Some(_), ..
                } => {
                    if !app::lifecycle::is_quitting(_app) {
                        api.prevent_exit();
                        app::lifecycle::request_quit(_app);
                    }
                }
                tauri::RunEvent::Exit => {
                    app::cli_waiter::cleanup_endpoint_file(_app);
                    if !app::lifecycle::is_quitting(_app) {
                        app::lifecycle::mark_quitting(_app);
                        if let Ok(handle) = tokio::runtime::Handle::try_current() {
                            if handle.runtime_flavor() == tokio::runtime::RuntimeFlavor::MultiThread
                            {
                                tokio::task::block_in_place(|| {
                                    handle.block_on(app::lifecycle::shutdown_remote_bounded(_app));
                                });
                            }
                        }
                    }
                }
                _ => {}
            }
        });
}
