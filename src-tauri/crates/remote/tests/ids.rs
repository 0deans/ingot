use std::collections::BTreeMap;

use ingot_remote::{GrantLevel, PeerId, PeerIdError, ServerId, ServerIdError, TrustPolicy};

fn valid_peer_hex(fill: char) -> String {
    std::iter::repeat_n(fill, PeerId::HEX_LEN).collect()
}

#[test]
fn peer_id_accepts_64_lowercase_hex_chars_and_roundtrips_serde() {
    let raw = "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";
    let peer = PeerId::new(raw).expect("valid lowercase hex peer ID");
    assert_eq!(peer.as_str(), raw);
    assert_eq!(peer.to_string(), raw);
    assert_eq!(peer.as_ref(), raw);
    assert_eq!(raw.parse::<PeerId>(), Ok(peer.clone()));

    let json = serde_json::to_string(&peer).expect("serialize peer ID");
    assert_eq!(json, format!("\"{raw}\""));
    let decoded: PeerId = serde_json::from_str(&json).expect("deserialize valid peer ID");
    assert_eq!(decoded, peer);
}

#[test]
fn peer_id_rejects_invalid_inputs_in_constructors_and_serde() {
    let cases = [
        (
            "",
            PeerIdError::InvalidLength {
                expected: PeerId::HEX_LEN,
                actual: 0,
            },
        ),
        (
            "abc",
            PeerIdError::InvalidLength {
                expected: PeerId::HEX_LEN,
                actual: 3,
            },
        ),
        (
            &valid_peer_hex('a')[..63],
            PeerIdError::InvalidLength {
                expected: PeerId::HEX_LEN,
                actual: 63,
            },
        ),
        (
            &format!("{}a", valid_peer_hex('a')),
            PeerIdError::InvalidLength {
                expected: PeerId::HEX_LEN,
                actual: 65,
            },
        ),
        (&valid_peer_hex('A'), PeerIdError::InvalidCharacter),
        (
            &format!("{}g", &valid_peer_hex('0')[..63]),
            PeerIdError::InvalidCharacter,
        ),
        (
            &format!("{} ", &valid_peer_hex('0')[..63]),
            PeerIdError::InvalidCharacter,
        ),
        (
            &format!("{}\n", &valid_peer_hex('0')[..63]),
            PeerIdError::InvalidCharacter,
        ),
    ];

    for (raw, expected_err) in cases {
        assert_eq!(PeerId::new(raw), Err(expected_err.clone()), "new({raw:?})");
        assert_eq!(PeerId::try_from(raw), Err(expected_err.clone()));
        assert_eq!(PeerId::try_from(raw.to_string()), Err(expected_err.clone()));
        assert_eq!(raw.parse::<PeerId>(), Err(expected_err));

        let json = serde_json::to_string(raw).expect("serialize raw string");
        let parsed = serde_json::from_str::<PeerId>(&json);
        assert!(parsed.is_err(), "serde accepted invalid peer ID: {raw:?}");
    }
}

#[test]
fn server_id_accepts_valid_identifiers_and_roundtrips_serde() {
    let max_len_id: String = std::iter::repeat_n('s', ServerId::MAX_LEN).collect();
    let valid_cases = [
        "550e8400-e29b-41d4-a716-446655440000",
        "alpha-server_01",
        "srv.prod",
        &max_len_id,
    ];

    for raw in valid_cases {
        let server = ServerId::new(raw).expect("valid server ID");
        assert_eq!(server.as_str(), raw);
        assert_eq!(server.to_string(), raw);
        assert_eq!(raw.parse::<ServerId>(), Ok(server.clone()));

        let json = serde_json::to_string(&server).expect("serialize server ID");
        let decoded: ServerId = serde_json::from_str(&json).expect("deserialize valid server ID");
        assert_eq!(decoded, server);
    }
}

#[test]
fn server_id_rejects_invalid_inputs_in_constructors_and_serde() {
    let too_long: String = std::iter::repeat_n('x', ServerId::MAX_LEN + 1).collect();
    let cases = [
        ("", ServerIdError::Empty),
        (
            too_long.as_str(),
            ServerIdError::TooLong {
                max: ServerId::MAX_LEN,
                actual: ServerId::MAX_LEN + 1,
            },
        ),
        (".", ServerIdError::ReservedSegment),
        ("..", ServerIdError::ReservedSegment),
        ("bad/id", ServerIdError::InvalidCharacter),
        ("bad\\id", ServerIdError::InvalidCharacter),
        ("bad\0id", ServerIdError::InvalidCharacter),
        ("bad id", ServerIdError::InvalidCharacter),
        ("bad\tid", ServerIdError::InvalidCharacter),
        ("bad\nid", ServerIdError::InvalidCharacter),
        ("bad\rid", ServerIdError::InvalidCharacter),
        ("bad\u{001b}id", ServerIdError::InvalidCharacter),
        ("bad\u{007f}id", ServerIdError::InvalidCharacter),
    ];

    for (raw, expected_err) in cases {
        assert_eq!(
            ServerId::new(raw),
            Err(expected_err.clone()),
            "new({raw:?})"
        );
        assert_eq!(ServerId::try_from(raw), Err(expected_err.clone()));
        assert_eq!(
            ServerId::try_from(raw.to_string()),
            Err(expected_err.clone())
        );
        assert_eq!(raw.parse::<ServerId>(), Err(expected_err));

        let json = serde_json::to_string(raw).expect("serialize raw string");
        let parsed = serde_json::from_str::<ServerId>(&json);
        assert!(parsed.is_err(), "serde accepted invalid server ID: {raw:?}");
    }
}

#[test]
fn serde_rejects_invalid_ids_inside_trust_policy_and_maps() {
    let valid_peer = valid_peer_hex('a');

    let bad_peer_policy = r#"{"peers":{"not-a-peer":{"srv-1":"view"}}}"#;
    assert!(serde_json::from_str::<TrustPolicy>(bad_peer_policy).is_err());

    let bad_server_policy = format!(r#"{{"peers":{{"{valid_peer}":{{"bad/srv":"view"}}}}}}"#);
    assert!(serde_json::from_str::<TrustPolicy>(&bad_server_policy).is_err());

    let bad_map_key = r#"{"bad/srv":"operate"}"#;
    assert!(serde_json::from_str::<BTreeMap<ServerId, GrantLevel>>(bad_map_key).is_err());
}
