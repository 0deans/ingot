use super::*;

#[tokio::test]
async fn poisoned_registry_is_an_explicit_failure() {
    let manager = ProcessManager::new();
    let entries = manager.registry.running.clone();
    assert!(std::thread::spawn(move || {
        let _guard = entries.lock().unwrap();
        panic!("poison fixture");
    })
    .join()
    .is_err());
    assert!(matches!(
        manager.reserve_starting("instance").await,
        Err(LaunchError::RegistryPoisoned)
    ));
    assert!(matches!(
        manager.reserve_maintenance("instance"),
        Err(LaunchError::RegistryPoisoned)
    ));
    assert!(matches!(
        manager.kill_instance("instance").await,
        Err(LaunchError::RegistryPoisoned)
    ));
}

#[tokio::test]
async fn cancelled_reservations_are_typed_and_cannot_commit_over_a_new_launch() {
    let manager = ProcessManager::new();
    let old = manager.reserve_starting("instance").await.unwrap();
    manager.kill_instance("instance").await.unwrap();
    let current = manager.reserve_starting("instance").await.unwrap();
    assert!(matches!(
        old.check_active(),
        Err(LaunchError::ReservationCancelled)
    ));
    assert!(matches!(
        old.commit(1, 1),
        Err(LaunchError::ReservationCancelled)
    ));
    current.check_active().unwrap();
}

#[tokio::test]
async fn queued_termination_rejects_replaced_process_identity() {
    let manager = ProcessManager::new();
    manager.register("instance", 10, 20).await;
    let old = ActiveChild {
        pid: 10,
        started_at: 20,
        proc_start: None,
    };
    manager.register("instance", 11, 30).await;
    assert!(matches!(
        manager.check_running_identity("instance", old),
        Err(LaunchError::ReservationCancelled)
    ));
    assert_eq!(manager.get_running_instances().await[0].pid, 11);
}

#[tokio::test]
async fn termination_failure_retains_running_identity_for_retry() {
    let manager = ProcessManager::new();
    manager.register("instance", 10, 20).await;
    let error = manager
        .kill_instance_with("instance", |_| async {
            Err(super::super::termination::TerminationError::Command(
                std::io::Error::from(std::io::ErrorKind::PermissionDenied),
            ))
        })
        .await
        .unwrap_err();
    assert!(matches!(error, LaunchError::Termination(_)));
    assert_eq!(manager.get_running_instances().await[0].pid, 10);
}

#[tokio::test]
async fn termination_worker_keeps_ownership_after_caller_cancellation() {
    let manager = ProcessManager::new();
    manager.register("instance", 10, 20).await;
    let (entered, entered_rx) = tokio::sync::oneshot::channel();
    let (release, release_rx) = tokio::sync::oneshot::channel();
    let (finished, finished_rx) = tokio::sync::oneshot::channel();
    let entered = std::sync::Arc::new(tokio::sync::Mutex::new(Some(entered)));
    let release_rx = std::sync::Arc::new(tokio::sync::Mutex::new(Some(release_rx)));
    let finished = std::sync::Arc::new(tokio::sync::Mutex::new(Some(finished)));
    let owner = manager.clone();
    let caller = tokio::spawn(async move {
        owner
            .kill_instance_with("instance", move |_| {
                let entered = entered.clone();
                let release_rx = release_rx.clone();
                let finished = finished.clone();
                async move {
                    if let Some(tx) = entered.lock().await.take() {
                        tx.send(()).unwrap();
                    }
                    if let Some(rx) = release_rx.lock().await.take() {
                        rx.await.unwrap();
                    }
                    if let Some(tx) = finished.lock().await.take() {
                        tx.send(()).unwrap();
                    }
                    Ok(())
                }
            })
            .await
    });
    entered_rx.await.unwrap();
    caller.abort();
    assert!(caller.await.unwrap_err().is_cancelled());
    assert!(matches!(
        manager.reserve_maintenance("instance"),
        Err(LaunchError::AlreadyRunning)
    ));
    release.send(()).unwrap();
    finished_rx.await.unwrap();
    assert_eq!(manager.get_running_instances().await[0].pid, 10);
}

#[tokio::test]
async fn reservation_wait_tracks_starting_running_and_maintenance_until_exit_guard_drops() {
    let manager = ProcessManager::new();
    let starting = manager.reserve_starting("instance").await.unwrap();
    let reservation_id = starting.reservation_id();
    assert!(manager.is_reservation_active("instance", reservation_id));

    let waiter_manager = manager.clone();
    let (done_tx, mut done_rx) = tokio::sync::oneshot::channel();
    tokio::spawn(async move {
        waiter_manager
            .wait_for_reservation_end("instance", reservation_id)
            .await;
        let _ = done_tx.send(());
    });

    starting.commit(42, 100).unwrap();
    assert!(manager.is_reservation_active("instance", reservation_id));
    assert!(done_rx.try_recv().is_err());

    let Some(ExitClaim::LastExited(maintenance)) = manager.claim_exit("instance", 42) else {
        panic!("expected LastExited maintenance guard");
    };
    assert!(manager.is_reservation_active("instance", reservation_id));
    assert!(done_rx.try_recv().is_err());

    drop(maintenance);
    done_rx.await.unwrap();
    assert!(!manager.is_reservation_active("instance", reservation_id));
}

#[tokio::test]
async fn cancel_or_kill_reservation_only_affects_matching_reservation_id() {
    let manager = ProcessManager::new();
    let first = manager.reserve_starting("instance").await.unwrap();
    let first_id = first.reservation_id();

    manager
        .cancel_or_kill_reservation("instance", first_id + 99)
        .await
        .unwrap();
    first.check_active().unwrap();

    manager
        .cancel_or_kill_reservation("instance", first_id)
        .await
        .unwrap();
    assert!(matches!(
        first.check_active(),
        Err(LaunchError::ReservationCancelled)
    ));

    let second = manager.reserve_starting("instance").await.unwrap();
    let second_id = second.reservation_id();
    second.commit(77, 200).unwrap();

    let (terminated_tx, mut terminated_rx) = tokio::sync::oneshot::channel();
    manager
        .cancel_or_kill_reservation_with("instance", first_id, move |child| async move {
            let _ = terminated_tx.send(child.pid);
            Ok(())
        })
        .await
        .unwrap();
    assert!(terminated_rx.try_recv().is_err());

    let (terminated_tx2, terminated_rx2) = tokio::sync::oneshot::channel();
    manager
        .cancel_or_kill_reservation_with("instance", second_id, move |child| async move {
            let _ = terminated_tx2.send(child.pid);
            Ok(())
        })
        .await
        .unwrap();
    assert_eq!(terminated_rx2.await.unwrap(), 77);
}

#[tokio::test]
async fn cancel_launch_wakes_waiter_immediately_and_keeps_running_processes() {
    let manager = ProcessManager::new();
    let first = manager.reserve_starting("instance").await.unwrap();
    first.commit(101, 1000).unwrap();

    let second = manager.reserve_starting("instance").await.unwrap();
    let second_id = second.reservation_id();

    let waiter = manager.clone();
    let (cancelled_tx, cancelled_rx) = tokio::sync::oneshot::channel();
    tokio::spawn(async move {
        waiter
            .wait_for_starting_cancelled("instance", second_id)
            .await;
        let _ = cancelled_tx.send(());
    });

    assert_eq!(manager.cancel_launch("instance").await.unwrap(), 1);
    cancelled_rx.await.unwrap();
    assert!(matches!(
        second.check_active(),
        Err(LaunchError::ReservationCancelled)
    ));
    assert_eq!(manager.get_running_instances().await.len(), 1);
    assert_eq!(manager.get_running_instances().await[0].pid, 101);
}

#[tokio::test]
async fn multi_launch_kill_process_and_claim_exit_handle_individual_pids() {
    let manager = ProcessManager::new();
    let first = manager.reserve_starting("instance").await.unwrap();
    first.commit(201, 1000).unwrap();
    let second = manager.reserve_starting("instance").await.unwrap();
    second.commit(202, 1001).unwrap();

    let (terminated_tx, terminated_rx) = tokio::sync::oneshot::channel();
    manager
        .kill_instance_process_with("instance", 201, move |child| async move {
            let _ = terminated_tx.send(child.pid);
            Ok(())
        })
        .await
        .unwrap();
    assert_eq!(terminated_rx.await.unwrap(), 201);

    assert!(matches!(
        manager.claim_exit("instance", 201),
        Some(ExitClaim::StillActive)
    ));
    assert_eq!(manager.get_running_instances().await.len(), 1);
    assert_eq!(manager.get_running_instances().await[0].pid, 202);

    let Some(ExitClaim::LastExited(guard)) = manager.claim_exit("instance", 202) else {
        panic!("expected LastExited maintenance guard");
    };
    assert!(manager.reserve_starting("instance").await.is_err());
    drop(guard);
    assert!(manager.reserve_starting("instance").await.is_ok());
}
