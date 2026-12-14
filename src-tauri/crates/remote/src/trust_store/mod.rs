//! Versioned trust persistence with serialized edits and durable write-ahead revocation markers.

pub mod coordinator;
pub mod error;
pub mod journal;
pub mod models;
pub mod storage;

pub use coordinator::{IdentityAndTrustStatus, RemoteTrustCoordinator, VerifiedLocalIdentity};
pub use error::{CoordinatorError, TrustStoreError};
pub use journal::{DenyJournal, DenyMarker, JournalValidationError, DENY_JOURNAL_SCHEMA_VERSION};
pub use models::{
    GrantRevision, PairedPeerRecord, PendingPairingRecord, TrustState, TrustValidationError,
    MAX_PEER_ADDRS, TRUST_SCHEMA_VERSION,
};
pub use storage::{LocalTrustStorage, StagedTempFile, TrustStorageBackend};

use std::net::SocketAddr;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};

use tokio::sync::watch;

use crate::action::{ActionCategory, SupportedActions};
use crate::grant::GrantLevel;
use crate::ids::{PeerId, ServerId};
use crate::policy::{authorize, AuthorizationRequest, Decision, TrustPolicy};

/// Default subdirectory name under application `data_dir` for remote trust files.
pub const REMOTE_DIR_NAME: &str = "remote";

/// Default filename for persisted remote peer/grant trust metadata.
pub const TRUST_FILE_NAME: &str = "trust.json";

/// Default filename for the write-ahead revocation/downgrade deny journal.
pub const DENY_JOURNAL_FILE_NAME: &str = "revocation-markers.json";

/// File paths owned by [`TrustStore`].
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct RemoteTrustPaths {
    pub trust_file: PathBuf,
    pub deny_journal_file: PathBuf,
}

impl RemoteTrustPaths {
    pub fn new(trust_file: PathBuf, deny_journal_file: PathBuf) -> Self {
        Self {
            trust_file,
            deny_journal_file,
        }
    }

    pub fn from_remote_dir(remote_dir: &Path) -> Self {
        Self {
            trust_file: remote_dir.join(TRUST_FILE_NAME),
            deny_journal_file: remote_dir.join(DENY_JOURNAL_FILE_NAME),
        }
    }

    pub fn from_data_dir(data_dir: &Path) -> Self {
        Self::from_remote_dir(&data_dir.join(REMOTE_DIR_NAME))
    }
}

/// Outcome of loading and recovering persisted trust state.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct TrustLoadOutcome {
    pub is_first_use: bool,
    pub recovered_pending_markers: usize,
    pub state: TrustState,
}

/// Synchronized, versioned trust store enforcing write-ahead revocation markers and atomic replacement.
///
/// All read-modify-write operations execute synchronously under `lock` with no `.await`
/// and no OS vault/network calls inside the lock.
pub struct TrustStore<B = LocalTrustStorage> {
    paths: RemoteTrustPaths,
    backend: B,
    lock: Mutex<()>,
    inbound_halted: AtomicBool,
    policy_notify: Arc<watch::Sender<u64>>,
}

impl TrustStore<LocalTrustStorage> {
    pub fn new(paths: RemoteTrustPaths) -> Self {
        Self::with_backend(paths, LocalTrustStorage)
    }
}

impl<B: TrustStorageBackend> TrustStore<B> {
    pub fn with_backend(paths: RemoteTrustPaths, backend: B) -> Self {
        let (policy_notify, _) = watch::channel(0u64);
        Self {
            paths,
            backend,
            lock: Mutex::new(()),
            inbound_halted: AtomicBool::new(false),
            policy_notify: Arc::new(policy_notify),
        }
    }

    pub fn subscribe_policy_changes(&self) -> watch::Receiver<u64> {
        self.policy_notify.subscribe()
    }

    pub fn paths(&self) -> &RemoteTrustPaths {
        &self.paths
    }

    /// Returns `true` if a previous revocation/downgrade failed to persist its deny marker,
    /// requiring immediate stop of inbound remote access and explicit local re-enablement after restart.
    pub fn is_inbound_halted(&self) -> bool {
        self.inbound_halted.load(Ordering::SeqCst)
    }

    /// Loads persisted trust state, recovering any unresolved deny markers first.
    pub fn load(&self) -> Result<TrustLoadOutcome, TrustStoreError> {
        let _guard = self.lock_store()?;
        self.ensure_inbound_not_halted()?;
        self.load_and_recover_unlocked()
    }

    /// Loads the recovered [`TrustPolicy`] for authorization, failing closed if inbound access is halted.
    pub fn load_policy(&self) -> Result<TrustPolicy, TrustStoreError> {
        let outcome = self.load()?;
        Ok(outcome.state.to_trust_policy())
    }

    /// Evaluates an inbound authorization decision using recovered trust state.
    ///
    /// Returns [`TrustStoreError::InboundAccessHalted`] if a prior unpersisted revocation halted
    /// inbound hosting in this process.
    pub fn authorize_request(
        &self,
        host_enabled: bool,
        peer_id: &PeerId,
        server_id: &ServerId,
        action: ActionCategory,
        supported: &SupportedActions,
    ) -> Result<Decision, TrustStoreError> {
        let policy = self.load_policy()?;
        Ok(authorize(AuthorizationRequest {
            host_enabled,
            peer_id,
            server_id,
            action,
            policy: &policy,
            supported,
        }))
    }

    /// Binds `expected_local_peer_id` on first enrollment or verifies it matches if already bound.
    pub fn bind_local_peer_id(&self, local_peer_id: PeerId) -> Result<TrustState, TrustStoreError> {
        let _guard = self.lock_store()?;
        self.ensure_inbound_not_halted()?;
        let outcome = self.load_and_recover_unlocked()?;
        let mut state = outcome.state;

        if let Some(existing) = &state.expected_local_peer_id {
            if existing != &local_peer_id {
                return Err(TrustStoreError::LocalPeerIdMismatch {
                    expected: existing.clone(),
                    actual: local_peer_id,
                });
            }
            return Ok(state);
        }

        state.expected_local_peer_id = Some(local_peer_id);
        self.commit_trust_unlocked(&mut state)?;
        Ok(state)
    }

    /// Registers or updates a confirmed paired peer without granting any server access.
    pub fn register_peer(
        &self,
        peer_id: PeerId,
        display_name: Option<String>,
        paired_at_unix_ms: Option<u64>,
    ) -> Result<TrustState, TrustStoreError> {
        let _guard = self.lock_store()?;
        self.ensure_inbound_not_halted()?;
        let outcome = self.load_and_recover_unlocked()?;
        let mut state = outcome.state;

        let local_peer_id = state
            .expected_local_peer_id
            .as_ref()
            .ok_or(TrustStoreError::LocalIdentityNotBound)?;
        if local_peer_id == &peer_id {
            return Err(TrustStoreError::SelfPeerNotAllowed);
        }

        match state.peers.get_mut(&peer_id) {
            Some(existing) => {
                existing.display_name = display_name;
                if existing.paired_at_unix_ms.is_none() {
                    existing.paired_at_unix_ms = paired_at_unix_ms;
                }
            }
            None => {
                state.peers.insert(
                    peer_id.clone(),
                    PairedPeerRecord::new(display_name, paired_at_unix_ms),
                );
            }
        }

        if state
            .pending_pairing
            .as_ref()
            .is_some_and(|pending| pending.peer_id == peer_id)
        {
            state.pending_pairing = None;
        }

        self.commit_trust_unlocked(&mut state)?;
        Ok(state)
    }

    /// Updates a paired peer's non-secret display metadata without altering grants.
    pub fn update_peer_metadata(
        &self,
        peer_id: &PeerId,
        display_name: Option<String>,
        last_contact_unix_ms: Option<u64>,
    ) -> Result<TrustState, TrustStoreError> {
        let _guard = self.lock_store()?;
        self.ensure_inbound_not_halted()?;
        let outcome = self.load_and_recover_unlocked()?;
        let mut state = outcome.state;

        let record = state
            .peers
            .get_mut(peer_id)
            .ok_or_else(|| TrustStoreError::PeerNotFound(peer_id.clone()))?;
        record.display_name = display_name;
        record.last_contact_unix_ms = last_contact_unix_ms;

        self.commit_trust_unlocked(&mut state)?;
        Ok(state)
    }

    /// Updates observed direct reachability addresses and last-contact timestamp for a confirmed
    /// paired peer. No-op when `peer_id` is not paired.
    pub fn update_peer_reachability(
        &self,
        peer_id: &PeerId,
        addrs: Vec<SocketAddr>,
        last_contact_unix_ms: u64,
    ) -> Result<(), TrustStoreError> {
        let normalized = models::normalize_peer_addrs(addrs, true)?;
        let _guard = self.lock_store()?;
        self.ensure_inbound_not_halted()?;
        let outcome = self.load_and_recover_unlocked()?;
        let mut state = outcome.state;

        let Some(record) = state.peers.get_mut(peer_id) else {
            return Ok(());
        };
        record.last_contact_unix_ms = Some(last_contact_unix_ms);
        if !normalized.is_empty() {
            record.last_known_addrs = normalized;
        }

        self.commit_trust_unlocked(&mut state)?;
        Ok(())
    }

    /// Replaces the persisted user-configured recovery addresses for a confirmed paired peer.
    pub fn set_peer_manual_addrs(
        &self,
        peer_id: &PeerId,
        addrs: Vec<SocketAddr>,
    ) -> Result<PairedPeerRecord, TrustStoreError> {
        let normalized = models::normalize_peer_addrs(addrs, false)?;
        let _guard = self.lock_store()?;
        self.ensure_inbound_not_halted()?;
        let outcome = self.load_and_recover_unlocked()?;
        let mut state = outcome.state;

        let record = state
            .peers
            .get_mut(peer_id)
            .ok_or_else(|| TrustStoreError::PeerNotFound(peer_id.clone()))?;
        record.manual_addrs = normalized;
        let updated = record.clone();

        self.commit_trust_unlocked(&mut state)?;
        Ok(updated)
    }

    /// Updates a confirmed paired peer's user-facing display name without altering grants or timestamps.
    pub fn set_peer_display_name(
        &self,
        peer_id: &PeerId,
        display_name: Option<String>,
    ) -> Result<PairedPeerRecord, TrustStoreError> {
        let normalized = display_name
            .map(|value| value.trim().to_owned())
            .filter(|value| !value.is_empty());
        let _guard = self.lock_store()?;
        self.ensure_inbound_not_halted()?;
        let outcome = self.load_and_recover_unlocked()?;
        let mut state = outcome.state;

        let record = state
            .peers
            .get_mut(peer_id)
            .ok_or_else(|| TrustStoreError::PeerNotFound(peer_id.clone()))?;
        record.display_name = normalized;
        let updated = record.clone();

        self.commit_trust_unlocked(&mut state)?;
        Ok(updated)
    }

    /// Sets a paired peer's grant for `server_id`, writing a durable deny marker before any downgrade.
    pub fn set_grant(
        &self,
        peer_id: &PeerId,
        server_id: ServerId,
        level: GrantLevel,
    ) -> Result<TrustState, TrustStoreError> {
        self.set_grant_checked(peer_id, server_id, level)
            .map(|(state, _)| state)
    }

    /// Sets a paired peer's grant for `server_id`, writing a durable deny marker before any downgrade,
    /// and returns `(updated_state, was_downgrade)`.
    pub fn set_grant_checked(
        &self,
        peer_id: &PeerId,
        server_id: ServerId,
        level: GrantLevel,
    ) -> Result<(TrustState, bool), TrustStoreError> {
        let _guard = self.lock_store()?;
        self.ensure_inbound_not_halted()?;
        let outcome = self.load_and_recover_unlocked()?;
        let mut state = outcome.state;

        let current = state
            .peers
            .get(peer_id)
            .ok_or_else(|| TrustStoreError::PeerNotFound(peer_id.clone()))?
            .grants
            .get(&server_id)
            .copied()
            .unwrap_or(GrantLevel::None);

        if level == current {
            if level == GrantLevel::None
                && state
                    .peers
                    .get(peer_id)
                    .is_some_and(|peer| peer.grants.contains_key(&server_id))
            {
                // Normalize redundant explicit `None` entry via downgrade marker protection.
            } else {
                return Ok((state, false));
            }
        }

        let is_downgrade = level < current;
        if is_downgrade {
            let marker = DenyMarker::DowngradeGrant {
                peer_id: peer_id.clone(),
                server_id: server_id.clone(),
                max_level: level,
            };
            self.persist_deny_journal_unlocked(&DenyJournal::single(marker))?;
        }

        if let Some(record) = state.peers.get_mut(peer_id) {
            if level == GrantLevel::None {
                record.grants.remove(&server_id);
            } else {
                record.grants.insert(server_id, level);
            }
        }

        self.commit_trust_unlocked(&mut state)?;
        if is_downgrade {
            self.clear_deny_journal_unlocked()?;
        }
        Ok((state, is_downgrade))
    }

    /// Revokes a paired or pending peer durably using a write-ahead deny marker.
    pub fn revoke_peer(&self, peer_id: &PeerId) -> Result<TrustState, TrustStoreError> {
        let _guard = self.lock_store()?;
        self.ensure_inbound_not_halted()?;
        let outcome = self.load_and_recover_unlocked()?;
        let mut state = outcome.state;

        let has_peer = state.peers.contains_key(peer_id);
        let has_pending = state
            .pending_pairing
            .as_ref()
            .is_some_and(|pending| &pending.peer_id == peer_id);

        if !has_peer && !has_pending {
            return Ok(state);
        }

        let journal = DenyJournal::single(DenyMarker::RevokePeer {
            peer_id: peer_id.clone(),
        });
        self.persist_deny_journal_unlocked(&journal)?;

        state.peers.remove(peer_id);
        if has_pending {
            state.pending_pairing = None;
        }

        self.commit_trust_unlocked(&mut state)?;
        self.clear_deny_journal_unlocked()?;
        Ok(state)
    }

    /// Durably removes all peer grants for a deleted local `server_id` so ID reuse cannot inherit rights.
    pub fn remove_server_grants(
        &self,
        server_id: &ServerId,
    ) -> Result<TrustState, TrustStoreError> {
        let _guard = self.lock_store()?;
        self.ensure_inbound_not_halted()?;
        let outcome = self.load_and_recover_unlocked()?;
        let mut state = outcome.state;

        let any_grants = state
            .peers
            .values()
            .any(|peer| peer.grants.contains_key(server_id));
        if !any_grants {
            return Ok(state);
        }

        let journal = DenyJournal::single(DenyMarker::RemoveServerGrants {
            server_id: server_id.clone(),
        });
        self.persist_deny_journal_unlocked(&journal)?;

        for peer in state.peers.values_mut() {
            peer.grants.remove(server_id);
        }

        self.commit_trust_unlocked(&mut state)?;
        self.clear_deny_journal_unlocked()?;
        Ok(state)
    }

    /// Stores a pending pairing state slot (confers zero authorization rights).
    pub fn set_pending_pairing(
        &self,
        pending: PendingPairingRecord,
    ) -> Result<TrustState, TrustStoreError> {
        let _guard = self.lock_store()?;
        self.ensure_inbound_not_halted()?;
        let outcome = self.load_and_recover_unlocked()?;
        let mut state = outcome.state;

        let local_peer_id = state
            .expected_local_peer_id
            .as_ref()
            .ok_or(TrustStoreError::LocalIdentityNotBound)?;
        if local_peer_id == &pending.peer_id {
            return Err(TrustStoreError::SelfPeerNotAllowed);
        }

        state.pending_pairing = Some(pending);
        self.commit_trust_unlocked(&mut state)?;
        Ok(state)
    }

    /// Clears the pending pairing slot if present.
    pub fn clear_pending_pairing(&self) -> Result<TrustState, TrustStoreError> {
        let _guard = self.lock_store()?;
        self.ensure_inbound_not_halted()?;
        let outcome = self.load_and_recover_unlocked()?;
        let mut state = outcome.state;

        if state.pending_pairing.is_none() {
            return Ok(state);
        }

        state.pending_pairing = None;
        self.commit_trust_unlocked(&mut state)?;
        Ok(state)
    }

    /// Explicitly clears all persisted trust bindings, peers, and pending pairing state.
    pub fn reset_trust(&self) -> Result<TrustState, TrustStoreError> {
        let _guard = self.lock_store()?;
        self.ensure_inbound_not_halted()?;
        let outcome = self.load_and_recover_unlocked()?;
        let mut state = outcome.state;

        if !state.has_existing_trust() && outcome.is_first_use {
            return Ok(state);
        }

        self.persist_deny_journal_unlocked(&DenyJournal::single(DenyMarker::ResetTrust))?;
        state.expected_local_peer_id = None;
        state.peers.clear();
        state.pending_pairing = None;

        self.commit_trust_unlocked(&mut state)?;
        self.clear_deny_journal_unlocked()?;
        Ok(state)
    }

    fn lock_store(&self) -> Result<std::sync::MutexGuard<'_, ()>, TrustStoreError> {
        self.lock.lock().map_err(|_| TrustStoreError::LockPoisoned)
    }

    fn ensure_inbound_not_halted(&self) -> Result<(), TrustStoreError> {
        if self.inbound_halted.load(Ordering::SeqCst) {
            return Err(TrustStoreError::InboundAccessHalted);
        }
        Ok(())
    }

    fn load_and_recover_unlocked(&self) -> Result<TrustLoadOutcome, TrustStoreError> {
        let pending_journal = self.read_deny_journal_unlocked()?;
        let trust_on_disk = self.read_trust_file_unlocked()?;

        match (trust_on_disk, pending_journal) {
            (None, None) => Ok(TrustLoadOutcome {
                is_first_use: true,
                recovered_pending_markers: 0,
                state: TrustState::empty(),
            }),
            (Some(state), None) => Ok(TrustLoadOutcome {
                is_first_use: false,
                recovered_pending_markers: 0,
                state,
            }),
            (None, Some(journal)) => {
                if journal.is_pure_reset() {
                    let count = journal.markers.len();
                    let state = TrustState::empty();
                    self.write_trust_file_atomic_unlocked(&state)?;
                    self.clear_deny_journal_unlocked()?;
                    return Ok(TrustLoadOutcome {
                        is_first_use: false,
                        recovered_pending_markers: count,
                        state,
                    });
                }
                Err(TrustStoreError::MissingTrustWithPendingJournal {
                    trust_path: self.paths.trust_file.clone(),
                    journal_path: self.paths.deny_journal_file.clone(),
                })
            }
            (Some(mut state), Some(journal)) => {
                let count = journal.markers.len();
                let changed = journal.apply_to(&mut state);
                if changed {
                    self.commit_trust_unlocked(&mut state)?;
                }
                self.clear_deny_journal_unlocked()?;
                Ok(TrustLoadOutcome {
                    is_first_use: false,
                    recovered_pending_markers: count,
                    state,
                })
            }
        }
    }

    fn read_trust_file_unlocked(&self) -> Result<Option<TrustState>, TrustStoreError> {
        let Some(bytes) = self
            .backend
            .read_file(&self.paths.trust_file)
            .map_err(|source| TrustStoreError::Io {
                operation: "read",
                path: self.paths.trust_file.clone(),
                source,
            })?
        else {
            return Ok(None);
        };

        let state: TrustState =
            serde_json::from_slice(&bytes).map_err(|source| TrustStoreError::CorruptTrustFile {
                path: self.paths.trust_file.clone(),
                source,
            })?;

        if let Err(err) = state.validate() {
            return Err(match err {
                TrustValidationError::UnsupportedSchemaVersion { found, supported } => {
                    TrustStoreError::UnsupportedTrustSchemaVersion {
                        path: self.paths.trust_file.clone(),
                        found,
                        supported,
                    }
                }
                other => TrustStoreError::InvalidTrustState {
                    path: self.paths.trust_file.clone(),
                    source: other,
                },
            });
        }

        Ok(Some(state))
    }

    fn read_deny_journal_unlocked(&self) -> Result<Option<DenyJournal>, TrustStoreError> {
        let Some(bytes) = self
            .backend
            .read_file(&self.paths.deny_journal_file)
            .map_err(|source| TrustStoreError::Io {
                operation: "read",
                path: self.paths.deny_journal_file.clone(),
                source,
            })?
        else {
            return Ok(None);
        };

        let journal: DenyJournal = serde_json::from_slice(&bytes).map_err(|source| {
            TrustStoreError::CorruptDenyJournal {
                path: self.paths.deny_journal_file.clone(),
                source,
            }
        })?;

        if let Err(err) = journal.validate() {
            return Err(match err {
                JournalValidationError::UnsupportedSchemaVersion { found, supported } => {
                    TrustStoreError::UnsupportedJournalSchemaVersion {
                        path: self.paths.deny_journal_file.clone(),
                        found,
                        supported,
                    }
                }
                other => TrustStoreError::InvalidDenyJournal {
                    path: self.paths.deny_journal_file.clone(),
                    source: other,
                },
            });
        }

        Ok(Some(journal))
    }

    fn commit_trust_unlocked(&self, state: &mut TrustState) -> Result<(), TrustStoreError> {
        state.grant_revision = state.grant_revision.next()?;
        state.validate()?;
        self.write_trust_file_atomic_unlocked(state)?;
        let _ = self.policy_notify.send(state.grant_revision.as_u64());
        Ok(())
    }

    fn write_trust_file_atomic_unlocked(&self, state: &TrustState) -> Result<(), TrustStoreError> {
        let bytes = serde_json::to_vec_pretty(state)?;
        self.write_atomic_bytes(&self.paths.trust_file, &bytes)
            .map_err(|(operation, source)| TrustStoreError::Io {
                operation,
                path: self.paths.trust_file.clone(),
                source,
            })
    }

    fn persist_deny_journal_unlocked(&self, journal: &DenyJournal) -> Result<(), TrustStoreError> {
        journal
            .validate()
            .map_err(|source| TrustStoreError::InvalidDenyJournal {
                path: self.paths.deny_journal_file.clone(),
                source,
            })?;
        let bytes = serde_json::to_vec_pretty(journal)?;
        if let Err((operation, source)) =
            self.write_atomic_bytes(&self.paths.deny_journal_file, &bytes)
        {
            self.inbound_halted.store(true, Ordering::SeqCst);
            self.policy_notify
                .send_modify(|rev| *rev = rev.wrapping_add(1));
            return Err(TrustStoreError::RevocationUnpersisted {
                operation,
                path: self.paths.deny_journal_file.clone(),
                source,
            });
        }
        Ok(())
    }

    fn clear_deny_journal_unlocked(&self) -> Result<(), TrustStoreError> {
        self.backend
            .remove_file(&self.paths.deny_journal_file)
            .map_err(|source| TrustStoreError::Io {
                operation: "remove",
                path: self.paths.deny_journal_file.clone(),
                source,
            })
    }

    fn write_atomic_bytes(
        &self,
        destination: &Path,
        bytes: &[u8],
    ) -> Result<(), (&'static str, std::io::Error)> {
        let parent = destination
            .parent()
            .filter(|path| !path.as_os_str().is_empty())
            .unwrap_or_else(|| Path::new("."));
        let file_name = destination
            .file_name()
            .and_then(|name| name.to_str())
            .unwrap_or("remote-state");

        self.backend
            .ensure_dir(parent)
            .map_err(|source| ("create directory for", source))?;
        let mut staged = self
            .backend
            .stage_temp(parent, file_name)
            .map_err(|source| ("stage", source))?;
        self.backend
            .write_staged(&mut staged, bytes)
            .map_err(|source| ("write", source))?;
        self.backend
            .flush_staged(&mut staged)
            .map_err(|source| ("flush", source))?;
        self.backend
            .replace_staged(staged, destination)
            .map_err(|source| ("replace", source))?;
        Ok(())
    }
}
