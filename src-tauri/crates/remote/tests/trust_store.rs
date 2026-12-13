use std::collections::{HashMap, VecDeque};
use std::fs;
use std::io;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex};

use ingot_remote::identity::{
    is_os_vault_supported, DeviceSeed, IdentityKeyError, IdentityKeyProvider, IdentitySecretStore,
    IdentityVaultAdapter, IdentityVaultError, SEED_BYTE_LEN,
};
use ingot_remote::{
    ActionCategory, CoordinatorError, Decision, DenyJournal, DenyMarker, DenyReason, GrantLevel,
    GrantRevision, IdentityAndTrustStatus, LocalTrustStorage, PeerId, PendingPairingRecord,
    RemoteTrustCoordinator, RemoteTrustPaths, ServerId, StagedTempFile, SupportedActions,
    TrustState, TrustStorageBackend, TrustStore, TrustStoreError, TrustValidationError,
    DENY_JOURNAL_SCHEMA_VERSION, TRUST_SCHEMA_VERSION,
};

static TEST_DIR_SEQ: AtomicU64 = AtomicU64::new(0);

struct UniqueTempDir {
    path: PathBuf,
}

impl UniqueTempDir {
    fn new(label: &str) -> Self {
        let seq = TEST_DIR_SEQ.fetch_add(1, Ordering::Relaxed);
        let path = std::env::temp_dir().join(format!(
            "ingot-remote-b2-{label}-{}-{seq}",
            std::process::id()
        ));
        if path.exists() {
            let _ = fs::remove_dir_all(&path);
        }
        fs::create_dir_all(&path).expect("create isolated test tempdir");
        Self { path }
    }

    fn path(&self) -> &Path {
        &self.path
    }
}

impl Drop for UniqueTempDir {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.path);
    }
}

#[derive(Default)]
struct FakeVaultState {
    entries: HashMap<(String, String), String>,
}

#[derive(Clone, Default)]
struct FakeIdentityStore(Arc<Mutex<FakeVaultState>>);

impl FakeIdentityStore {
    fn delete_raw(&self, service: &str, entry: &str) {
        self.0
            .lock()
            .expect("fake vault lock")
            .entries
            .remove(&(service.to_owned(), entry.to_owned()));
    }
}

impl IdentitySecretStore for FakeIdentityStore {
    fn read(&self, service: &str, entry: &str) -> Result<Option<String>, IdentityVaultError> {
        Ok(self
            .0
            .lock()
            .expect("fake vault lock")
            .entries
            .get(&(service.to_owned(), entry.to_owned()))
            .cloned())
    }

    fn write(&self, service: &str, entry: &str, secret: &str) -> Result<(), IdentityVaultError> {
        self.0
            .lock()
            .expect("fake vault lock")
            .entries
            .insert((service.to_owned(), entry.to_owned()), secret.to_owned());
        Ok(())
    }

    fn delete(&self, service: &str, entry: &str) -> Result<(), IdentityVaultError> {
        self.0
            .lock()
            .expect("fake vault lock")
            .entries
            .remove(&(service.to_owned(), entry.to_owned()));
        Ok(())
    }
}

struct DeterministicKeyProvider {
    seeds: Mutex<VecDeque<DeviceSeed>>,
}

impl DeterministicKeyProvider {
    fn with_tags(tags: &[u8]) -> Self {
        let seeds = tags
            .iter()
            .map(|&tag| DeviceSeed::from_bytes([tag; SEED_BYTE_LEN]))
            .collect();
        Self {
            seeds: Mutex::new(seeds),
        }
    }
}

impl IdentityKeyProvider for DeterministicKeyProvider {
    fn generate_seed(&self) -> Result<DeviceSeed, IdentityKeyError> {
        self.seeds
            .lock()
            .expect("key provider lock")
            .pop_front()
            .ok_or(IdentityKeyError::Generation("no deterministic seed queued"))
    }

    fn derive_peer_id(&self, seed: &DeviceSeed) -> Result<PeerId, IdentityKeyError> {
        let mut hex = String::with_capacity(PeerId::HEX_LEN);
        for byte in seed.as_bytes() {
            use std::fmt::Write as _;
            let _ = write!(&mut hex, "{:02x}", byte ^ 0x5a);
        }
        Ok(PeerId::new(hex)?)
    }
}

#[derive(Clone, Copy, PartialEq, Eq)]
enum FaultStep {
    ReadTrust,
    Stage,
    Write,
    Flush,
    Replace,
    RemoveJournal,
}

#[derive(Clone, Copy, PartialEq, Eq)]
enum FaultTarget {
    TrustFile,
    DenyJournal,
}

struct InjectedFault {
    target: FaultTarget,
    step: FaultStep,
    kind: io::ErrorKind,
}

#[derive(Default)]
struct FaultState {
    faults: VecDeque<InjectedFault>,
}

#[derive(Clone, Default)]
struct FaultyTrustStorage {
    inner: LocalTrustStorage,
    state: Arc<Mutex<FaultState>>,
}

impl FaultyTrustStorage {
    fn push_fault(&self, target: FaultTarget, step: FaultStep, kind: io::ErrorKind) {
        self.state
            .lock()
            .expect("fault lock")
            .faults
            .push_back(InjectedFault { target, step, kind });
    }

    fn take_fault(&self, path: &Path, step: FaultStep) -> io::Result<()> {
        let mut guard = self.state.lock().expect("fault lock");
        let matches_front = guard
            .faults
            .front()
            .is_some_and(|fault| fault.step == step && path_matches_target(path, fault.target));
        if matches_front {
            if let Some(fault) = guard.faults.pop_front() {
                return Err(io::Error::new(fault.kind, "injected storage fault"));
            }
        }
        Ok(())
    }

    fn take_stage_fault(&self, target_name: &str, step: FaultStep) -> io::Result<()> {
        let mut guard = self.state.lock().expect("fault lock");
        let matches_front = guard.faults.front().is_some_and(|fault| {
            fault.step == step
                && match fault.target {
                    FaultTarget::TrustFile => target_name == ingot_remote::TRUST_FILE_NAME,
                    FaultTarget::DenyJournal => target_name == ingot_remote::DENY_JOURNAL_FILE_NAME,
                }
        });
        if matches_front {
            if let Some(fault) = guard.faults.pop_front() {
                return Err(io::Error::new(fault.kind, "injected staged fault"));
            }
        }
        Ok(())
    }
}

fn path_matches_target(path: &Path, target: FaultTarget) -> bool {
    let file_name = path
        .file_name()
        .and_then(|name| name.to_str())
        .unwrap_or("");
    match target {
        FaultTarget::TrustFile => {
            file_name == ingot_remote::TRUST_FILE_NAME
                || file_name.starts_with(&format!(".{}.", ingot_remote::TRUST_FILE_NAME))
        }
        FaultTarget::DenyJournal => {
            file_name == ingot_remote::DENY_JOURNAL_FILE_NAME
                || file_name.starts_with(&format!(".{}.", ingot_remote::DENY_JOURNAL_FILE_NAME))
        }
    }
}

impl TrustStorageBackend for FaultyTrustStorage {
    fn read_file(&self, path: &Path) -> io::Result<Option<Vec<u8>>> {
        if path_matches_target(path, FaultTarget::TrustFile) {
            self.take_fault(path, FaultStep::ReadTrust)?;
        }
        self.inner.read_file(path)
    }

    fn remove_file(&self, path: &Path) -> io::Result<()> {
        if path_matches_target(path, FaultTarget::DenyJournal) {
            self.take_fault(path, FaultStep::RemoveJournal)?;
        }
        self.inner.remove_file(path)
    }

    fn ensure_dir(&self, dir: &Path) -> io::Result<()> {
        self.inner.ensure_dir(dir)
    }

    fn stage_temp(&self, parent: &Path, target_name: &str) -> io::Result<StagedTempFile> {
        self.take_stage_fault(target_name, FaultStep::Stage)?;
        self.inner.stage_temp(parent, target_name)
    }

    fn write_staged(&self, staged: &mut StagedTempFile, bytes: &[u8]) -> io::Result<()> {
        let staged_path = staged.path().to_path_buf();
        self.take_fault(&staged_path, FaultStep::Write)?;
        self.inner.write_staged(staged, bytes)
    }

    fn flush_staged(&self, staged: &mut StagedTempFile) -> io::Result<()> {
        let staged_path = staged.path().to_path_buf();
        self.take_fault(&staged_path, FaultStep::Flush)?;
        self.inner.flush_staged(staged)
    }

    fn replace_staged(&self, staged: StagedTempFile, destination: &Path) -> io::Result<()> {
        self.take_fault(destination, FaultStep::Replace)?;
        self.inner.replace_staged(staged, destination)
    }
}

fn peer(fill: char) -> PeerId {
    let raw: String = std::iter::repeat_n(fill, PeerId::HEX_LEN).collect();
    PeerId::new(raw).expect("valid peer id")
}

fn server(name: &str) -> ServerId {
    ServerId::new(name).expect("valid server id")
}

#[test]
fn first_use_distinguishes_missing_files_without_creating_storage() {
    let dir = UniqueTempDir::new("first-use");
    let paths = RemoteTrustPaths::from_data_dir(dir.path());
    let store = TrustStore::new(paths.clone());

    let outcome = store.load().expect("first-use load succeeds");
    assert!(outcome.is_first_use);
    assert_eq!(outcome.recovered_pending_markers, 0);
    assert_eq!(outcome.state, TrustState::empty());
    assert!(!paths.trust_file.exists());
    assert!(!paths.deny_journal_file.exists());

    let vault =
        IdentityVaultAdapter::remote_default(FakeIdentityStore::default()).expect("valid vault");
    let coordinator =
        RemoteTrustCoordinator::new(vault, DeterministicKeyProvider::with_tags(&[0x11]), store);
    let status = coordinator
        .load_identity_and_trust()
        .expect("coordinator first-use load succeeds");
    assert!(matches!(status, IdentityAndTrustStatus::FirstUse { .. }));
    assert!(!paths.trust_file.exists());
}

#[test]
fn ensure_local_identity_generates_seed_on_first_use_and_survives_restart() {
    let dir = UniqueTempDir::new("identity-restart");
    let paths = RemoteTrustPaths::from_data_dir(dir.path());
    let vault_store = FakeIdentityStore::default();

    let first_peer_id = {
        let store = TrustStore::new(paths.clone());
        let vault = IdentityVaultAdapter::remote_default(vault_store.clone()).expect("vault");
        let coordinator = RemoteTrustCoordinator::new(
            vault,
            DeterministicKeyProvider::with_tags(&[0x22, 0x33]),
            store,
        );

        let verified = coordinator
            .ensure_local_identity()
            .expect("first-use key generation succeeds");
        assert_eq!(
            verified.trust.expected_local_peer_id.as_ref(),
            Some(&verified.local_peer_id)
        );
        assert_eq!(verified.trust.grant_revision, GrantRevision::new(1));

        // Second call reuses existing seed without rotating or bumping revision.
        let repeated = coordinator
            .ensure_local_identity()
            .expect("idempotent ensure_local_identity");
        assert_eq!(repeated.local_peer_id, verified.local_peer_id);
        assert_eq!(repeated.seed, verified.seed);
        assert_eq!(repeated.trust.grant_revision, GrantRevision::new(1));
        verified.local_peer_id
    };

    // Simulate process restart with fresh instances over the same tempdir and vault.
    let restarted_store = TrustStore::new(paths);
    let restarted_vault = IdentityVaultAdapter::remote_default(vault_store).expect("vault");
    let restarted_coordinator = RemoteTrustCoordinator::new(
        restarted_vault,
        DeterministicKeyProvider::with_tags(&[0x99]),
        restarted_store,
    );
    match restarted_coordinator
        .load_identity_and_trust()
        .expect("load after restart")
    {
        IdentityAndTrustStatus::Ready {
            local_peer_id,
            trust,
            ..
        } => {
            assert_eq!(local_peer_id, first_peer_id);
            assert_eq!(trust.expected_local_peer_id, Some(first_peer_id));
        }
        other => panic!("expected Ready after restart, got {other:?}"),
    }
}

#[test]
fn corrupt_or_newer_schema_trust_file_fails_closed_and_preserves_damaged_data() {
    let dir = UniqueTempDir::new("corrupt-trust");
    let paths = RemoteTrustPaths::from_data_dir(dir.path());
    fs::create_dir_all(paths.trust_file.parent().expect("remote dir")).expect("mkdir");

    type ErrorCheck = fn(&TrustStoreError) -> bool;
    let cases: [(&str, ErrorCheck); 3] = [
        ("{not valid json", |err| {
            matches!(err, TrustStoreError::CorruptTrustFile { .. })
        }),
        (
            r#"{"schemaVersion":1,"grantRevision":0,"peerz":{}}"#,
            |err| matches!(err, TrustStoreError::CorruptTrustFile { .. }),
        ),
        (
            &format!(
                r#"{{"schemaVersion":{},"grantRevision":1,"peers":{{}}}}"#,
                TRUST_SCHEMA_VERSION + 1
            ),
            |err| matches!(err, TrustStoreError::UnsupportedTrustSchemaVersion { found, .. } if *found == TRUST_SCHEMA_VERSION + 1),
        ),
    ];

    for (raw_payload, check_err) in cases {
        fs::write(&paths.trust_file, raw_payload.as_bytes()).expect("write damaged trust file");
        let store = TrustStore::new(paths.clone());

        let load_err = store.load().expect_err("damaged trust file must fail");
        assert!(check_err(&load_err), "unexpected error: {load_err}");

        // Write operations must also refuse to overwrite corrupt files.
        let write_err = store
            .bind_local_peer_id(peer('a'))
            .expect_err("bind must not overwrite damaged trust file");
        assert!(check_err(&write_err), "unexpected error: {write_err}");

        assert_eq!(
            fs::read(&paths.trust_file).expect("read preserved damaged file"),
            raw_payload.as_bytes()
        );
    }

    // Valid JSON missing expectedLocalPeerId while peers exist must fail validation, preserving file.
    let inconsistent = serde_json::json!({
        "schemaVersion": 1,
        "grantRevision": 1,
        "peers": {
            peer('b').as_str(): {
                "grants": {}
            }
        }
    })
    .to_string();
    fs::write(&paths.trust_file, inconsistent.as_bytes()).expect("write inconsistent trust file");
    let store = TrustStore::new(paths.clone());
    let err = store.load().expect_err("inconsistent trust must fail");
    assert!(matches!(
        err,
        TrustStoreError::InvalidTrustState {
            source: TrustValidationError::MissingExpectedLocalPeerId,
            ..
        }
    ));
    assert_eq!(
        fs::read(&paths.trust_file).expect("read preserved inconsistent file"),
        inconsistent.as_bytes()
    );
}

#[test]
fn unreadable_trust_file_and_corrupt_or_newer_journal_fail_closed() {
    let dir = UniqueTempDir::new("unreadable-and-journal");
    let paths = RemoteTrustPaths::from_data_dir(dir.path());
    let storage = FaultyTrustStorage::default();
    let store = TrustStore::with_backend(paths.clone(), storage.clone());

    store.bind_local_peer_id(peer('a')).expect("bind identity");
    let previous_trust = fs::read(&paths.trust_file).expect("read trust");

    // Unreadable trust file returns Io error without modifying trust.json.
    storage.push_fault(
        FaultTarget::TrustFile,
        FaultStep::ReadTrust,
        io::ErrorKind::PermissionDenied,
    );
    let read_err = store.load().expect_err("unreadable trust file must fail");
    assert!(matches!(
        read_err,
        TrustStoreError::Io {
            operation: "read",
            ..
        }
    ));
    assert_eq!(
        fs::read(&paths.trust_file).expect("trust intact"),
        previous_trust
    );

    // Corrupt deny journal fails closed and preserves both files.
    let corrupt_journal = b"{corrupt-journal";
    fs::write(&paths.deny_journal_file, corrupt_journal).expect("write corrupt journal");
    let journal_err = store.load().expect_err("corrupt journal must fail");
    assert!(matches!(
        journal_err,
        TrustStoreError::CorruptDenyJournal { .. }
    ));
    assert_eq!(
        fs::read(&paths.deny_journal_file).expect("journal preserved"),
        corrupt_journal
    );

    // Newer unsupported deny journal schema version fails closed and preserves file.
    let newer_journal = serde_json::json!({
        "schemaVersion": DENY_JOURNAL_SCHEMA_VERSION + 1,
        "markers": [{ "kind": "resetTrust" }]
    })
    .to_string();
    fs::write(&paths.deny_journal_file, newer_journal.as_bytes()).expect("write newer journal");
    let version_err = store.load().expect_err("newer journal version must fail");
    assert!(matches!(
        version_err,
        TrustStoreError::UnsupportedJournalSchemaVersion { found, .. }
            if found == DENY_JOURNAL_SCHEMA_VERSION + 1
    ));
    assert_eq!(
        fs::read(&paths.deny_journal_file).expect("newer journal preserved"),
        newer_journal.as_bytes()
    );

    // Missing trust.json with non-reset pending marker fails closed.
    fs::remove_file(&paths.trust_file).expect("remove trust");
    let pending_revoke = DenyJournal::single(DenyMarker::RevokePeer { peer_id: peer('b') });
    fs::write(
        &paths.deny_journal_file,
        serde_json::to_vec(&pending_revoke).expect("serialize journal"),
    )
    .expect("write pending journal");
    let missing_err = store
        .load()
        .expect_err("missing trust with pending revoke must fail");
    assert!(matches!(
        missing_err,
        TrustStoreError::MissingTrustWithPendingJournal { .. }
    ));
}

#[test]
fn key_mismatch_and_missing_key_fail_closed_and_require_explicit_reset() {
    let dir = UniqueTempDir::new("key-mismatch");
    let paths = RemoteTrustPaths::from_data_dir(dir.path());
    let vault_store = FakeIdentityStore::default();
    let provider_a = DeterministicKeyProvider::with_tags(&[0x10]);
    let provider_b = DeterministicKeyProvider::with_tags(&[0x20]);

    let local_peer_a = {
        let store = TrustStore::new(paths.clone());
        let vault = IdentityVaultAdapter::remote_default(vault_store.clone()).expect("vault");
        let coordinator = RemoteTrustCoordinator::new(vault, provider_a, store);
        let verified = coordinator.ensure_local_identity().expect("ensure a");
        coordinator
            .trust_store()
            .register_peer(peer('c'), Some("Peer C".into()), Some(1_700_000_000_000))
            .expect("register peer");
        verified.local_peer_id
    };

    // Overwrite vault seed with a mismatched key while trust expects local_peer_a.
    let wrong_seed = provider_b.generate_seed().expect("seed b");
    let wrong_peer = provider_b.derive_peer_id(&wrong_seed).expect("peer b");
    assert_ne!(local_peer_a, wrong_peer);
    IdentityVaultAdapter::remote_default(vault_store.clone())
        .expect("vault")
        .write_seed(&wrong_seed)
        .expect("write wrong seed");

    {
        let store = TrustStore::new(paths.clone());
        let vault = IdentityVaultAdapter::remote_default(vault_store.clone()).expect("vault");
        let coordinator = RemoteTrustCoordinator::new(vault, provider_b, store);

        match coordinator
            .load_identity_and_trust()
            .expect("load reports key mismatch")
        {
            IdentityAndTrustStatus::KeyMismatch {
                expected, actual, ..
            } => {
                assert_eq!(expected, local_peer_a);
                assert_eq!(actual, wrong_peer);
            }
            other => panic!("expected KeyMismatch, got {other:?}"),
        }

        let err = coordinator
            .ensure_local_identity()
            .expect_err("ensure_local_identity must fail closed on mismatch");
        assert!(matches!(err, CoordinatorError::KeyMismatch { .. }));
    }

    // Delete seed while trust still exists -> MissingKeyWithExistingTrust.
    vault_store.delete_raw(
        ingot_remote::REMOTE_IDENTITY_SERVICE,
        ingot_remote::REMOTE_IDENTITY_ENTRY,
    );
    let store = TrustStore::new(paths.clone());
    let vault = IdentityVaultAdapter::remote_default(vault_store.clone()).expect("vault");
    let coordinator =
        RemoteTrustCoordinator::new(vault, DeterministicKeyProvider::with_tags(&[0x30]), store);

    match coordinator
        .load_identity_and_trust()
        .expect("load reports missing key")
    {
        IdentityAndTrustStatus::MissingKeyWithExistingTrust {
            expected_local_peer_id,
            ..
        } => assert_eq!(expected_local_peer_id, local_peer_a),
        other => panic!("expected MissingKeyWithExistingTrust, got {other:?}"),
    }

    let missing_err = coordinator
        .ensure_local_identity()
        .expect_err("missing key with trust must fail closed");
    assert!(matches!(
        missing_err,
        CoordinatorError::MissingKeyWithExistingTrust { .. }
    ));

    // Explicit reset clears trust & vault, allowing clean re-enrollment.
    let reset_state = coordinator
        .reset_trust_and_identity()
        .expect("explicit reset succeeds");
    assert!(!reset_state.has_existing_trust());
    assert!(matches!(
        coordinator.load_identity_and_trust().expect("load"),
        IdentityAndTrustStatus::FirstUse { .. }
    ));

    let re_enrolled = coordinator
        .ensure_local_identity()
        .expect("re-enrollment after reset succeeds");
    assert_ne!(re_enrolled.local_peer_id, local_peer_a);
}

#[test]
fn concurrent_grant_edits_are_serialized_with_monotonic_revision_and_no_lost_updates() {
    let dir = UniqueTempDir::new("concurrent-grants");
    let paths = RemoteTrustPaths::from_data_dir(dir.path());
    let store = TrustStore::new(paths);

    store.bind_local_peer_id(peer('0')).expect("bind local");
    let initial_rev = store.load().expect("load").state.grant_revision.as_u64();

    let thread_count = 8usize;
    let servers_per_thread = 4usize;
    let peer_chars = ['a', 'b', 'c', 'd', 'e', 'f', '1', '2'];

    for (idx, &ch) in peer_chars.iter().enumerate() {
        store
            .register_peer(peer(ch), Some(format!("Peer {idx}")), None)
            .expect("register peer");
    }
    let after_register_rev = store.load().expect("load").state.grant_revision.as_u64();
    assert_eq!(after_register_rev, initial_rev + thread_count as u64);

    let store_ref = &store;
    let observed_revisions = std::thread::scope(|scope| {
        let mut handles = Vec::with_capacity(thread_count);
        for (idx, &ch) in peer_chars.iter().enumerate() {
            handles.push(scope.spawn(move || {
                let mut revs = Vec::with_capacity(servers_per_thread);
                let target_peer = peer(ch);
                for srv_idx in 0..servers_per_thread {
                    let srv = server(&format!("srv-{idx}-{srv_idx}"));
                    let level = GrantLevel::ALL[(srv_idx % 3) + 1];
                    let updated = store_ref
                        .set_grant(&target_peer, srv, level)
                        .expect("concurrent set_grant succeeds");
                    revs.push(updated.grant_revision.as_u64());
                }
                revs
            }));
        }
        let mut all = Vec::new();
        for handle in handles {
            all.extend(handle.join().expect("thread finished"));
        }
        all
    });

    let total_edits = thread_count * servers_per_thread;
    assert_eq!(observed_revisions.len(), total_edits);

    let final_state = store.load().expect("final load").state;
    assert_eq!(
        final_state.grant_revision.as_u64(),
        after_register_rev + total_edits as u64
    );

    for (idx, &ch) in peer_chars.iter().enumerate() {
        let target_peer = peer(ch);
        for srv_idx in 0..servers_per_thread {
            let srv = server(&format!("srv-{idx}-{srv_idx}"));
            let expected = GrantLevel::ALL[(srv_idx % 3) + 1];
            assert_eq!(
                final_state.effective_grant(&target_peer, &srv),
                Some(expected)
            );
        }
    }
}

#[test]
fn interrupted_replacement_preserves_previous_trust_and_cleans_staged_tempfiles() {
    let dir = UniqueTempDir::new("interrupted-replace");
    let paths = RemoteTrustPaths::from_data_dir(dir.path());
    let storage = FaultyTrustStorage::default();
    let store = TrustStore::with_backend(paths.clone(), storage.clone());

    let peer_a = peer('a');
    let srv = server("srv-1");
    store.bind_local_peer_id(peer('0')).expect("bind local");
    store
        .register_peer(peer_a.clone(), Some("Alpha".into()), None)
        .expect("register peer");
    store
        .set_grant(&peer_a, srv.clone(), GrantLevel::View)
        .expect("initial View grant");
    let previous_bytes = fs::read(&paths.trust_file).expect("read previous trust.json");

    // Interrupt upgrade replacement.
    storage.push_fault(
        FaultTarget::TrustFile,
        FaultStep::Replace,
        io::ErrorKind::PermissionDenied,
    );
    let err = store
        .set_grant(&peer_a, srv.clone(), GrantLevel::Admin)
        .expect_err("interrupted replace must fail");
    assert!(matches!(
        err,
        TrustStoreError::Io {
            operation: "replace",
            ..
        }
    ));

    // Previous trust.json is intact and no staged .tmp files remain.
    assert_eq!(
        fs::read(&paths.trust_file).expect("trust intact"),
        previous_bytes
    );
    let remote_entries: Vec<_> = fs::read_dir(paths.trust_file.parent().expect("remote dir"))
        .expect("read remote dir")
        .map(|entry| entry.expect("dir entry").file_name())
        .collect();
    assert_eq!(remote_entries.len(), 1);

    let reloaded = store.load().expect("reload after failed upgrade");
    assert_eq!(
        reloaded.state.effective_grant(&peer_a, &srv),
        Some(GrantLevel::View)
    );
}

#[test]
fn unresolved_revocation_and_downgrade_markers_recover_as_denied_on_reload() {
    let dir = UniqueTempDir::new("marker-recovery");
    let paths = RemoteTrustPaths::from_data_dir(dir.path());
    let storage = FaultyTrustStorage::default();

    let peer_a = peer('a');
    let peer_b = peer('b');
    let srv_1 = server("srv-1");
    let srv_2 = server("srv-2");
    let supported = SupportedActions::all();

    {
        let store = TrustStore::with_backend(paths.clone(), storage.clone());
        store.bind_local_peer_id(peer('0')).expect("bind");
        store
            .register_peer(peer_a.clone(), Some("A".into()), None)
            .expect("register a");
        store
            .register_peer(peer_b.clone(), Some("B".into()), None)
            .expect("register b");
        store
            .set_grant(&peer_a, srv_1.clone(), GrantLevel::Admin)
            .expect("grant a admin");
        store
            .set_grant(&peer_b, srv_1.clone(), GrantLevel::Admin)
            .expect("grant b admin");
        store
            .set_grant(&peer_b, srv_2.clone(), GrantLevel::Operate)
            .expect("grant b operate");

        // 1. Crash after writing DowngradeGrant marker (Admin -> View) for peer_b on srv_1.
        storage.push_fault(
            FaultTarget::TrustFile,
            FaultStep::Replace,
            io::ErrorKind::Interrupted,
        );
        let err = store
            .set_grant(&peer_b, srv_1.clone(), GrantLevel::View)
            .expect_err("simulated crash during downgrade replace");
        assert!(matches!(
            err,
            TrustStoreError::Io {
                operation: "replace",
                ..
            }
        ));
        assert!(paths.deny_journal_file.exists());
    }

    // Simulated restart: reload recovers DowngradeGrant as View, never Admin, and clears marker.
    {
        let restarted = TrustStore::new(paths.clone());
        let outcome = restarted.load().expect("recover downgrade marker");
        assert_eq!(outcome.recovered_pending_markers, 1);
        assert!(!paths.deny_journal_file.exists());
        assert_eq!(
            outcome.state.effective_grant(&peer_b, &srv_1),
            Some(GrantLevel::View)
        );
        assert_eq!(
            restarted
                .authorize_request(
                    true,
                    &peer_b,
                    &srv_1,
                    ActionCategory::ConsoleCommand,
                    &supported
                )
                .expect("authorize"),
            Decision::Denied(DenyReason::InsufficientGrant)
        );
    }

    // 2. Crash after writing RevokePeer marker for peer_a.
    {
        let store = TrustStore::with_backend(paths.clone(), storage.clone());
        storage.push_fault(
            FaultTarget::TrustFile,
            FaultStep::Replace,
            io::ErrorKind::Interrupted,
        );
        let err = store
            .revoke_peer(&peer_a)
            .expect_err("simulated crash during revoke replace");
        assert!(matches!(
            err,
            TrustStoreError::Io {
                operation: "replace",
                ..
            }
        ));
        assert!(paths.deny_journal_file.exists());
    }

    // Simulated restart: peer_a must recover as revoked and never resurrect.
    {
        let restarted = TrustStore::new(paths.clone());
        let outcome = restarted.load().expect("recover revoke marker");
        assert_eq!(outcome.recovered_pending_markers, 1);
        assert!(!paths.deny_journal_file.exists());
        assert!(!outcome.state.peers.contains_key(&peer_a));
        assert_eq!(
            restarted
                .authorize_request(
                    true,
                    &peer_a,
                    &srv_1,
                    ActionCategory::ViewStatus,
                    &supported
                )
                .expect("authorize"),
            Decision::Denied(DenyReason::UnknownPeer)
        );

        // Subsequent load remains revoked.
        let second_load = restarted.load().expect("second load");
        assert_eq!(second_load.recovered_pending_markers, 0);
        assert!(!second_load.state.peers.contains_key(&peer_a));
    }

    // 3. Crash after writing RemoveServerGrants marker for srv_2.
    {
        let store = TrustStore::with_backend(paths.clone(), storage.clone());
        storage.push_fault(
            FaultTarget::TrustFile,
            FaultStep::Replace,
            io::ErrorKind::Interrupted,
        );
        let err = store
            .remove_server_grants(&srv_2)
            .expect_err("simulated crash during remove_server_grants replace");
        assert!(matches!(
            err,
            TrustStoreError::Io {
                operation: "replace",
                ..
            }
        ));
        assert!(paths.deny_journal_file.exists());
    }

    let final_restarted = TrustStore::new(paths.clone());
    let final_outcome = final_restarted
        .load()
        .expect("recover remove_server_grants");
    assert_eq!(final_outcome.recovered_pending_markers, 1);
    assert!(!paths.deny_journal_file.exists());
    assert_eq!(
        final_restarted
            .authorize_request(
                true,
                &peer_b,
                &srv_2,
                ActionCategory::ViewStatus,
                &supported
            )
            .expect("authorize"),
        Decision::Denied(DenyReason::Unavailable)
    );
    assert_eq!(
        final_restarted
            .authorize_request(
                true,
                &peer_b,
                &srv_1,
                ActionCategory::ViewStatus,
                &supported
            )
            .expect("authorize"),
        Decision::Allowed
    );

    // 4. Crash after writing DowngradeGrant (View -> None) for peer_b on srv_1.
    {
        let store = TrustStore::with_backend(paths.clone(), storage.clone());
        storage.push_fault(
            FaultTarget::TrustFile,
            FaultStep::Replace,
            io::ErrorKind::Interrupted,
        );
        let err = store
            .set_grant(&peer_b, srv_1.clone(), GrantLevel::None)
            .expect_err("simulated crash during View -> None downgrade");
        assert!(matches!(
            err,
            TrustStoreError::Io {
                operation: "replace",
                ..
            }
        ));
        assert!(paths.deny_journal_file.exists());
    }

    let after_none_restarted = TrustStore::new(paths.clone());
    let none_outcome = after_none_restarted
        .load()
        .expect("recover View -> None downgrade");
    assert_eq!(none_outcome.recovered_pending_markers, 1);
    assert!(!paths.deny_journal_file.exists());
    assert_eq!(
        after_none_restarted
            .authorize_request(
                true,
                &peer_b,
                &srv_1,
                ActionCategory::ViewStatus,
                &supported
            )
            .expect("authorize"),
        Decision::Denied(DenyReason::Unavailable)
    );

    // 5. Crash after writing ResetTrust marker before replacing trust.json.
    {
        let store = TrustStore::with_backend(paths.clone(), storage.clone());
        storage.push_fault(
            FaultTarget::TrustFile,
            FaultStep::Replace,
            io::ErrorKind::Interrupted,
        );
        let err = store
            .reset_trust()
            .expect_err("simulated crash during reset_trust replace");
        assert!(matches!(
            err,
            TrustStoreError::Io {
                operation: "replace",
                ..
            }
        ));
        assert!(paths.deny_journal_file.exists());
    }

    let after_reset_restarted = TrustStore::new(paths.clone());
    let reset_outcome = after_reset_restarted
        .load()
        .expect("recover ResetTrust marker");
    assert_eq!(reset_outcome.recovered_pending_markers, 1);
    assert!(!paths.deny_journal_file.exists());
    assert!(!reset_outcome.state.has_existing_trust());
    assert_eq!(
        after_reset_restarted
            .authorize_request(
                true,
                &peer_b,
                &srv_1,
                ActionCategory::ViewStatus,
                &supported
            )
            .expect("authorize"),
        Decision::Denied(DenyReason::UnknownPeer)
    );

    // 6. Crash if marker removal fails after trust.json was already persisted -> idempotent recovery.
    {
        let store = TrustStore::with_backend(paths.clone(), storage.clone());
        store.bind_local_peer_id(peer('0')).expect("rebind");
        store
            .register_peer(peer_a.clone(), Some("A".into()), None)
            .expect("re-register");
        store
            .set_grant(&peer_a, srv_1.clone(), GrantLevel::Admin)
            .expect("re-grant");
        storage.push_fault(
            FaultTarget::DenyJournal,
            FaultStep::RemoveJournal,
            io::ErrorKind::PermissionDenied,
        );
        let err = store
            .revoke_peer(&peer_a)
            .expect_err("marker cleanup failure is surfaced");
        assert!(matches!(
            err,
            TrustStoreError::Io {
                operation: "remove",
                ..
            }
        ));
        assert!(paths.deny_journal_file.exists());
    }

    let cleanup_restarted = TrustStore::new(paths.clone());
    let cleanup_outcome = cleanup_restarted
        .load()
        .expect("idempotent recovery clears leftover marker");
    assert_eq!(cleanup_outcome.recovered_pending_markers, 1);
    assert!(!paths.deny_journal_file.exists());
    assert!(!cleanup_outcome.state.peers.contains_key(&peer_a));
}

#[test]
fn deny_marker_write_failure_fails_closed_and_halts_inbound_access() {
    for step in [
        FaultStep::Stage,
        FaultStep::Write,
        FaultStep::Flush,
        FaultStep::Replace,
    ] {
        let dir = UniqueTempDir::new("marker-write-fail");
        let paths = RemoteTrustPaths::from_data_dir(dir.path());
        let storage = FaultyTrustStorage::default();
        let store = TrustStore::with_backend(paths.clone(), storage.clone());

        let peer_a = peer('a');
        let srv = server("srv-1");
        store.bind_local_peer_id(peer('0')).expect("bind");
        store
            .register_peer(peer_a.clone(), Some("A".into()), None)
            .expect("register");
        store
            .set_grant(&peer_a, srv.clone(), GrantLevel::Admin)
            .expect("grant admin");
        let before_trust = fs::read(&paths.trust_file).expect("read trust");

        storage.push_fault(
            FaultTarget::DenyJournal,
            step,
            io::ErrorKind::ReadOnlyFilesystem,
        );
        let err = store
            .revoke_peer(&peer_a)
            .expect_err("marker write failure must fail closed");
        assert!(
            matches!(err, TrustStoreError::RevocationUnpersisted { .. }),
            "expected RevocationUnpersisted, got {err}"
        );

        // Inbound access is halted immediately in this process until restart.
        assert!(store.is_inbound_halted());
        assert!(matches!(
            store.load(),
            Err(TrustStoreError::InboundAccessHalted)
        ));
        assert!(matches!(
            store.authorize_request(
                true,
                &peer_a,
                &srv,
                ActionCategory::ViewStatus,
                &SupportedActions::all()
            ),
            Err(TrustStoreError::InboundAccessHalted)
        ));
        assert_eq!(
            fs::read(&paths.trust_file).expect("trust intact"),
            before_trust
        );
        assert!(!paths.deny_journal_file.exists());
    }
}

#[test]
fn server_deletion_removes_grants_durably_so_server_id_reuse_has_no_access() {
    let dir = UniqueTempDir::new("server-id-reuse");
    let paths = RemoteTrustPaths::from_data_dir(dir.path());
    let store = TrustStore::new(paths.clone());

    let peer_a = peer('a');
    let peer_b = peer('b');
    let reused_server_id = server("survival-world");
    let kept_server_id = server("creative-world");
    let supported = SupportedActions::all();

    store.bind_local_peer_id(peer('0')).expect("bind");
    store
        .register_peer(peer_a.clone(), None, None)
        .expect("reg a");
    store
        .register_peer(peer_b.clone(), None, None)
        .expect("reg b");
    store
        .set_grant(&peer_a, reused_server_id.clone(), GrantLevel::Admin)
        .expect("a admin");
    store
        .set_grant(&peer_a, kept_server_id.clone(), GrantLevel::View)
        .expect("a view kept");
    store
        .set_grant(&peer_b, reused_server_id.clone(), GrantLevel::Operate)
        .expect("b operate");

    // Delete server grants.
    store
        .remove_server_grants(&reused_server_id)
        .expect("remove server grants");
    // Second removal is idempotent.
    store
        .remove_server_grants(&reused_server_id)
        .expect("idempotent remove");

    // Simulate restart + re-creating/importing a new server with the exact same ServerId.
    let restarted = TrustStore::new(paths);
    for target_peer in [&peer_a, &peer_b] {
        for action in ActionCategory::ALL {
            assert_eq!(
                restarted
                    .authorize_request(true, target_peer, &reused_server_id, action, &supported)
                    .expect("authorize"),
                Decision::Denied(DenyReason::Unavailable)
            );
        }
    }
    assert_eq!(
        restarted
            .authorize_request(
                true,
                &peer_a,
                &kept_server_id,
                ActionCategory::ViewStatus,
                &supported
            )
            .expect("authorize"),
        Decision::Allowed
    );
}

#[test]
fn pending_pairing_confers_no_rights_and_self_peer_is_rejected() {
    let dir = UniqueTempDir::new("pending-pairing");
    let paths = RemoteTrustPaths::from_data_dir(dir.path());
    let store = TrustStore::new(paths.clone());
    let local = peer('0');
    let candidate = peer('a');
    let srv = server("srv-1");

    store.bind_local_peer_id(local.clone()).expect("bind");

    let self_err = store
        .register_peer(local.clone(), None, None)
        .expect_err("cannot pair self");
    assert!(matches!(self_err, TrustStoreError::SelfPeerNotAllowed));

    store
        .set_pending_pairing(PendingPairingRecord {
            attempt_id: "attempt-1".into(),
            peer_id: candidate.clone(),
            display_name: Some("Pending Phone".into()),
            expires_at_unix_ms: 1_800_000_000_000,
            local_confirmed: true,
            peer_acknowledged: false,
        })
        .expect("save pending pairing");

    // Pending peer must have zero rights (treated as UnknownPeer in TrustPolicy).
    assert_eq!(
        store
            .authorize_request(
                true,
                &candidate,
                &srv,
                ActionCategory::List,
                &SupportedActions::all()
            )
            .expect("authorize"),
        Decision::Denied(DenyReason::UnknownPeer)
    );

    // Revoking pending peer clears pending slot durably.
    let revoked = store.revoke_peer(&candidate).expect("revoke pending peer");
    assert!(revoked.pending_pairing.is_none());
    let reloaded = TrustStore::new(paths).load().expect("reload");
    assert!(reloaded.state.pending_pairing.is_none());
}

#[test]
fn os_vault_is_supported_on_all_targets() {
    assert!(is_os_vault_supported());
}

#[test]
fn coordinator_integrates_iroh_key_provider_with_trust_store() {
    let dir = UniqueTempDir::new("iroh-coordinator");
    let paths = RemoteTrustPaths::from_data_dir(dir.path());
    let vault_store = FakeIdentityStore::default();
    let provider = ingot_remote::IrohIdentityKeyProvider;

    let store = TrustStore::new(paths.clone());
    let vault = IdentityVaultAdapter::remote_default(vault_store.clone()).expect("vault");
    let coordinator = RemoteTrustCoordinator::new(vault, provider, store);

    let verified = coordinator
        .ensure_local_identity()
        .expect("iroh key generated and bound");
    let expected_peer = provider
        .derive_peer_id(&verified.seed)
        .expect("derive peer id");
    assert_eq!(verified.local_peer_id, expected_peer);

    // Restarted coordinator derives identical PeerId and validates match.
    let restarted = RemoteTrustCoordinator::new(
        IdentityVaultAdapter::remote_default(vault_store).expect("vault"),
        provider,
        TrustStore::new(paths),
    );
    match restarted.load_identity_and_trust().expect("reload") {
        IdentityAndTrustStatus::Ready {
            local_peer_id,
            trust,
            ..
        } => {
            assert_eq!(local_peer_id, expected_peer);
            assert_eq!(trust.expected_local_peer_id, Some(expected_peer));
        }
        other => panic!("expected Ready, got {other:?}"),
    }
}

#[test]
fn peer_reachability_and_manual_addrs_validate_dedup_persist_and_purge_on_revoke() {
    use std::net::SocketAddr;

    let dir = UniqueTempDir::new("reachability");
    let paths = RemoteTrustPaths::from_data_dir(dir.path());
    let store = TrustStore::new(paths.clone());

    let local = peer('0');
    let peer_a = peer('a');
    let unpaired = peer('b');
    store.bind_local_peer_id(local).expect("bind local");
    store
        .register_peer(peer_a.clone(), Some("Alpha".into()), Some(100))
        .expect("register peer_a");

    let addr1: SocketAddr = "192.168.1.10:41001".parse().unwrap();
    let addr2: SocketAddr = "192.168.1.11:41002".parse().unwrap();
    let manual1: SocketAddr = "10.0.0.5:42000".parse().unwrap();

    // No-op for unpaired peer.
    store
        .update_peer_reachability(&unpaired, vec![addr1], 200)
        .expect("unpaired update is no-op");
    assert!(!store
        .load()
        .expect("load")
        .state
        .peers
        .contains_key(&unpaired));

    // Deduplicates and bounds last_known_addrs to 8 entries.
    let mut oversized_observed = vec![addr1, addr1, addr2];
    for idx in 0..10u16 {
        oversized_observed.push(format!("192.168.1.{}:43000", 20 + idx).parse().unwrap());
    }
    store
        .update_peer_reachability(&peer_a, oversized_observed, 300)
        .expect("update reachability");
    let after_obs = store.load().expect("load").state;
    let rec_a = after_obs.peers.get(&peer_a).expect("peer_a record");
    assert_eq!(rec_a.last_contact_unix_ms, Some(300));
    assert_eq!(rec_a.last_known_addrs.len(), ingot_remote::MAX_PEER_ADDRS);
    assert_eq!(rec_a.last_known_addrs[0], addr1);
    assert_eq!(rec_a.last_known_addrs[1], addr2);

    // Empty reachability refresh updates timestamp without wiping existing last_known_addrs.
    store
        .update_peer_reachability(&peer_a, Vec::new(), 400)
        .expect("update timestamp only");
    let after_ts = store.load().expect("load").state;
    let rec_a = after_ts.peers.get(&peer_a).expect("peer_a record");
    assert_eq!(rec_a.last_contact_unix_ms, Some(400));
    assert_eq!(rec_a.last_known_addrs.len(), ingot_remote::MAX_PEER_ADDRS);

    // Invalid addresses (port 0, unspecified, multicast, >8 manual) are rejected.
    for invalid in ["192.168.1.1:0", "0.0.0.0:41000", "239.255.73.71:41937"] {
        let bad: SocketAddr = invalid.parse().unwrap();
        assert!(matches!(
            store.update_peer_reachability(&peer_a, vec![bad], 500),
            Err(TrustStoreError::Validation(
                TrustValidationError::InvalidPeerAddress
            ))
        ));
        assert!(matches!(
            store.set_peer_manual_addrs(&peer_a, vec![bad]),
            Err(TrustStoreError::Validation(
                TrustValidationError::InvalidPeerAddress
            ))
        ));
    }

    let nine_manual: Vec<SocketAddr> = (1..=9)
        .map(|i| format!("10.0.0.{i}:42000").parse().unwrap())
        .collect();
    assert!(matches!(
        store.set_peer_manual_addrs(&peer_a, nine_manual),
        Err(TrustStoreError::Validation(
            TrustValidationError::TooManyPeerAddresses { max: 8 }
        ))
    ));

    // Set valid manual_addrs, verify persistence across reload, then purge via revoke_peer.
    let updated = store
        .set_peer_manual_addrs(&peer_a, vec![manual1, manual1])
        .expect("set manual addrs");
    assert_eq!(updated.manual_addrs, vec![manual1]);

    let reloaded = TrustStore::new(paths.clone()).load().expect("reload");
    let rec = reloaded.state.peers.get(&peer_a).expect("persisted peer");
    assert_eq!(rec.manual_addrs, vec![manual1]);
    assert_eq!(rec.last_known_addrs.len(), ingot_remote::MAX_PEER_ADDRS);

    store.revoke_peer(&peer_a).expect("revoke peer_a");
    let after_revoke = TrustStore::new(paths).load().expect("reload after revoke");
    assert!(!after_revoke.state.peers.contains_key(&peer_a));
}
