use ingot_remote::{
    authorize, ActionCategory, AuthorizationRequest, Decision, DenyReason, GrantLevel, PeerId,
    ServerId, SupportedActions, TrustPolicy,
};

fn peer(fill: char) -> PeerId {
    let raw: String = std::iter::repeat_n(fill, PeerId::HEX_LEN).collect();
    PeerId::new(raw).expect("valid test peer ID")
}

fn server(id: &str) -> ServerId {
    ServerId::new(id).expect("valid test server ID")
}

fn expected_for_grant(grant: GrantLevel, action: ActionCategory) -> Decision {
    match grant {
        GrantLevel::None => Decision::Denied(DenyReason::Unavailable),
        GrantLevel::View => match action {
            ActionCategory::List
            | ActionCategory::ViewStatus
            | ActionCategory::SubscribeMetrics => Decision::Allowed,
            ActionCategory::Start
            | ActionCategory::Stop
            | ActionCategory::Sleep
            | ActionCategory::Restart
            | ActionCategory::SubscribeLogs
            | ActionCategory::ConsoleCommand
            | ActionCategory::PlayerAdmin => Decision::Denied(DenyReason::InsufficientGrant),
        },
        GrantLevel::Operate => match action {
            ActionCategory::List
            | ActionCategory::ViewStatus
            | ActionCategory::SubscribeMetrics
            | ActionCategory::Start
            | ActionCategory::Stop
            | ActionCategory::Sleep
            | ActionCategory::Restart => Decision::Allowed,
            ActionCategory::SubscribeLogs
            | ActionCategory::ConsoleCommand
            | ActionCategory::PlayerAdmin => Decision::Denied(DenyReason::InsufficientGrant),
        },
        GrantLevel::Admin => Decision::Allowed,
    }
}

#[test]
fn grant_level_ordering_is_strictly_cumulative() {
    assert!(GrantLevel::None < GrantLevel::View);
    assert!(GrantLevel::View < GrantLevel::Operate);
    assert!(GrantLevel::Operate < GrantLevel::Admin);
    assert!(!GrantLevel::None.is_granted());
    assert!(GrantLevel::View.is_granted());
    assert!(GrantLevel::Operate.is_granted());
    assert!(GrantLevel::Admin.is_granted());
}

#[test]
fn authorize_exhaustive_grant_by_action_matrix() {
    let peer_id = peer('a');
    let server_id = server("srv-matrix");
    let supported = SupportedActions::all();

    let expected_required = [
        (ActionCategory::List, GrantLevel::View),
        (ActionCategory::ViewStatus, GrantLevel::View),
        (ActionCategory::SubscribeMetrics, GrantLevel::View),
        (ActionCategory::Start, GrantLevel::Operate),
        (ActionCategory::Stop, GrantLevel::Operate),
        (ActionCategory::Sleep, GrantLevel::Operate),
        (ActionCategory::Restart, GrantLevel::Operate),
        (ActionCategory::SubscribeLogs, GrantLevel::Admin),
        (ActionCategory::ConsoleCommand, GrantLevel::Admin),
        (ActionCategory::PlayerAdmin, GrantLevel::Admin),
    ];

    assert_eq!(expected_required.len(), ActionCategory::ALL.len());

    for (action, required) in expected_required {
        assert_eq!(action.required_grant(), required);
    }

    for grant in GrantLevel::ALL {
        let mut policy = TrustPolicy::new();
        policy.set_grant(peer_id.clone(), server_id.clone(), grant);

        for action in ActionCategory::ALL {
            let decision = authorize(AuthorizationRequest {
                host_enabled: true,
                peer_id: &peer_id,
                server_id: &server_id,
                action,
                policy: &policy,
                supported: &supported,
            });
            let expected = expected_for_grant(grant, action);
            assert_eq!(
                decision, expected,
                "grant={grant:?}, action={action:?} expected {expected:?}, got {decision:?}"
            );
        }
    }
}

#[test]
fn unknown_peer_is_denied_across_all_actions() {
    let known_peer = peer('a');
    let unknown_peer = peer('b');
    let server_id = server("srv-1");
    let supported = SupportedActions::all();

    let mut policy = TrustPolicy::new();
    policy.set_grant(known_peer, server_id.clone(), GrantLevel::Admin);

    for action in ActionCategory::ALL {
        let decision = authorize(AuthorizationRequest {
            host_enabled: true,
            peer_id: &unknown_peer,
            server_id: &server_id,
            action,
            policy: &policy,
            supported: &supported,
        });
        assert_eq!(decision, Decision::Denied(DenyReason::UnknownPeer));
    }
}

#[test]
fn known_peer_without_server_grant_matches_explicit_none() {
    let peer_id = peer('a');
    let unshared_server = server("srv-unshared");
    let explicit_none_server = server("srv-explicit-none");
    let other_server = server("srv-shared");
    let supported = SupportedActions::all();

    let mut policy = TrustPolicy::new();
    policy.register_peer(peer_id.clone());
    policy.set_grant(peer_id.clone(), other_server, GrantLevel::Admin);
    policy.set_grant(
        peer_id.clone(),
        explicit_none_server.clone(),
        GrantLevel::None,
    );

    for action in ActionCategory::ALL {
        let absent_decision = authorize(AuthorizationRequest {
            host_enabled: true,
            peer_id: &peer_id,
            server_id: &unshared_server,
            action,
            policy: &policy,
            supported: &supported,
        });
        let explicit_none_decision = authorize(AuthorizationRequest {
            host_enabled: true,
            peer_id: &peer_id,
            server_id: &explicit_none_server,
            action,
            policy: &policy,
            supported: &supported,
        });

        assert_eq!(absent_decision, Decision::Denied(DenyReason::Unavailable));
        assert_eq!(absent_decision, explicit_none_decision);
    }
}

#[test]
fn disabled_host_overrides_admin_and_unknown_peer() {
    let admin_peer = peer('a');
    let unknown_peer = peer('b');
    let server_id = server("srv-1");
    let supported = SupportedActions::empty();

    let mut policy = TrustPolicy::new();
    policy.set_grant(admin_peer.clone(), server_id.clone(), GrantLevel::Admin);

    for target_peer in [&admin_peer, &unknown_peer] {
        for action in ActionCategory::ALL {
            let decision = authorize(AuthorizationRequest {
                host_enabled: false,
                peer_id: target_peer,
                server_id: &server_id,
                action,
                policy: &policy,
                supported: &supported,
            });
            assert_eq!(decision, Decision::Denied(DenyReason::HostDisabled));
        }
    }
}

#[test]
fn unsupported_action_precedence_respects_availability_first() {
    let peer_id = peer('a');
    let visible_server = server("srv-visible");
    let hidden_server = server("srv-hidden");
    let absent_server = server("srv-absent");

    let supported = SupportedActions::all()
        .iter()
        .filter(|action| *action != ActionCategory::Sleep && *action != ActionCategory::PlayerAdmin)
        .collect::<SupportedActions>();

    let mut policy = TrustPolicy::new();
    policy.set_grant(peer_id.clone(), visible_server.clone(), GrantLevel::View);
    policy.set_grant(peer_id.clone(), hidden_server.clone(), GrantLevel::None);

    // Visible server (even with only View grant) reveals Unsupported before InsufficientGrant.
    assert_eq!(
        authorize(AuthorizationRequest {
            host_enabled: true,
            peer_id: &peer_id,
            server_id: &visible_server,
            action: ActionCategory::Sleep,
            policy: &policy,
            supported: &supported,
        }),
        Decision::Denied(DenyReason::Unsupported)
    );
    assert_eq!(
        authorize(AuthorizationRequest {
            host_enabled: true,
            peer_id: &peer_id,
            server_id: &visible_server,
            action: ActionCategory::PlayerAdmin,
            policy: &policy,
            supported: &supported,
        }),
        Decision::Denied(DenyReason::Unsupported)
    );

    // Supported action beyond View still hits InsufficientGrant.
    assert_eq!(
        authorize(AuthorizationRequest {
            host_enabled: true,
            peer_id: &peer_id,
            server_id: &visible_server,
            action: ActionCategory::Start,
            policy: &policy,
            supported: &supported,
        }),
        Decision::Denied(DenyReason::InsufficientGrant)
    );

    // Hidden and absent servers never leak capability differences.
    for server_id in [&hidden_server, &absent_server] {
        assert_eq!(
            authorize(AuthorizationRequest {
                host_enabled: true,
                peer_id: &peer_id,
                server_id,
                action: ActionCategory::Sleep,
                policy: &policy,
                supported: &supported,
            }),
            Decision::Denied(DenyReason::Unavailable)
        );
    }
}

#[test]
fn two_peers_keep_independent_rights_on_same_server() {
    let viewer = peer('a');
    let admin = peer('b');
    let server_id = server("shared-srv");
    let supported = SupportedActions::all();

    let mut policy = TrustPolicy::new();
    policy.set_grant(viewer.clone(), server_id.clone(), GrantLevel::View);
    policy.set_grant(admin.clone(), server_id.clone(), GrantLevel::Admin);

    let viewer_status = authorize(AuthorizationRequest {
        host_enabled: true,
        peer_id: &viewer,
        server_id: &server_id,
        action: ActionCategory::ViewStatus,
        policy: &policy,
        supported: &supported,
    });
    let viewer_console = authorize(AuthorizationRequest {
        host_enabled: true,
        peer_id: &viewer,
        server_id: &server_id,
        action: ActionCategory::ConsoleCommand,
        policy: &policy,
        supported: &supported,
    });
    let admin_console = authorize(AuthorizationRequest {
        host_enabled: true,
        peer_id: &admin,
        server_id: &server_id,
        action: ActionCategory::ConsoleCommand,
        policy: &policy,
        supported: &supported,
    });

    assert!(viewer_status.is_allowed());
    assert_eq!(viewer_status.deny_reason(), None);
    assert_eq!(
        viewer_console.deny_reason(),
        Some(DenyReason::InsufficientGrant)
    );
    assert_eq!(admin_console, Decision::Allowed);
}
