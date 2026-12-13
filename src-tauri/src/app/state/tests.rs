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
