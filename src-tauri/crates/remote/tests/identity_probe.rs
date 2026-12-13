use std::collections::HashMap;
use std::sync::{Arc, Mutex};

use ingot_remote::identity::{
    classify_android_keystore_error, is_os_vault_supported, map_keyring_error,
    AndroidKeystoreExceptionKind, DeviceSeed, IdentityLoadOutcome, IdentitySecretStore,
    IdentityVaultAdapter, IdentityVaultError, IoErrorCategory, SeedFormatError, TrustPresence,
    VaultOperation, REMOTE_IDENTITY_ENTRY, REMOTE_IDENTITY_SERVICE, SEED_BYTE_LEN, SEED_HEX_LEN,
    VAULT_ACCESS_DENIED_TOKEN, VAULT_CORRUPT_TOKEN, VAULT_LOCKED_TOKEN, VAULT_UNAVAILABLE_TOKEN,
};

#[derive(Clone, Copy, PartialEq, Eq)]
enum FaultMode {
    None,
    Locked,
    CorruptVault,
    IoFailure,
    UnsupportedPlatform,
}

#[derive(Default)]
struct FakeVaultState {
    entries: HashMap<(String, String), String>,
    read_fault: Option<FaultMode>,
    write_fault: Option<FaultMode>,
    delete_fault: Option<FaultMode>,
}

#[derive(Clone, Default)]
struct FakeIdentityStore(Arc<Mutex<FakeVaultState>>);

impl FakeIdentityStore {
    fn put_raw(&self, service: &str, entry: &str, value: &str) {
        self.0
            .lock()
            .expect("fake vault lock")
            .entries
            .insert((service.to_owned(), entry.to_owned()), value.to_owned());
    }

    fn set_read_fault(&self, fault: FaultMode) {
        self.0.lock().expect("fake vault lock").read_fault = Some(fault);
    }

    fn set_write_fault(&self, fault: FaultMode) {
        self.0.lock().expect("fake vault lock").write_fault = Some(fault);
    }

    fn set_delete_fault(&self, fault: FaultMode) {
        self.0.lock().expect("fake vault lock").delete_fault = Some(fault);
    }

    fn clear_faults(&self) {
        let mut state = self.0.lock().expect("fake vault lock");
        state.read_fault = None;
        state.write_fault = None;
        state.delete_fault = None;
    }
}

fn fault_to_error(
    operation: VaultOperation,
    fault: Option<FaultMode>,
) -> Option<IdentityVaultError> {
    match fault.unwrap_or(FaultMode::None) {
        FaultMode::None => None,
        FaultMode::Locked => Some(IdentityVaultError::Locked { operation }),
        FaultMode::CorruptVault => Some(IdentityVaultError::CorruptVaultData { operation }),
        FaultMode::IoFailure => Some(IdentityVaultError::Io {
            operation,
            category: IoErrorCategory::PlatformFailure,
        }),
        FaultMode::UnsupportedPlatform => {
            Some(IdentityVaultError::UnsupportedPlatform { operation })
        }
    }
}

impl IdentitySecretStore for FakeIdentityStore {
    fn read(&self, service: &str, entry: &str) -> Result<Option<String>, IdentityVaultError> {
        let state = self.0.lock().expect("fake vault lock");
        if let Some(err) = fault_to_error(VaultOperation::Read, state.read_fault) {
            return Err(err);
        }
        Ok(state
            .entries
            .get(&(service.to_owned(), entry.to_owned()))
            .cloned())
    }

    fn write(&self, service: &str, entry: &str, secret: &str) -> Result<(), IdentityVaultError> {
        let mut state = self.0.lock().expect("fake vault lock");
        if let Some(err) = fault_to_error(VaultOperation::Write, state.write_fault) {
            return Err(err);
        }
        state
            .entries
            .insert((service.to_owned(), entry.to_owned()), secret.to_owned());
        Ok(())
    }

    fn delete(&self, service: &str, entry: &str) -> Result<(), IdentityVaultError> {
        let mut state = self.0.lock().expect("fake vault lock");
        if let Some(err) = fault_to_error(VaultOperation::Delete, state.delete_fault) {
            return Err(err);
        }
        state
            .entries
            .remove(&(service.to_owned(), entry.to_owned()));
        Ok(())
    }
}

fn sample_seed(tag: u8) -> DeviceSeed {
    let mut bytes = [0u8; SEED_BYTE_LEN];
    for (index, byte) in bytes.iter_mut().enumerate() {
        *byte = tag.wrapping_add(index as u8);
    }
    DeviceSeed::from_bytes(bytes)
}

fn seed_hex(seed: &DeviceSeed) -> String {
    let mut hex = String::with_capacity(SEED_HEX_LEN);
    for byte in seed.as_bytes() {
        use std::fmt::Write as _;
        let _ = write!(&mut hex, "{byte:02x}");
    }
    hex
}

#[test]
fn remote_identity_storage_names_are_distinct_from_accounts_and_validated() {
    assert_ne!(REMOTE_IDENTITY_SERVICE, "ingot-launcher");
    assert_ne!(REMOTE_IDENTITY_SERVICE, "ingot-launcher-secret-chunks-v1");

    let store = FakeIdentityStore::default();
    let adapter =
        IdentityVaultAdapter::remote_default(store.clone()).expect("default target valid");
    assert_eq!(adapter.service(), REMOTE_IDENTITY_SERVICE);
    assert_eq!(adapter.entry(), REMOTE_IDENTITY_ENTRY);

    // Account vault entry under "ingot-launcher" must never satisfy remote identity lookup.
    store.put_raw("ingot-launcher", REMOTE_IDENTITY_ENTRY, "account-secret");
    assert_eq!(adapter.read_seed(), Ok(None));

    assert!(matches!(
        IdentityVaultAdapter::new(store.clone(), "", "entry"),
        Err(IdentityVaultError::InvalidTarget(_))
    ));
    assert!(matches!(
        IdentityVaultAdapter::new(store.clone(), "service", ""),
        Err(IdentityVaultError::InvalidTarget(_))
    ));
    assert!(matches!(
        IdentityVaultAdapter::new(store.clone(), "bad.service", "entry"),
        Err(IdentityVaultError::InvalidTarget(_))
    ));
    assert!(matches!(
        IdentityVaultAdapter::new(store, "bad service", "entry"),
        Err(IdentityVaultError::InvalidTarget(_))
    ));
}

#[test]
fn first_use_write_and_read_survive_simulated_process_restart() {
    let persistent_vault = FakeIdentityStore::default();
    let seed = sample_seed(0x42);

    {
        let before_restart =
            IdentityVaultAdapter::remote_default(persistent_vault.clone()).expect("valid adapter");
        assert_eq!(
            before_restart.load_identity(TrustPresence::NoExistingTrust),
            Ok(IdentityLoadOutcome::FirstUse)
        );
        before_restart
            .write_seed(&seed)
            .expect("write disposable seed");
        assert_eq!(
            before_restart.load_identity(TrustPresence::NoExistingTrust),
            Ok(IdentityLoadOutcome::Ready(seed.clone()))
        );
    }

    // Construct a fresh adapter instance to simulate process restart.
    let after_restart =
        IdentityVaultAdapter::remote_default(persistent_vault).expect("valid adapter");
    assert_eq!(
        after_restart.load_identity(TrustPresence::HasExistingTrust),
        Ok(IdentityLoadOutcome::Ready(seed))
    );
}

#[test]
fn missing_key_distinguishes_first_use_from_existing_trust_loss() {
    let store = FakeIdentityStore::default();
    let adapter = IdentityVaultAdapter::remote_default(store).expect("valid adapter");

    assert_eq!(
        adapter.load_identity(TrustPresence::NoExistingTrust),
        Ok(IdentityLoadOutcome::FirstUse)
    );
    assert_eq!(
        adapter.load_identity(TrustPresence::HasExistingTrust),
        Ok(IdentityLoadOutcome::MissingKeyWithExistingTrust)
    );
}

#[test]
fn locked_vault_returns_typed_locked_error_never_none() {
    let store = FakeIdentityStore::default();
    let adapter = IdentityVaultAdapter::remote_default(store.clone()).expect("valid adapter");
    let seed = sample_seed(0x10);
    adapter.write_seed(&seed).expect("seed stored");

    store.set_read_fault(FaultMode::Locked);
    assert_eq!(
        adapter.read_seed(),
        Err(IdentityVaultError::Locked {
            operation: VaultOperation::Read
        })
    );
    assert_eq!(
        adapter.load_identity(TrustPresence::HasExistingTrust),
        Err(IdentityVaultError::Locked {
            operation: VaultOperation::Read
        })
    );

    store.set_write_fault(FaultMode::Locked);
    assert_eq!(
        adapter.write_seed(&seed),
        Err(IdentityVaultError::Locked {
            operation: VaultOperation::Write
        })
    );

    store.set_delete_fault(FaultMode::Locked);
    assert_eq!(
        adapter.reset_identity(),
        Err(IdentityVaultError::Locked {
            operation: VaultOperation::Delete
        })
    );

    // Unlocking the vault restores access to the preserved seed.
    store.clear_faults();
    assert_eq!(adapter.read_seed(), Ok(Some(seed)));
}

#[test]
fn corrupt_and_io_failures_remain_distinct_from_missing_and_locked() {
    let store = FakeIdentityStore::default();
    let adapter = IdentityVaultAdapter::remote_default(store.clone()).expect("valid adapter");

    store.put_raw(REMOTE_IDENTITY_SERVICE, REMOTE_IDENTITY_ENTRY, "too-short");
    assert_eq!(
        adapter.load_identity(TrustPresence::NoExistingTrust),
        Err(IdentityVaultError::InvalidSeedFormat {
            source: SeedFormatError::InvalidLength {
                expected: SEED_HEX_LEN,
                actual: 9,
            }
        })
    );

    let uppercase_hex = "A".repeat(SEED_HEX_LEN);
    store.put_raw(
        REMOTE_IDENTITY_SERVICE,
        REMOTE_IDENTITY_ENTRY,
        &uppercase_hex,
    );
    assert_eq!(
        adapter.read_seed(),
        Err(IdentityVaultError::InvalidSeedFormat {
            source: SeedFormatError::InvalidHex,
        })
    );

    store.set_read_fault(FaultMode::CorruptVault);
    assert_eq!(
        adapter.read_seed(),
        Err(IdentityVaultError::CorruptVaultData {
            operation: VaultOperation::Read
        })
    );

    store.set_read_fault(FaultMode::IoFailure);
    assert_eq!(
        adapter.read_seed(),
        Err(IdentityVaultError::Io {
            operation: VaultOperation::Read,
            category: IoErrorCategory::PlatformFailure,
        })
    );

    store.set_read_fault(FaultMode::UnsupportedPlatform);
    assert_eq!(
        adapter.read_seed(),
        Err(IdentityVaultError::UnsupportedPlatform {
            operation: VaultOperation::Read,
        })
    );
}

#[test]
fn reset_deletes_key_and_missing_delete_is_idempotent() {
    let store = FakeIdentityStore::default();
    let adapter = IdentityVaultAdapter::remote_default(store).expect("valid adapter");

    // Deleting when absent succeeds idempotently.
    adapter.delete_seed().expect("idempotent delete on absent");

    let seed = sample_seed(0x99);
    adapter.write_seed(&seed).expect("write seed");
    assert_eq!(adapter.read_seed(), Ok(Some(seed)));

    adapter.reset_identity().expect("reset deletes key");
    assert_eq!(adapter.read_seed(), Ok(None));
    assert_eq!(
        adapter.load_identity(TrustPresence::HasExistingTrust),
        Ok(IdentityLoadOutcome::MissingKeyWithExistingTrust)
    );
    assert_eq!(
        adapter.load_identity(TrustPresence::NoExistingTrust),
        Ok(IdentityLoadOutcome::FirstUse)
    );
    adapter
        .reset_identity()
        .expect("repeated reset on absent key succeeds");
}

#[test]
fn keyring_error_mapping_preserves_categories_and_redacts_secrets() {
    #[derive(Debug)]
    struct DummyOsErr;
    impl std::fmt::Display for DummyOsErr {
        fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
            f.write_str("simulated-os-status")
        }
    }
    impl std::error::Error for DummyOsErr {}

    assert_eq!(
        map_keyring_error(
            VaultOperation::Read,
            keyring::Error::NoStorageAccess(Box::new(DummyOsErr))
        ),
        IdentityVaultError::Locked {
            operation: VaultOperation::Read
        }
    );
    assert_eq!(
        map_keyring_error(VaultOperation::Read, keyring::Error::NoDefaultStore),
        IdentityVaultError::Locked {
            operation: VaultOperation::Read
        }
    );
    assert_eq!(
        map_keyring_error(
            VaultOperation::Read,
            keyring::Error::Invalid("platform".into(), "android unsupported".into())
        ),
        IdentityVaultError::UnsupportedPlatform {
            operation: VaultOperation::Read
        }
    );

    let secret_bytes = b"super-secret-seed-bytes-must-not-leak".to_vec();
    let bad_encoding = map_keyring_error(
        VaultOperation::Read,
        keyring::Error::BadEncoding(secret_bytes.clone()),
    );
    assert_eq!(
        bad_encoding,
        IdentityVaultError::CorruptVaultData {
            operation: VaultOperation::Read
        }
    );

    let bad_format = map_keyring_error(
        VaultOperation::Read,
        keyring::Error::BadDataFormat(secret_bytes, Box::new(DummyOsErr)),
    );
    assert_eq!(
        bad_format,
        IdentityVaultError::CorruptVaultData {
            operation: VaultOperation::Read
        }
    );

    let invalid_param = map_keyring_error(
        VaultOperation::Write,
        keyring::Error::Invalid("secret-field".into(), "raw-secret-hex-leak".into()),
    );
    assert_eq!(
        invalid_param,
        IdentityVaultError::Io {
            operation: VaultOperation::Write,
            category: IoErrorCategory::InvalidParameter
        }
    );

    let seed = sample_seed(0x5a);
    let raw_hex = seed_hex(&seed);
    let outcome = IdentityLoadOutcome::Ready(seed.clone());
    let invalid_seed_err = IdentityVaultError::InvalidSeedFormat {
        source: SeedFormatError::InvalidHex,
    };

    for diagnostic in [
        format!("{seed:?}"),
        format!("{outcome:?}"),
        format!("{bad_encoding} {bad_encoding:?}"),
        format!("{bad_format} {bad_format:?}"),
        format!("{invalid_param} {invalid_param:?}"),
        format!("{invalid_seed_err} {invalid_seed_err:?}"),
    ] {
        assert!(!diagnostic.contains(&raw_hex));
        assert!(!diagnostic.contains("super-secret-seed-bytes-must-not-leak"));
        assert!(!diagnostic.contains("raw-secret-hex-leak"));
    }
}

#[test]
fn android_keystore_error_classification_and_vault_support_invariants() {
    assert!(is_os_vault_supported());

    for operation in [
        VaultOperation::Read,
        VaultOperation::Write,
        VaultOperation::Delete,
    ] {
        assert_eq!(
            classify_android_keystore_error(
                operation,
                AndroidKeystoreExceptionKind::Security,
                Some(&format!("{VAULT_LOCKED_TOKEN}: key locked")),
            ),
            IdentityVaultError::Locked { operation }
        );
        assert_eq!(
            classify_android_keystore_error(
                operation,
                AndroidKeystoreExceptionKind::Security,
                Some(&format!("{VAULT_ACCESS_DENIED_TOKEN}: denied")),
            ),
            IdentityVaultError::Locked { operation }
        );
        assert_eq!(
            classify_android_keystore_error(
                operation,
                AndroidKeystoreExceptionKind::IllegalState,
                Some(&format!("{VAULT_CORRUPT_TOKEN}: tag mismatch")),
            ),
            IdentityVaultError::CorruptVaultData { operation }
        );
        assert_eq!(
            classify_android_keystore_error(
                operation,
                AndroidKeystoreExceptionKind::Io,
                Some(&format!("{VAULT_UNAVAILABLE_TOKEN}: keystore unavailable")),
            ),
            IdentityVaultError::Io {
                operation,
                category: IoErrorCategory::PlatformFailure,
            }
        );
    }

    let seed = sample_seed(0xab);
    let raw_hex = seed_hex(&seed);
    let classified = classify_android_keystore_error(
        VaultOperation::Read,
        AndroidKeystoreExceptionKind::Other,
        Some(&format!("unexpected error containing {raw_hex}")),
    );
    assert_eq!(
        classified,
        IdentityVaultError::Io {
            operation: VaultOperation::Read,
            category: IoErrorCategory::Other,
        }
    );
    let rendered = format!("{classified} {classified:?}");
    assert!(!rendered.contains(&raw_hex));
}

#[tokio::test]
async fn iroh_secret_key_uses_exportable_32_byte_seed_across_simulated_restart() {
    use std::net::{Ipv4Addr, SocketAddr};

    use ingot_remote::{endpoint_id_to_peer_id, CONTROL_ALPN};
    use iroh::endpoint::presets;
    use iroh::{Endpoint, EndpointAddr, SecretKey};

    let persistent_vault = FakeIdentityStore::default();
    let original_seed = sample_seed(0x73);
    let loopback = SocketAddr::from((Ipv4Addr::LOCALHOST, 0));

    let initial_peer_id = {
        let adapter =
            IdentityVaultAdapter::remote_default(persistent_vault.clone()).expect("valid adapter");
        adapter.write_seed(&original_seed).expect("store seed");

        let stored_seed = adapter
            .read_seed()
            .expect("read seed")
            .expect("seed present");
        let iroh_key = SecretKey::from_bytes(stored_seed.as_bytes());
        assert_eq!(iroh_key.to_bytes(), *original_seed.as_bytes());

        let ep = Endpoint::builder(presets::Minimal)
            .clear_ip_transports()
            .bind_addr(loopback)
            .expect("bind addr")
            .relay_mode(iroh::RelayMode::Disabled)
            .clear_address_lookup()
            .portmapper_config(iroh::endpoint::PortmapperConfig::Disabled)
            .net_report_config(iroh::NetReportConfig::minimal())
            .secret_key(iroh_key)
            .alpns(vec![CONTROL_ALPN.to_vec()])
            .bind()
            .await
            .expect("bind endpoint with persisted seed");

        let peer_id = endpoint_id_to_peer_id(ep.id()).expect("valid peer id");
        ep.close().await;
        peer_id
    };

    // Simulated restart: fresh adapter + fresh iroh endpoint must keep the same PeerId.
    let restarted_adapter =
        IdentityVaultAdapter::remote_default(persistent_vault).expect("valid adapter");
    let reloaded_seed = restarted_adapter
        .read_seed()
        .expect("read after restart")
        .expect("seed present");
    assert_eq!(reloaded_seed, original_seed);

    let restarted_key = SecretKey::from_bytes(reloaded_seed.as_bytes());
    let restarted_ep = Endpoint::builder(presets::Minimal)
        .clear_ip_transports()
        .bind_addr(loopback)
        .expect("bind addr")
        .relay_mode(iroh::RelayMode::Disabled)
        .clear_address_lookup()
        .portmapper_config(iroh::endpoint::PortmapperConfig::Disabled)
        .net_report_config(iroh::NetReportConfig::minimal())
        .secret_key(restarted_key)
        .alpns(vec![CONTROL_ALPN.to_vec()])
        .bind()
        .await
        .expect("rebind endpoint after restart");

    let restarted_peer_id = endpoint_id_to_peer_id(restarted_ep.id()).expect("valid peer id");
    assert_eq!(restarted_peer_id, initial_peer_id);

    // Quick sanity check that a second ephemeral endpoint gets a distinct ID.
    let client = Endpoint::builder(presets::Minimal)
        .clear_ip_transports()
        .bind_addr(loopback)
        .expect("bind addr")
        .relay_mode(iroh::RelayMode::Disabled)
        .clear_address_lookup()
        .portmapper_config(iroh::endpoint::PortmapperConfig::Disabled)
        .net_report_config(iroh::NetReportConfig::minimal())
        .bind()
        .await
        .expect("bind ephemeral client");
    let _: EndpointAddr = restarted_ep.addr();
    assert_ne!(client.id(), restarted_ep.id());
    client.close().await;
    restarted_ep.close().await;
}

#[cfg(target_os = "windows")]
#[test]
#[ignore = "requires an unlocked Windows Credential Manager session; uses a disposable probe entry"]
fn windows_credential_manager_identity_seed_probe() {
    use ingot_remote::identity::OsIdentitySecretStore;
    use std::time::{SystemTime, UNIX_EPOCH};

    let nanos = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|duration| duration.as_nanos())
        .unwrap_or(0);
    let probe_entry = format!("a3-probe-{}-{nanos}", std::process::id());

    let result = (|| -> Result<(), IdentityVaultError> {
        let initial = IdentityVaultAdapter::new(
            OsIdentitySecretStore,
            REMOTE_IDENTITY_SERVICE,
            probe_entry.clone(),
        )?;

        assert_eq!(initial.read_seed()?, None);
        assert_eq!(
            initial.load_identity(TrustPresence::NoExistingTrust)?,
            IdentityLoadOutcome::FirstUse
        );

        let seed_one = sample_seed(0x21);
        initial.write_seed(&seed_one)?;
        drop(initial);

        // New adapter instance simulates reading after process restart.
        let after_restart = IdentityVaultAdapter::new(
            OsIdentitySecretStore,
            REMOTE_IDENTITY_SERVICE,
            probe_entry.clone(),
        )?;
        assert_eq!(after_restart.read_seed()?, Some(seed_one));
        assert_eq!(
            after_restart.load_identity(TrustPresence::HasExistingTrust)?,
            IdentityLoadOutcome::Ready(sample_seed(0x21))
        );

        let seed_two = sample_seed(0x88);
        after_restart.write_seed(&seed_two)?;
        assert_eq!(after_restart.read_seed()?, Some(seed_two));

        after_restart.reset_identity()?;
        assert_eq!(after_restart.read_seed()?, None);
        assert_eq!(
            after_restart.load_identity(TrustPresence::HasExistingTrust)?,
            IdentityLoadOutcome::MissingKeyWithExistingTrust
        );
        after_restart.reset_identity()?;
        Ok(())
    })();

    let cleanup =
        IdentityVaultAdapter::new(OsIdentitySecretStore, REMOTE_IDENTITY_SERVICE, probe_entry)
            .and_then(|adapter| adapter.reset_identity());

    result.expect("Windows Credential Manager probe roundtrip should succeed");
    cleanup.expect("disposable probe entry cleanup should succeed");
}
