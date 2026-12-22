use super::*;

#[tokio::test]
async fn process_state_is_shared_by_clones_but_isolated_between_applications() {
    let first_dir = tempfile::tempdir().unwrap();
    let second_dir = tempfile::tempdir().unwrap();
    let first = AppState::new(AppPaths::new(first_dir.path().to_owned())).unwrap();
    let second = AppState::new(AppPaths::new(second_dir.path().to_owned())).unwrap();
    let servers = first.servers.clone();
    servers
        .set_server_status("same-id", ingot_server::ServerStatus::Sleeping)
        .await;
    assert_eq!(
        first.servers.get_server_status("same-id").await,
        ingot_server::ServerStatus::Sleeping
    );
    assert_eq!(
        second.servers.get_server_status("same-id").await,
        ingot_server::ServerStatus::Stopped
    );
    first.lifecycle.mark_quitting();
    assert!(first.lifecycle.is_quitting());
    assert!(!second.lifecycle.is_quitting());
    assert!(!first_dir.path().join("settings.json").exists());
    assert!(!second_dir.path().join("settings.json").exists());
}

#[tokio::test]
async fn app_state_initializes_remote_disabled_without_sockets_or_files() {
    let dir = tempfile::tempdir().unwrap();
    let state = AppState::new(AppPaths::new(dir.path().to_owned())).unwrap();

    let snapshot = state.remote.snapshot().expect("remote snapshot");
    assert_eq!(snapshot.host_state, ingot_remote::HostState::Disabled);
    assert_eq!(
        snapshot.requested_mode,
        ingot_remote::ConnectivityMode::LanOnly
    );
    assert_eq!(snapshot.effective_mode, None);
    assert_eq!(snapshot.host_generation, 0);
    assert_eq!(snapshot.client_generation, 0);
    assert!(!snapshot.has_host_listener);
    assert!(!snapshot.has_client_endpoint);
    assert!(snapshot.host_direct_addrs.is_empty());
    assert!(snapshot.client_direct_addrs.is_empty());
    assert_eq!(snapshot.active_inbound_sessions, 0);
    assert_eq!(snapshot.active_outbound_sessions, 0);
    assert!(!dir.path().join("remote").exists());

    // Disabling an already-disabled remote manager is a safe no-op.
    let disabled = state.remote.disable_host().await.expect("disable host");
    assert_eq!(disabled.host_state, ingot_remote::HostState::Disabled);
    assert!(!dir.path().join("remote").exists());

    let selected = state
        .remote
        .set_connectivity_mode(ingot_remote::ConnectivityMode::Internet)
        .await
        .expect("select public Internet access");
    assert_eq!(
        selected.requested_mode,
        ingot_remote::ConnectivityMode::Internet
    );
    assert!(!selected.has_host_listener);
    assert!(!selected.has_client_endpoint);
    assert!(!dir.path().join("remote").exists());
}

#[tokio::test]
async fn app_state_restores_persisted_remote_connectivity_and_fails_closed() {
    let dir = tempfile::tempdir().unwrap();
    let paths = AppPaths::new(dir.path().to_owned());

    let make_paths = || AppPaths::new(dir.path().to_owned());

    let state = AppState::new(make_paths()).unwrap();
    let internet = state
        .remote
        .set_connectivity_mode(ingot_remote::ConnectivityMode::Internet)
        .await
        .expect("select Internet");
    crate::app::remote::persist_remote_preferences(&state.settings, &internet)
        .expect("persist Internet");

    let relaunched = AppState::new(make_paths()).unwrap();
    let snap = relaunched.remote.snapshot().unwrap();
    assert_eq!(
        snap.requested_mode,
        ingot_remote::ConnectivityMode::Internet
    );
    assert_eq!(snap.custom_relay_url, None);
    assert_eq!(snap.host_state, ingot_remote::HostState::Disabled);
    assert!(!snap.has_host_listener);
    assert!(!snap.has_client_endpoint);
    assert!(!dir.path().join("remote").exists());

    let custom = ingot_remote::CustomRelayUrl::parse("https://relay.example.org/").unwrap();
    let with_relay = relaunched
        .remote
        .set_custom_relay(custom.clone())
        .await
        .expect("set custom relay");
    crate::app::remote::persist_remote_preferences(&relaunched.settings, &with_relay)
        .expect("persist custom relay");

    let relaunched_custom = AppState::new(make_paths()).unwrap();
    let custom_snap = relaunched_custom.remote.snapshot().unwrap();
    assert_eq!(
        custom_snap.requested_mode,
        ingot_remote::ConnectivityMode::Internet
    );
    assert_eq!(custom_snap.custom_relay_url, Some(custom));

    let cleared = relaunched_custom
        .remote
        .clear_custom_relay()
        .await
        .expect("clear custom relay");
    crate::app::remote::persist_remote_preferences(&relaunched_custom.settings, &cleared)
        .expect("persist cleared relay");
    let relaunched_cleared = AppState::new(make_paths()).unwrap();
    let cleared_snap = relaunched_cleared.remote.snapshot().unwrap();
    assert_eq!(
        cleared_snap.requested_mode,
        ingot_remote::ConnectivityMode::LanOnly
    );
    assert_eq!(cleared_snap.custom_relay_url, None);

    // Malformed custom relay URL must fail closed to LanOnly instead of falling back to default.
    relaunched_cleared
        .settings
        .update(|settings| {
            settings.remote.connectivity_mode =
                ingot_settings::RemoteConnectivityPreference::Internet;
            settings.remote.custom_relay_url = Some("http://insecure.example.org".to_owned());
            Ok(())
        })
        .unwrap();
    let fail_closed = AppState::new(make_paths()).unwrap();
    let fail_closed_snap = fail_closed.remote.snapshot().unwrap();
    assert_eq!(
        fail_closed_snap.requested_mode,
        ingot_remote::ConnectivityMode::LanOnly
    );
    assert_eq!(fail_closed_snap.custom_relay_url, None);

    // Corrupt settings.json must also fail closed to LanOnly.
    std::fs::write(paths.settings_file(), b"{not json").unwrap();
    let corrupt_snap = AppState::new(paths).unwrap().remote.snapshot().unwrap();
    assert_eq!(
        corrupt_snap.requested_mode,
        ingot_remote::ConnectivityMode::LanOnly
    );
    assert_eq!(corrupt_snap.custom_relay_url, None);
}
