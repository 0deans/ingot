use std::collections::{HashMap, VecDeque};
use std::net::SocketAddr;
use std::sync::{Arc, Mutex};

use tokio::sync::{mpsc, watch};

use super::crypto::{
    compute_hello_transcript, compute_session_transcript, derive_session_keys,
    verify_joiner_hello_mac, DerivedPairingKeys, HelloTranscriptInputs, PairingRole,
};
use super::invitation::{
    encode_lower_hex, InvitationSecret, PairingInvitation, INVITATION_ID_BYTES,
    INVITATION_SECRET_GENERATED_BYTES, MAX_INVITATION_ADDRS,
};
use super::wire::{HexBytes32, PairingWireMessage, WirePairingErrorCode};
use super::{
    PairingClock, PairingError, PairingRng, SystemPairingClock, SystemRandomRng,
    PAIRING_PROTOCOL_VERSION, PAIRING_TTL_MS,
};
use crate::identity::{IdentityKeyProvider, IdentitySecretStore};
use crate::ids::PeerId;
use crate::trust_store::{PendingPairingRecord, RemoteTrustCoordinator, TrustStorageBackend};

/// Rate-limiting policy evaluated before expensive cryptographic verification.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct PairingRateLimitConfig {
    pub window_ms: u64,
    pub max_attempts_per_window: usize,
    pub cooldown_after_failures: usize,
    pub cooldown_ms: u64,
}

impl Default for PairingRateLimitConfig {
    fn default() -> Self {
        Self {
            window_ms: 10_000,
            max_attempts_per_window: 8,
            cooldown_after_failures: 3,
            cooldown_ms: 5_000,
        }
    }
}

/// Configuration for pairing timeouts and rate limiting.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct PairingConfig {
    pub ttl_ms: u64,
    pub rate_limit: PairingRateLimitConfig,
}

impl Default for PairingConfig {
    fn default() -> Self {
        Self {
            ttl_ms: PAIRING_TTL_MS,
            rate_limit: PairingRateLimitConfig::default(),
        }
    }
}

/// Observable state of a local pairing attempt.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum PairingAttemptState {
    AwaitingJoiner,
    Comparing {
        peer_id: PeerId,
        sas_code: String,
        local_confirmed: bool,
        peer_confirmed: bool,
    },
    PendingAck {
        peer_id: PeerId,
        sas_code: String,
    },
    Paired {
        peer_id: PeerId,
    },
    Expired,
    Cancelled,
    Failed {
        reason: String,
    },
}

/// Public snapshot of one pairing attempt safe for UI/logging (never contains secrets).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct PairingAttemptSnapshot {
    pub attempt_id: String,
    pub role: PairingRole,
    pub state: PairingAttemptState,
    pub expires_at_unix_ms: u64,
}

impl PairingAttemptSnapshot {
    pub fn peer_id(&self) -> Option<&PeerId> {
        match &self.state {
            PairingAttemptState::Comparing { peer_id, .. }
            | PairingAttemptState::PendingAck { peer_id, .. }
            | PairingAttemptState::Paired { peer_id } => Some(peer_id),
            _ => None,
        }
    }

    pub fn sas_code(&self) -> Option<&str> {
        match &self.state {
            PairingAttemptState::Comparing { sas_code, .. }
            | PairingAttemptState::PendingAck { sas_code, .. } => Some(sas_code),
            _ => None,
        }
    }

    pub fn is_terminal(&self) -> bool {
        matches!(
            self.state,
            PairingAttemptState::Paired { .. }
                | PairingAttemptState::Expired
                | PairingAttemptState::Cancelled
                | PairingAttemptState::Failed { .. }
        )
    }
}

/// Result returned when opening a new pairing invitation as inviter.
#[derive(Debug)]
pub struct PairingStartResult {
    pub snapshot: PairingAttemptSnapshot,
    pub invitation: PairingInvitation,
    pub qr_payload: zeroize::Zeroizing<String>,
}

struct PairingRateLimiter {
    config: PairingRateLimitConfig,
    attempt_timestamps: VecDeque<u64>,
    consecutive_failures: usize,
    cooldown_until_monotonic_ms: u64,
}

impl PairingRateLimiter {
    fn new(config: PairingRateLimitConfig) -> Self {
        Self {
            config,
            attempt_timestamps: VecDeque::new(),
            consecutive_failures: 0,
            cooldown_until_monotonic_ms: 0,
        }
    }

    fn check_and_record(&mut self, now_monotonic_ms: u64) -> Result<(), u64> {
        if now_monotonic_ms < self.cooldown_until_monotonic_ms {
            return Err(self.cooldown_until_monotonic_ms - now_monotonic_ms);
        }

        let cutoff = now_monotonic_ms.saturating_sub(self.config.window_ms);
        while let Some(&front) = self.attempt_timestamps.front() {
            if front <= cutoff {
                self.attempt_timestamps.pop_front();
            } else {
                break;
            }
        }

        if self.attempt_timestamps.len() >= self.config.max_attempts_per_window {
            let oldest = self
                .attempt_timestamps
                .front()
                .copied()
                .unwrap_or(now_monotonic_ms);
            let retry_after = oldest
                .saturating_add(self.config.window_ms)
                .saturating_sub(now_monotonic_ms)
                .max(1);
            return Err(retry_after);
        }

        self.attempt_timestamps.push_back(now_monotonic_ms);
        Ok(())
    }

    fn record_auth_failure(&mut self, now_monotonic_ms: u64) {
        self.consecutive_failures = self.consecutive_failures.saturating_add(1);
        if self.consecutive_failures >= self.config.cooldown_after_failures {
            self.cooldown_until_monotonic_ms =
                now_monotonic_ms.saturating_add(self.config.cooldown_ms);
        }
    }

    fn reset_failures(&mut self) {
        self.consecutive_failures = 0;
        self.cooldown_until_monotonic_ms = 0;
    }
}

pub(crate) struct NegotiatedSession {
    pub(crate) peer_id: PeerId,
    pub(crate) session_transcript: [u8; 32],
    pub(crate) keys: DerivedPairingKeys,
    pub(crate) local_confirmed: bool,
    pub(crate) peer_confirmed: bool,
    pub(crate) confirm_in_flight: bool,
    pub(crate) local_ack_sent: bool,
    pub(crate) peer_ack_verified: bool,
}

enum InviterPhase {
    AwaitingJoiner,
    Comparing(NegotiatedSession),
    PendingAck(NegotiatedSession),
    Paired { peer_id: PeerId },
    Expired,
    Cancelled,
    Failed { reason: String },
}

pub(crate) struct InviterAttempt {
    attempt_id: String,
    invitation_id: [u8; INVITATION_ID_BYTES],
    secret: InvitationSecret,
    local_peer_id: PeerId,
    expires_monotonic_ms: u64,
    expires_at_unix_ms: u64,
    phase: InviterPhase,
    outgoing_tx: Option<mpsc::UnboundedSender<PairingWireMessage>>,
}

enum JoinerPhase {
    Comparing(NegotiatedSession),
    PendingAck(NegotiatedSession),
    Paired { peer_id: PeerId },
    Expired,
    Cancelled,
    Failed { reason: String },
}

pub(crate) struct JoinerAttempt {
    attempt_id: String,
    inviter_peer_id: PeerId,
    inviter_addrs: Vec<SocketAddr>,
    expires_monotonic_ms: u64,
    expires_at_unix_ms: u64,
    phase: JoinerPhase,
    outgoing_tx: Option<mpsc::UnboundedSender<PairingWireMessage>>,
}

enum AttemptEntry {
    Inviter(InviterAttempt),
    Joiner(JoinerAttempt),
}

struct CompletedResumeEntry {
    role: PairingRole,
    peer_id: PeerId,
    session_transcript: [u8; 32],
    keys: DerivedPairingKeys,
    expires_monotonic_ms: u64,
}

struct CoordinatorState {
    attempts: HashMap<String, AttemptEntry>,
    completed_resume: HashMap<String, CompletedResumeEntry>,
    rate_limiter: PairingRateLimiter,
}

impl CoordinatorState {
    fn new(rate_limit: PairingRateLimitConfig) -> Self {
        Self {
            attempts: HashMap::new(),
            completed_resume: HashMap::new(),
            rate_limiter: PairingRateLimiter::new(rate_limit),
        }
    }

    fn gc_expired(&mut self, now_monotonic_ms: u64) {
        self.completed_resume
            .retain(|_, entry| now_monotonic_ms < entry.expires_monotonic_ms);
    }
}

pub(crate) struct PairHelloInput<'a> {
    pub(crate) joiner_peer_id: &'a PeerId,
    pub(crate) tls_binding: &'a [u8; 32],
    pub(crate) version: u8,
    pub(crate) invitation_id: [u8; 16],
    pub(crate) joiner_nonce: [u8; 32],
    pub(crate) joiner_mac: [u8; 32],
    pub(crate) outgoing_tx: mpsc::UnboundedSender<PairingWireMessage>,
}

pub(crate) enum HelloCheckOutcome {
    Challenge {
        attempt_id: String,
        message: PairingWireMessage,
    },
    Reject(WirePairingErrorCode),
}

pub(crate) enum DeferredTerminalOutcome {
    Expired,
    Cancelled,
    Failed(String),
}

pub(crate) enum IncomingFrameReaction {
    SendAndComplete {
        messages: Vec<PairingWireMessage>,
        complete_peer: Option<(PeerId, u64)>,
        clear_pending: bool,
        defer_terminal: Option<DeferredTerminalOutcome>,
    },
    Reject {
        code: WirePairingErrorCode,
        clear_pending: bool,
        defer_terminal: Option<DeferredTerminalOutcome>,
    },
}

/// Stateful B4 pairing coordinator managing invitations, transcripts, rate limits,
/// atomic candidate reservation, two-phase confirmation, and durable `TrustStore` activation.
pub struct PairingCoordinator<S, K, B> {
    trust_coordinator: Arc<RemoteTrustCoordinator<S, K, B>>,
    clock: Arc<dyn PairingClock>,
    rng: Arc<dyn PairingRng>,
    config: PairingConfig,
    state: Mutex<CoordinatorState>,
    updates_tx: watch::Sender<Option<PairingAttemptSnapshot>>,
}

impl<S, K, B> PairingCoordinator<S, K, B>
where
    S: IdentitySecretStore + 'static,
    K: IdentityKeyProvider + 'static,
    B: TrustStorageBackend + 'static,
{
    pub fn new(trust_coordinator: Arc<RemoteTrustCoordinator<S, K, B>>) -> Self {
        Self::with_dependencies(
            trust_coordinator,
            Arc::new(SystemPairingClock),
            Arc::new(SystemRandomRng::new()),
            PairingConfig::default(),
        )
    }

    pub fn with_dependencies(
        trust_coordinator: Arc<RemoteTrustCoordinator<S, K, B>>,
        clock: Arc<dyn PairingClock>,
        rng: Arc<dyn PairingRng>,
        config: PairingConfig,
    ) -> Self {
        let (updates_tx, _) = watch::channel(None);
        Self {
            trust_coordinator,
            clock,
            rng,
            state: Mutex::new(CoordinatorState::new(config.rate_limit.clone())),
            config,
            updates_tx,
        }
    }

    pub fn clock(&self) -> &Arc<dyn PairingClock> {
        &self.clock
    }

    pub fn rng(&self) -> &Arc<dyn PairingRng> {
        &self.rng
    }

    pub fn subscribe(&self) -> watch::Receiver<Option<PairingAttemptSnapshot>> {
        self.updates_tx.subscribe()
    }

    /// Creates a new two-minute single-use pairing invitation for `local_peer_id`.
    pub fn open_invitation(
        &self,
        local_peer_id: PeerId,
        direct_addrs: Vec<SocketAddr>,
    ) -> Result<PairingStartResult, PairingError> {
        let mut invitation_id = [0u8; INVITATION_ID_BYTES];
        self.rng.fill_bytes(&mut invitation_id)?;
        let mut secret_bytes = vec![0u8; INVITATION_SECRET_GENERATED_BYTES];
        self.rng.fill_bytes(&mut secret_bytes)?;
        let secret = InvitationSecret::new(secret_bytes)?;

        let mut bounded_addrs = direct_addrs;
        bounded_addrs.retain(|addr| {
            addr.port() != 0 && !addr.ip().is_unspecified() && !addr.ip().is_multicast()
        });
        bounded_addrs.truncate(MAX_INVITATION_ADDRS);

        let invitation = PairingInvitation {
            invitation_id,
            secret: secret.clone(),
            inviter_peer_id: local_peer_id.clone(),
            direct_addrs: bounded_addrs,
        };
        let qr_payload = invitation.to_qr_string();
        let attempt_id = encode_lower_hex(&invitation_id);

        let now_mono = self.clock.now_monotonic_ms();
        let now_unix = self.clock.now_unix_ms();
        let expires_monotonic_ms = now_mono.saturating_add(self.config.ttl_ms);
        let expires_at_unix_ms = now_unix.saturating_add(self.config.ttl_ms);

        let snapshot = PairingAttemptSnapshot {
            attempt_id: attempt_id.clone(),
            role: PairingRole::Inviter,
            state: PairingAttemptState::AwaitingJoiner,
            expires_at_unix_ms,
        };

        let mut guard = self.state.lock().map_err(|_| PairingError::LockPoisoned)?;
        guard.gc_expired(now_mono);

        // Supersede any older inviter attempt cleanly without disturbing active joiner sessions.
        let old_inviter_ids: Vec<String> = guard
            .attempts
            .iter()
            .filter_map(|(id, entry)| match entry {
                AttemptEntry::Inviter(_) => Some(id.clone()),
                AttemptEntry::Joiner(_) => None,
            })
            .collect();
        for old_id in old_inviter_ids {
            if let Some(AttemptEntry::Inviter(mut old)) = guard.attempts.remove(&old_id) {
                if let Some(tx) = old.outgoing_tx.take() {
                    let _ = tx.send(PairingWireMessage::Error {
                        version: PAIRING_PROTOCOL_VERSION,
                        code: WirePairingErrorCode::Cancelled,
                    });
                }
            }
        }

        guard.attempts.insert(
            attempt_id.clone(),
            AttemptEntry::Inviter(InviterAttempt {
                attempt_id,
                invitation_id,
                secret,
                local_peer_id,
                expires_monotonic_ms,
                expires_at_unix_ms,
                phase: InviterPhase::AwaitingJoiner,
                outgoing_tx: None,
            }),
        );
        drop(guard);

        let _ = self.updates_tx.send(Some(snapshot.clone()));
        Ok(PairingStartResult {
            snapshot,
            invitation,
            qr_payload,
        })
    }

    /// Reads the current snapshot for `attempt_id`, transitioning to `Expired` if past deadline.
    pub fn attempt_snapshot(
        &self,
        attempt_id: &str,
    ) -> Result<PairingAttemptSnapshot, PairingError> {
        let now_mono = self.clock.now_monotonic_ms();
        let mut guard = self.state.lock().map_err(|_| PairingError::LockPoisoned)?;
        let entry = guard
            .attempts
            .get_mut(attempt_id)
            .ok_or(PairingError::AttemptNotFound)?;
        refresh_expiry(entry, now_mono);
        Ok(snapshot_from_entry(entry))
    }

    /// Returns whether any active non-terminal inviter or joiner attempt is currently live,
    /// or whether an inviter holds a non-expired `completed_resume` window for dropped `PairAck`
    /// recovery.
    pub fn has_active_attempts(&self) -> Result<bool, PairingError> {
        let now_mono = self.clock.now_monotonic_ms();
        let mut guard = self.state.lock().map_err(|_| PairingError::LockPoisoned)?;
        guard.gc_expired(now_mono);
        let mut any_active = guard.completed_resume.values().any(|entry| {
            entry.role == PairingRole::Inviter && now_mono < entry.expires_monotonic_ms
        });
        for entry in guard.attempts.values_mut() {
            refresh_expiry(entry, now_mono);
            if !snapshot_from_entry(entry).is_terminal() {
                any_active = true;
            }
        }
        Ok(any_active)
    }

    /// Returns whether an inviter attempt is currently in `PendingAck` or has a non-expired
    /// `completed_resume` entry, requiring `ingot/pair/1` admission to remain open.
    pub(crate) fn has_inviter_pending_ack_or_resume(&self) -> Result<bool, PairingError> {
        let now_mono = self.clock.now_monotonic_ms();
        let mut guard = self.state.lock().map_err(|_| PairingError::LockPoisoned)?;
        guard.gc_expired(now_mono);
        if guard.completed_resume.values().any(|entry| {
            entry.role == PairingRole::Inviter && now_mono < entry.expires_monotonic_ms
        }) {
            return Ok(true);
        }
        for entry in guard.attempts.values_mut() {
            refresh_expiry(entry, now_mono);
            if let AttemptEntry::Inviter(inv) = entry {
                if matches!(inv.phase, InviterPhase::PendingAck(_)) {
                    return Ok(true);
                }
            }
        }
        Ok(false)
    }

    pub(crate) fn attempt_inviter_addrs(&self, attempt_id: &str) -> Vec<SocketAddr> {
        let Ok(guard) = self.state.lock() else {
            return Vec::new();
        };
        match guard.attempts.get(attempt_id) {
            Some(AttemptEntry::Joiner(joi)) => joi.inviter_addrs.clone(),
            _ => Vec::new(),
        }
    }

    /// Starts a joiner attempt locally after receiving and verifying `PairChallenge`.
    #[allow(clippy::too_many_arguments)]
    pub(crate) fn register_joiner_comparing(
        &self,
        invitation: &PairingInvitation,
        _joiner_nonce: [u8; 32],
        session_transcript: [u8; 32],
        keys: DerivedPairingKeys,
        outgoing_tx: mpsc::UnboundedSender<PairingWireMessage>,
    ) -> Result<PairingAttemptSnapshot, PairingError> {
        let now_mono = self.clock.now_monotonic_ms();
        let now_unix = self.clock.now_unix_ms();
        let expires_monotonic_ms = now_mono.saturating_add(self.config.ttl_ms);
        let expires_at_unix_ms = now_unix.saturating_add(self.config.ttl_ms);
        let attempt_id = invitation.attempt_id();

        let negotiated = NegotiatedSession {
            peer_id: invitation.inviter_peer_id.clone(),
            session_transcript,
            keys,
            local_confirmed: false,
            peer_confirmed: false,
            confirm_in_flight: false,
            local_ack_sent: false,
            peer_ack_verified: false,
        };

        let entry = JoinerAttempt {
            attempt_id: attempt_id.clone(),
            inviter_peer_id: invitation.inviter_peer_id.clone(),
            inviter_addrs: invitation.direct_addrs.clone(),
            expires_monotonic_ms,
            expires_at_unix_ms,
            phase: JoinerPhase::Comparing(negotiated),
            outgoing_tx: Some(outgoing_tx),
        };
        let snapshot = snapshot_from_joiner(&entry);

        let mut guard = self.state.lock().map_err(|_| PairingError::LockPoisoned)?;
        guard.gc_expired(now_mono);
        guard
            .attempts
            .insert(attempt_id, AttemptEntry::Joiner(entry));
        drop(guard);

        let _ = self.updates_tx.send(Some(snapshot.clone()));
        Ok(snapshot)
    }

    /// Processes an incoming `PairHello` on the inviter side.
    ///
    /// Rate-limits BEFORE MAC verification, checks expiry and `joiner_peer_id != local_peer_id`,
    /// verifies `joiner_mac` in constant time without consuming on failure, and atomically
    /// reserves the single candidate on success.
    pub(crate) fn handle_pair_hello(&self, input: PairHelloInput<'_>) -> HelloCheckOutcome {
        let PairHelloInput {
            joiner_peer_id,
            tls_binding,
            version,
            invitation_id,
            joiner_nonce,
            joiner_mac,
            outgoing_tx,
        } = input;
        let now_mono = self.clock.now_monotonic_ms();
        let attempt_id = encode_lower_hex(&invitation_id);

        let mut guard = match self.state.lock() {
            Ok(g) => g,
            Err(_) => return HelloCheckOutcome::Reject(WirePairingErrorCode::InvalidState),
        };
        guard.gc_expired(now_mono);

        let CoordinatorState {
            attempts,
            rate_limiter,
            ..
        } = &mut *guard;

        // 1. Rate-limit BEFORE expensive HKDF / HMAC verification.
        if rate_limiter.check_and_record(now_mono).is_err() {
            return HelloCheckOutcome::Reject(WirePairingErrorCode::RateLimited);
        }

        if version != PAIRING_PROTOCOL_VERSION {
            return HelloCheckOutcome::Reject(WirePairingErrorCode::UnsupportedVersion);
        }

        let Some(AttemptEntry::Inviter(attempt)) = attempts.get_mut(&attempt_id) else {
            return HelloCheckOutcome::Reject(WirePairingErrorCode::Expired);
        };

        if now_mono >= attempt.expires_monotonic_ms {
            attempt.phase = InviterPhase::Expired;
            let snap = snapshot_from_inviter(attempt);
            drop(guard);
            let _ = self.updates_tx.send(Some(snap));
            return HelloCheckOutcome::Reject(WirePairingErrorCode::Expired);
        }

        if joiner_peer_id == &attempt.local_peer_id {
            return HelloCheckOutcome::Reject(WirePairingErrorCode::AuthenticationFailed);
        }

        // 2. Reject second claimant (or duplicate Hello) once reserved, without disturbing candidate.
        if !matches!(attempt.phase, InviterPhase::AwaitingJoiner) {
            return HelloCheckOutcome::Reject(WirePairingErrorCode::AlreadyReserved);
        }

        // 3. Verify `joiner_mac` in constant time against authenticated PeerIds and TLS binding.
        let Ok(t_hello) = compute_hello_transcript(&HelloTranscriptInputs {
            version,
            invitation_id: &attempt.invitation_id,
            inviter_peer_id: &attempt.local_peer_id,
            joiner_peer_id,
            tls_binding,
            joiner_nonce: &joiner_nonce,
        }) else {
            return HelloCheckOutcome::Reject(WirePairingErrorCode::AuthenticationFailed);
        };

        if verify_joiner_hello_mac(
            attempt.secret.as_bytes(),
            &attempt.invitation_id,
            tls_binding,
            &t_hello,
            &joiner_mac,
        )
        .is_err()
        {
            // Reject without consuming/reserving the invitation!
            rate_limiter.record_auth_failure(now_mono);
            return HelloCheckOutcome::Reject(WirePairingErrorCode::AuthenticationFailed);
        }

        // 4. Valid proof: generate inviter_nonce, derive session keys, atomically reserve candidate.
        let mut inviter_nonce = [0u8; 32];
        if self.rng.fill_bytes(&mut inviter_nonce).is_err() {
            return HelloCheckOutcome::Reject(WirePairingErrorCode::InvalidState);
        }
        let t_session = compute_session_transcript(&t_hello, &inviter_nonce);
        let Ok(keys) = derive_session_keys(
            attempt.secret.as_bytes(),
            &attempt.invitation_id,
            tls_binding,
            &joiner_nonce,
            &inviter_nonce,
            &t_session,
        ) else {
            return HelloCheckOutcome::Reject(WirePairingErrorCode::InvalidState);
        };
        let inviter_mac = keys.inviter_challenge_mac(&t_session);

        rate_limiter.reset_failures();
        attempt.outgoing_tx = Some(outgoing_tx);
        attempt.phase = InviterPhase::Comparing(NegotiatedSession {
            peer_id: joiner_peer_id.clone(),
            session_transcript: t_session,
            keys,
            local_confirmed: false,
            peer_confirmed: false,
            confirm_in_flight: false,
            local_ack_sent: false,
            peer_ack_verified: false,
        });
        let snap = snapshot_from_inviter(attempt);
        drop(guard);

        let _ = self.updates_tx.send(Some(snap));
        HelloCheckOutcome::Challenge {
            attempt_id,
            message: PairingWireMessage::Challenge {
                version: PAIRING_PROTOCOL_VERSION,
                inviter_nonce: HexBytes32(inviter_nonce),
                inviter_mac: HexBytes32(inviter_mac),
            },
        }
    }

    pub(crate) fn mark_paired(&self, attempt_id: &str, peer_id: PeerId) {
        let snap = {
            let Ok(mut guard) = self.state.lock() else {
                return;
            };
            let CoordinatorState {
                attempts,
                completed_resume,
                ..
            } = &mut *guard;
            let Some(entry) = attempts.get_mut(attempt_id) else {
                return;
            };
            let (local_role, expires_mono, session_opt) = match entry {
                AttemptEntry::Inviter(inv) => {
                    let expires_mono = inv.expires_monotonic_ms;
                    let old = std::mem::replace(
                        &mut inv.phase,
                        InviterPhase::Paired {
                            peer_id: peer_id.clone(),
                        },
                    );
                    let sess = match old {
                        InviterPhase::PendingAck(s) | InviterPhase::Comparing(s) => Some(s),
                        _ => None,
                    };
                    (PairingRole::Inviter, expires_mono, sess)
                }
                AttemptEntry::Joiner(joi) => {
                    let expires_mono = joi.expires_monotonic_ms;
                    let old = std::mem::replace(
                        &mut joi.phase,
                        JoinerPhase::Paired {
                            peer_id: peer_id.clone(),
                        },
                    );
                    let sess = match old {
                        JoinerPhase::PendingAck(s) | JoinerPhase::Comparing(s) => Some(s),
                        _ => None,
                    };
                    (PairingRole::Joiner, expires_mono, sess)
                }
            };
            if let Some(sess) = session_opt {
                completed_resume.insert(
                    attempt_id.to_owned(),
                    CompletedResumeEntry {
                        role: local_role,
                        peer_id,
                        session_transcript: sess.session_transcript,
                        keys: sess.keys,
                        expires_monotonic_ms: expires_mono,
                    },
                );
            }
            snapshot_from_entry(entry)
        };
        let _ = self.updates_tx.send(Some(snap));
    }

    pub(crate) fn mark_failed(&self, attempt_id: &str, reason: String) {
        let snap = {
            let Ok(mut guard) = self.state.lock() else {
                return;
            };
            let Some(entry) = guard.attempts.get_mut(attempt_id) else {
                return;
            };
            mark_entry_failed(entry, reason);
            snapshot_from_entry(entry)
        };
        let _ = self.updates_tx.send(Some(snap));
    }

    /// Processes an incoming `PairConfirm`, `PairAck`, or `PairError` frame for `attempt_id`.
    pub(crate) fn handle_session_message(
        &self,
        attempt_id: &str,
        authenticated_peer_id: &PeerId,
        message: PairingWireMessage,
    ) -> IncomingFrameReaction {
        let now_mono = self.clock.now_monotonic_ms();
        let now_unix = self.clock.now_unix_ms();

        let mut guard = match self.state.lock() {
            Ok(g) => g,
            Err(_) => {
                return IncomingFrameReaction::Reject {
                    code: WirePairingErrorCode::InvalidState,
                    clear_pending: false,
                    defer_terminal: None,
                }
            }
        };

        let CoordinatorState { attempts, .. } = &mut *guard;

        let Some(entry) = attempts.get_mut(attempt_id) else {
            return IncomingFrameReaction::Reject {
                code: WirePairingErrorCode::InvalidState,
                clear_pending: false,
                defer_terminal: None,
            };
        };

        let (role, expires_mono) = match entry {
            AttemptEntry::Inviter(inv) => (PairingRole::Inviter, inv.expires_monotonic_ms),
            AttemptEntry::Joiner(joi) => (PairingRole::Joiner, joi.expires_monotonic_ms),
        };
        let peer_role = match role {
            PairingRole::Inviter => PairingRole::Joiner,
            PairingRole::Joiner => PairingRole::Inviter,
        };

        // Defer terminal state transition until `clear_pending_pairing_blocking` finishes so
        // callers polling `pairing_attempt` or subscribing to updates never see stale pending state.
        if now_mono >= expires_mono {
            drop(guard);
            return IncomingFrameReaction::Reject {
                code: WirePairingErrorCode::Expired,
                clear_pending: true,
                defer_terminal: Some(DeferredTerminalOutcome::Expired),
            };
        }

        if let PairingWireMessage::Error { code, .. } = message {
            let defer_terminal = match code {
                WirePairingErrorCode::Expired => DeferredTerminalOutcome::Expired,
                WirePairingErrorCode::Cancelled => DeferredTerminalOutcome::Cancelled,
                other => DeferredTerminalOutcome::Failed(format!("peer rejected pairing: {other}")),
            };
            drop(guard);
            return IncomingFrameReaction::SendAndComplete {
                messages: Vec::new(),
                complete_peer: None,
                clear_pending: true,
                defer_terminal: Some(defer_terminal),
            };
        }

        let reaction = match entry {
            AttemptEntry::Inviter(inv) => {
                handle_inviter_message(inv, authenticated_peer_id, peer_role, now_unix, message)
            }
            AttemptEntry::Joiner(joi) => {
                handle_joiner_message(joi, authenticated_peer_id, peer_role, now_unix, message)
            }
        };

        let should_publish = !matches!(
            reaction,
            IncomingFrameReaction::SendAndComplete {
                complete_peer: Some(_),
                ..
            } | IncomingFrameReaction::SendAndComplete {
                clear_pending: true,
                ..
            } | IncomingFrameReaction::Reject {
                clear_pending: true,
                ..
            }
        );
        let snap = snapshot_from_entry(entry);
        drop(guard);
        if should_publish {
            let _ = self.updates_tx.send(Some(snap));
        }
        reaction
    }

    /// Handles an incoming `PairResumeAck` for dropped final `PairAck` idempotent completion.
    pub(crate) fn handle_resume_ack(
        &self,
        authenticated_peer_id: &PeerId,
        tls_binding: &[u8; 32],
        attempt_id: &str,
        confirm_mac: &[u8; 32],
        ack_mac: &[u8; 32],
        resume_binding_mac: &[u8; 32],
    ) -> Result<(PairingWireMessage, Option<(PeerId, u64)>), WirePairingErrorCode> {
        let now_mono = self.clock.now_monotonic_ms();
        let now_unix = self.clock.now_unix_ms();

        let mut guard = self
            .state
            .lock()
            .map_err(|_| WirePairingErrorCode::InvalidState)?;
        guard.gc_expired(now_mono);

        // 1. Check completed resume cache first (responder already registered peer earlier).
        if let Some(completed) = guard.completed_resume.get(attempt_id) {
            if &completed.peer_id != authenticated_peer_id {
                return Err(WirePairingErrorCode::AuthenticationFailed);
            }
            if now_mono >= completed.expires_monotonic_ms {
                return Err(WirePairingErrorCode::Expired);
            }
            let sender_role = match completed.role {
                PairingRole::Inviter => PairingRole::Joiner,
                PairingRole::Joiner => PairingRole::Inviter,
            };
            if completed
                .keys
                .verify_confirm_mac(sender_role, &completed.session_transcript, confirm_mac)
                .is_err()
                || completed
                    .keys
                    .verify_ack_mac(sender_role, &completed.session_transcript, ack_mac)
                    .is_err()
                || completed
                    .keys
                    .verify_resume_binding_mac(
                        sender_role,
                        &completed.session_transcript,
                        tls_binding,
                        resume_binding_mac,
                    )
                    .is_err()
            {
                return Err(WirePairingErrorCode::AuthenticationFailed);
            }

            // Verify peer has not been revoked in the meantime!
            let policy = self
                .trust_coordinator
                .trust_store()
                .load_policy()
                .map_err(|_| WirePairingErrorCode::InvalidState)?;
            if !policy.has_peer(authenticated_peer_id) {
                return Err(WirePairingErrorCode::Cancelled);
            }

            let reply = PairingWireMessage::Ack {
                version: PAIRING_PROTOCOL_VERSION,
                ack_mac: HexBytes32(
                    completed
                        .keys
                        .ack_mac(completed.role, &completed.session_transcript),
                ),
            };
            return Ok((reply, None));
        }

        // 2. Otherwise check if responder is still in PendingAck for this attempt!
        let Some(entry) = guard.attempts.get_mut(attempt_id) else {
            return Err(WirePairingErrorCode::Expired);
        };
        refresh_expiry(entry, now_mono);
        let (local_role, expires_mono) = match entry {
            AttemptEntry::Inviter(inv) => (PairingRole::Inviter, inv.expires_monotonic_ms),
            AttemptEntry::Joiner(joi) => (PairingRole::Joiner, joi.expires_monotonic_ms),
        };
        let sender_role = match local_role {
            PairingRole::Inviter => PairingRole::Joiner,
            PairingRole::Joiner => PairingRole::Inviter,
        };
        if now_mono >= expires_mono {
            return Err(WirePairingErrorCode::Expired);
        }

        let reply_and_peer = match entry {
            AttemptEntry::Inviter(inv) => {
                let InviterPhase::PendingAck(sess) = &mut inv.phase else {
                    return Err(WirePairingErrorCode::InvalidState);
                };
                if &sess.peer_id != authenticated_peer_id {
                    return Err(WirePairingErrorCode::AuthenticationFailed);
                }
                if sess
                    .keys
                    .verify_confirm_mac(sender_role, &sess.session_transcript, confirm_mac)
                    .is_err()
                    || sess
                        .keys
                        .verify_ack_mac(sender_role, &sess.session_transcript, ack_mac)
                        .is_err()
                    || sess
                        .keys
                        .verify_resume_binding_mac(
                            sender_role,
                            &sess.session_transcript,
                            tls_binding,
                            resume_binding_mac,
                        )
                        .is_err()
                {
                    return Err(WirePairingErrorCode::AuthenticationFailed);
                }
                let reply = PairingWireMessage::Ack {
                    version: PAIRING_PROTOCOL_VERSION,
                    ack_mac: HexBytes32(sess.keys.ack_mac(local_role, &sess.session_transcript)),
                };
                let peer = sess.peer_id.clone();
                (reply, Some((peer, now_unix)))
            }
            AttemptEntry::Joiner(joi) => {
                let JoinerPhase::PendingAck(sess) = &mut joi.phase else {
                    return Err(WirePairingErrorCode::InvalidState);
                };
                if &sess.peer_id != authenticated_peer_id {
                    return Err(WirePairingErrorCode::AuthenticationFailed);
                }
                if sess
                    .keys
                    .verify_confirm_mac(sender_role, &sess.session_transcript, confirm_mac)
                    .is_err()
                    || sess
                        .keys
                        .verify_ack_mac(sender_role, &sess.session_transcript, ack_mac)
                        .is_err()
                    || sess
                        .keys
                        .verify_resume_binding_mac(
                            sender_role,
                            &sess.session_transcript,
                            tls_binding,
                            resume_binding_mac,
                        )
                        .is_err()
                {
                    return Err(WirePairingErrorCode::AuthenticationFailed);
                }
                let reply = PairingWireMessage::Ack {
                    version: PAIRING_PROTOCOL_VERSION,
                    ack_mac: HexBytes32(sess.keys.ack_mac(local_role, &sess.session_transcript)),
                };
                let peer = sess.peer_id.clone();
                (reply, Some((peer, now_unix)))
            }
        };

        Ok(reply_and_peer)
    }

    /// Persists `PendingPairingRecord` (zero grants) and sends `PairConfirm` (+ `PairAck` if peer
    /// already confirmed).
    pub async fn confirm_pairing(
        &self,
        attempt_id: &str,
    ) -> Result<PairingAttemptSnapshot, PairingError> {
        let now_mono = self.clock.now_monotonic_ms();

        let pending_record = {
            let mut guard = self.state.lock().map_err(|_| PairingError::LockPoisoned)?;
            let entry = guard
                .attempts
                .get_mut(attempt_id)
                .ok_or(PairingError::AttemptNotFound)?;
            refresh_expiry(entry, now_mono);
            prepare_confirm_record(entry, now_mono)?
        };

        // Persist PendingPairingRecord BEFORE sending PairConfirm!
        let coord = self.trust_coordinator.clone();
        let persist_res = tokio::task::spawn_blocking(move || {
            coord.trust_store().set_pending_pairing(pending_record)
        })
        .await?;

        if let Err(err) = persist_res {
            if let Ok(mut guard) = self.state.lock() {
                if let Some(entry) = guard.attempts.get_mut(attempt_id) {
                    clear_confirm_in_flight(entry);
                }
            }
            return Err(PairingError::Trust(err));
        }

        let now_after = self.clock.now_monotonic_ms();
        let mut clear_pending_on_expiry = false;

        let result = {
            let mut guard = self.state.lock().map_err(|_| PairingError::LockPoisoned)?;
            let entry = guard
                .attempts
                .get_mut(attempt_id)
                .ok_or(PairingError::AttemptNotFound)?;
            refresh_expiry(entry, now_after);
            let outcome = finalize_local_confirm(entry, now_after);
            if matches!(outcome, Err(PairingError::Expired)) {
                clear_pending_on_expiry = true;
            }
            let snap = snapshot_from_entry(entry);
            (outcome, snap)
        };

        if clear_pending_on_expiry {
            self.clear_pending_pairing_blocking().await?;
        }

        let (outcome, snap) = result;
        let _ = self.updates_tx.send(Some(snap.clone()));
        outcome?;
        Ok(snap)
    }

    /// Cancels an active attempt or rejects an SAS mismatch, notifying the peer and clearing
    /// any persisted `PendingPairingRecord`.
    pub async fn cancel_or_reject_pairing(
        &self,
        attempt_id: &str,
        sas_mismatch: bool,
    ) -> Result<PairingAttemptSnapshot, PairingError> {
        let code = if sas_mismatch {
            WirePairingErrorCode::SasMismatch
        } else {
            WirePairingErrorCode::Cancelled
        };

        let snap = {
            let mut guard = self.state.lock().map_err(|_| PairingError::LockPoisoned)?;
            guard.completed_resume.remove(attempt_id);
            let entry = guard
                .attempts
                .get_mut(attempt_id)
                .ok_or(PairingError::AttemptNotFound)?;
            let tx = match entry {
                AttemptEntry::Inviter(inv) => {
                    inv.phase = if sas_mismatch {
                        InviterPhase::Failed {
                            reason: "SAS mismatch".to_owned(),
                        }
                    } else {
                        InviterPhase::Cancelled
                    };
                    inv.outgoing_tx.take()
                }
                AttemptEntry::Joiner(joi) => {
                    joi.phase = if sas_mismatch {
                        JoinerPhase::Failed {
                            reason: "SAS mismatch".to_owned(),
                        }
                    } else {
                        JoinerPhase::Cancelled
                    };
                    joi.outgoing_tx.take()
                }
            };
            if let Some(tx) = tx {
                let _ = tx.send(PairingWireMessage::Error {
                    version: PAIRING_PROTOCOL_VERSION,
                    code,
                });
            }
            snapshot_from_entry(entry)
        };

        self.clear_pending_pairing_blocking().await?;
        let _ = self.updates_tx.send(Some(snap.clone()));
        Ok(snap)
    }

    /// Discards any expired `PendingPairingRecord` from `TrustStore`.
    pub async fn discard_expired_pending_pairing(&self) -> Result<bool, PairingError> {
        let now_unix = self.clock.now_unix_ms();
        let coord = self.trust_coordinator.clone();
        let cleared = tokio::task::spawn_blocking(move || {
            let loaded = coord.trust_store().load()?;
            let Some(pending) = loaded.state.pending_pairing else {
                return Ok::<bool, PairingError>(false);
            };
            if now_unix >= pending.expires_at_unix_ms {
                coord.trust_store().clear_pending_pairing()?;
                return Ok(true);
            }
            Ok(false)
        })
        .await??;
        Ok(cleared)
    }

    /// Clears any persisted `PendingPairingRecord` in `TrustStore` that is either expired
    /// or lacks a live non-terminal in-memory pairing attempt (preventing stale post-restart
    /// lockups since pairing session keys are ephemeral).
    pub async fn cleanup_stale_pending_pairing_on_startup(&self) -> Result<bool, PairingError> {
        let now_unix = self.clock.now_unix_ms();
        let now_mono = self.clock.now_monotonic_ms();
        let coord = self.trust_coordinator.clone();
        let pending_opt = tokio::task::spawn_blocking(move || {
            let loaded = coord.trust_store().load()?;
            Ok::<_, PairingError>(loaded.state.pending_pairing)
        })
        .await??;

        let Some(pending) = pending_opt else {
            return Ok(false);
        };

        let has_live_attempt = if now_unix >= pending.expires_at_unix_ms {
            false
        } else {
            let mut guard = self.state.lock().map_err(|_| PairingError::LockPoisoned)?;
            match guard.attempts.get_mut(&pending.attempt_id) {
                Some(entry) => {
                    refresh_expiry(entry, now_mono);
                    !snapshot_from_entry(entry).is_terminal()
                }
                None => false,
            }
        };

        if has_live_attempt {
            return Ok(false);
        }

        let coord = self.trust_coordinator.clone();
        tokio::task::spawn_blocking(move || coord.trust_store().clear_pending_pairing()).await??;
        Ok(true)
    }

    /// Marks an in-progress attempt as disconnected/pending-ack or failed when the transport stream ends.
    pub(crate) fn on_stream_closed(&self, attempt_id: &str) {
        let now_mono = self.clock.now_monotonic_ms();
        let Ok(mut guard) = self.state.lock() else {
            return;
        };
        let Some(entry) = guard.attempts.get_mut(attempt_id) else {
            return;
        };
        refresh_expiry(entry, now_mono);
        match entry {
            AttemptEntry::Inviter(inv) => {
                inv.outgoing_tx = None;
                if matches!(inv.phase, InviterPhase::Comparing(_)) {
                    inv.phase = InviterPhase::Failed {
                        reason: "pairing stream closed before confirmation completed".to_owned(),
                    };
                }
            }
            AttemptEntry::Joiner(joi) => {
                joi.outgoing_tx = None;
                if matches!(joi.phase, JoinerPhase::Comparing(_)) {
                    joi.phase = JoinerPhase::Failed {
                        reason: "pairing stream closed before confirmation completed".to_owned(),
                    };
                }
            }
        }
        let snap = snapshot_from_entry(entry);
        drop(guard);
        let _ = self.updates_tx.send(Some(snap));
    }

    /// Returns the dial target for a `PendingAck` joiner attempt, failing with `Expired` if past deadline.
    pub(crate) fn pending_ack_target(
        &self,
        attempt_id: &str,
    ) -> Result<(PeerId, Vec<SocketAddr>), PairingError> {
        let now_mono = self.clock.now_monotonic_ms();
        let mut guard = self.state.lock().map_err(|_| PairingError::LockPoisoned)?;
        let entry = guard
            .attempts
            .get_mut(attempt_id)
            .ok_or(PairingError::AttemptNotFound)?;
        refresh_expiry(entry, now_mono);
        match entry {
            AttemptEntry::Joiner(joi) => {
                if matches!(joi.phase, JoinerPhase::Expired) {
                    return Err(PairingError::Expired);
                }
                if !matches!(joi.phase, JoinerPhase::PendingAck(_)) {
                    return Err(PairingError::InvalidState(
                        "attempt is not in pendingAck state",
                    ));
                }
                Ok((joi.inviter_peer_id.clone(), joi.inviter_addrs.clone()))
            }
            AttemptEntry::Inviter(inv) => {
                if matches!(inv.phase, InviterPhase::Expired) {
                    return Err(PairingError::Expired);
                }
                Err(PairingError::InvalidState(
                    "only joiner initiates outbound reconnect for pendingAck",
                ))
            }
        }
    }

    /// Extracts resume credentials for a `PendingAck` attempt (within the 2-minute deadline).
    pub(crate) fn prepare_resume_ack(
        &self,
        attempt_id: &str,
        resume_tls_binding: &[u8; 32],
    ) -> Result<(PeerId, Vec<SocketAddr>, PairingWireMessage), PairingError> {
        let now_mono = self.clock.now_monotonic_ms();
        let mut guard = self.state.lock().map_err(|_| PairingError::LockPoisoned)?;
        let entry = guard
            .attempts
            .get_mut(attempt_id)
            .ok_or(PairingError::AttemptNotFound)?;
        refresh_expiry(entry, now_mono);

        match entry {
            AttemptEntry::Joiner(joi) => {
                if matches!(joi.phase, JoinerPhase::Expired) {
                    return Err(PairingError::Expired);
                }
                let JoinerPhase::PendingAck(sess) = &joi.phase else {
                    return Err(PairingError::InvalidState(
                        "attempt is not in pendingAck state",
                    ));
                };
                let confirm_mac = sess
                    .keys
                    .confirm_mac(PairingRole::Joiner, &sess.session_transcript);
                let ack_mac = sess
                    .keys
                    .ack_mac(PairingRole::Joiner, &sess.session_transcript);
                let resume_binding_mac = sess.keys.resume_binding_mac(
                    PairingRole::Joiner,
                    &sess.session_transcript,
                    resume_tls_binding,
                );
                let msg = PairingWireMessage::ResumeAck {
                    version: PAIRING_PROTOCOL_VERSION,
                    attempt_id: attempt_id.to_owned(),
                    confirm_mac: HexBytes32(confirm_mac),
                    ack_mac: HexBytes32(ack_mac),
                    resume_binding_mac: HexBytes32(resume_binding_mac),
                };
                Ok((joi.inviter_peer_id.clone(), joi.inviter_addrs.clone(), msg))
            }
            AttemptEntry::Inviter(inv) => {
                if matches!(inv.phase, InviterPhase::Expired) {
                    return Err(PairingError::Expired);
                }
                Err(PairingError::InvalidState(
                    "only joiner initiates outbound reconnect for pendingAck",
                ))
            }
        }
    }

    /// Completes a `PendingAck` attempt after verifying a resumed `PairAck`.
    pub(crate) async fn finish_resumed_ack(
        &self,
        attempt_id: &str,
        ack_mac: &[u8; 32],
        observed_addrs: Vec<SocketAddr>,
    ) -> Result<PairingAttemptSnapshot, PairingError> {
        let now_mono = self.clock.now_monotonic_ms();
        let now_unix = self.clock.now_unix_ms();

        let (peer_id, expired) = {
            let mut guard = self.state.lock().map_err(|_| PairingError::LockPoisoned)?;
            let entry = guard
                .attempts
                .get_mut(attempt_id)
                .ok_or(PairingError::AttemptNotFound)?;
            refresh_expiry(entry, now_mono);
            match entry {
                AttemptEntry::Joiner(joi) => {
                    if matches!(joi.phase, JoinerPhase::Expired) {
                        (None, true)
                    } else {
                        let JoinerPhase::PendingAck(sess) = &mut joi.phase else {
                            return Err(PairingError::InvalidState(
                                "attempt is not in pendingAck state",
                            ));
                        };
                        sess.keys.verify_ack_mac(
                            PairingRole::Inviter,
                            &sess.session_transcript,
                            ack_mac,
                        )?;
                        let peer = sess.peer_id.clone();
                        (Some(peer), false)
                    }
                }
                AttemptEntry::Inviter(_) => {
                    return Err(PairingError::InvalidState("unexpected inviter role"));
                }
            }
        };

        if expired {
            self.clear_pending_pairing_blocking().await?;
            return Err(PairingError::Expired);
        }

        let Some(peer_id) = peer_id else {
            return Err(PairingError::InvalidState("missing peer ID"));
        };
        self.register_paired_peer_with_addrs_blocking(peer_id.clone(), now_unix, observed_addrs)
            .await?;
        self.mark_paired(attempt_id, peer_id);
        let snap = self.attempt_snapshot(attempt_id)?;
        Ok(snap)
    }

    pub(crate) async fn register_paired_peer_with_addrs_blocking(
        &self,
        peer_id: PeerId,
        paired_at_unix_ms: u64,
        addrs: Vec<SocketAddr>,
    ) -> Result<(), PairingError> {
        let valid_addrs: Vec<SocketAddr> = addrs
            .into_iter()
            .filter(|addr| {
                addr.port() != 0 && !addr.ip().is_unspecified() && !addr.ip().is_multicast()
            })
            .collect();
        let coord = self.trust_coordinator.clone();
        tokio::task::spawn_blocking(move || {
            coord
                .trust_store()
                .register_peer(peer_id.clone(), None, Some(paired_at_unix_ms))?;
            coord.trust_store().update_peer_reachability(
                &peer_id,
                valid_addrs,
                paired_at_unix_ms,
            )?;
            Ok::<(), crate::trust_store::TrustStoreError>(())
        })
        .await??;
        Ok(())
    }

    pub(crate) fn finalize_cleared_attempt(
        &self,
        attempt_id: &str,
        defer_terminal: Option<DeferredTerminalOutcome>,
    ) {
        let snap = {
            let Ok(mut guard) = self.state.lock() else {
                return;
            };
            let Some(entry) = guard.attempts.get_mut(attempt_id) else {
                return;
            };
            if let Some(outcome) = defer_terminal {
                match outcome {
                    DeferredTerminalOutcome::Expired => mark_entry_expired(entry),
                    DeferredTerminalOutcome::Cancelled => mark_entry_cancelled(entry),
                    DeferredTerminalOutcome::Failed(reason) => mark_entry_failed(entry, reason),
                }
            }
            Some(snapshot_from_entry(entry))
        };
        if let Some(snap) = snap {
            let _ = self.updates_tx.send(Some(snap));
        }
    }

    pub(crate) async fn clear_pending_pairing_blocking(&self) -> Result<(), PairingError> {
        let coord = self.trust_coordinator.clone();
        tokio::task::spawn_blocking(move || coord.trust_store().clear_pending_pairing()).await??;
        Ok(())
    }
}

fn handle_inviter_message(
    inv: &mut InviterAttempt,
    authenticated_peer_id: &PeerId,
    peer_role: PairingRole,
    now_unix: u64,
    message: PairingWireMessage,
) -> IncomingFrameReaction {
    let phase = std::mem::replace(&mut inv.phase, InviterPhase::Expired);

    let (next_phase, reaction) = process_session_message(
        phase_to_state(phase),
        PairingRole::Inviter,
        peer_role,
        authenticated_peer_id,
        now_unix,
        message,
    );
    inv.phase = state_to_inviter_phase(next_phase);
    reaction
}

fn handle_joiner_message(
    joi: &mut JoinerAttempt,
    authenticated_peer_id: &PeerId,
    peer_role: PairingRole,
    now_unix: u64,
    message: PairingWireMessage,
) -> IncomingFrameReaction {
    let phase = std::mem::replace(&mut joi.phase, JoinerPhase::Expired);

    let (next_phase, reaction) = process_session_message(
        joiner_phase_to_state(phase),
        PairingRole::Joiner,
        peer_role,
        authenticated_peer_id,
        now_unix,
        message,
    );
    joi.phase = state_to_joiner_phase(next_phase);
    reaction
}

enum UnifiedPhase {
    AwaitingJoiner,
    Comparing(NegotiatedSession),
    PendingAck(NegotiatedSession),
    Paired { peer_id: PeerId },
    Expired,
    Cancelled,
    Failed { reason: String },
}

fn phase_to_state(phase: InviterPhase) -> UnifiedPhase {
    match phase {
        InviterPhase::AwaitingJoiner => UnifiedPhase::AwaitingJoiner,
        InviterPhase::Comparing(s) => UnifiedPhase::Comparing(s),
        InviterPhase::PendingAck(s) => UnifiedPhase::PendingAck(s),
        InviterPhase::Paired { peer_id } => UnifiedPhase::Paired { peer_id },
        InviterPhase::Expired => UnifiedPhase::Expired,
        InviterPhase::Cancelled => UnifiedPhase::Cancelled,
        InviterPhase::Failed { reason } => UnifiedPhase::Failed { reason },
    }
}

fn state_to_inviter_phase(state: UnifiedPhase) -> InviterPhase {
    match state {
        UnifiedPhase::AwaitingJoiner => InviterPhase::AwaitingJoiner,
        UnifiedPhase::Comparing(s) => InviterPhase::Comparing(s),
        UnifiedPhase::PendingAck(s) => InviterPhase::PendingAck(s),
        UnifiedPhase::Paired { peer_id } => InviterPhase::Paired { peer_id },
        UnifiedPhase::Expired => InviterPhase::Expired,
        UnifiedPhase::Cancelled => InviterPhase::Cancelled,
        UnifiedPhase::Failed { reason } => InviterPhase::Failed { reason },
    }
}

fn joiner_phase_to_state(phase: JoinerPhase) -> UnifiedPhase {
    match phase {
        JoinerPhase::Comparing(s) => UnifiedPhase::Comparing(s),
        JoinerPhase::PendingAck(s) => UnifiedPhase::PendingAck(s),
        JoinerPhase::Paired { peer_id } => UnifiedPhase::Paired { peer_id },
        JoinerPhase::Expired => UnifiedPhase::Expired,
        JoinerPhase::Cancelled => UnifiedPhase::Cancelled,
        JoinerPhase::Failed { reason } => UnifiedPhase::Failed { reason },
    }
}

fn state_to_joiner_phase(state: UnifiedPhase) -> JoinerPhase {
    match state {
        UnifiedPhase::AwaitingJoiner | UnifiedPhase::Expired => JoinerPhase::Expired,
        UnifiedPhase::Comparing(s) => JoinerPhase::Comparing(s),
        UnifiedPhase::PendingAck(s) => JoinerPhase::PendingAck(s),
        UnifiedPhase::Paired { peer_id } => JoinerPhase::Paired { peer_id },
        UnifiedPhase::Cancelled => JoinerPhase::Cancelled,
        UnifiedPhase::Failed { reason } => JoinerPhase::Failed { reason },
    }
}

fn process_session_message(
    phase: UnifiedPhase,
    local_role: PairingRole,
    peer_role: PairingRole,
    authenticated_peer_id: &PeerId,
    now_unix: u64,
    message: PairingWireMessage,
) -> (UnifiedPhase, IncomingFrameReaction) {
    match (phase, message) {
        (UnifiedPhase::Comparing(mut sess), PairingWireMessage::Confirm { confirm_mac, .. }) => {
            if &sess.peer_id != authenticated_peer_id {
                return (
                    UnifiedPhase::Failed {
                        reason: "peer identity mismatch".to_owned(),
                    },
                    IncomingFrameReaction::Reject {
                        code: WirePairingErrorCode::AuthenticationFailed,
                        clear_pending: true,
                        defer_terminal: None,
                    },
                );
            }
            if sess.peer_confirmed {
                return (
                    UnifiedPhase::Failed {
                        reason: "duplicate PairConfirm".to_owned(),
                    },
                    IncomingFrameReaction::Reject {
                        code: WirePairingErrorCode::InvalidState,
                        clear_pending: true,
                        defer_terminal: None,
                    },
                );
            }
            if sess
                .keys
                .verify_confirm_mac(peer_role, &sess.session_transcript, &confirm_mac.0)
                .is_err()
            {
                return (
                    UnifiedPhase::Failed {
                        reason: "PairConfirm MAC verification failed".to_owned(),
                    },
                    IncomingFrameReaction::Reject {
                        code: WirePairingErrorCode::AuthenticationFailed,
                        clear_pending: true,
                        defer_terminal: None,
                    },
                );
            }

            sess.peer_confirmed = true;
            let mut messages = Vec::new();
            if sess.local_confirmed {
                if !sess.local_ack_sent {
                    sess.local_ack_sent = true;
                    messages.push(PairingWireMessage::Ack {
                        version: PAIRING_PROTOCOL_VERSION,
                        ack_mac: HexBytes32(
                            sess.keys.ack_mac(local_role, &sess.session_transcript),
                        ),
                    });
                }
                return (
                    UnifiedPhase::PendingAck(sess),
                    IncomingFrameReaction::SendAndComplete {
                        messages,
                        complete_peer: None,
                        clear_pending: false,
                        defer_terminal: None,
                    },
                );
            }

            (
                UnifiedPhase::Comparing(sess),
                IncomingFrameReaction::SendAndComplete {
                    messages,
                    complete_peer: None,
                    clear_pending: false,
                    defer_terminal: None,
                },
            )
        }
        (UnifiedPhase::PendingAck(mut sess), PairingWireMessage::Ack { ack_mac, .. }) => {
            if &sess.peer_id != authenticated_peer_id {
                return (
                    UnifiedPhase::Failed {
                        reason: "peer identity mismatch".to_owned(),
                    },
                    IncomingFrameReaction::Reject {
                        code: WirePairingErrorCode::AuthenticationFailed,
                        clear_pending: true,
                        defer_terminal: None,
                    },
                );
            }
            if !sess.local_confirmed || !sess.peer_confirmed {
                return (
                    UnifiedPhase::Failed {
                        reason: "PairAck received before confirmations".to_owned(),
                    },
                    IncomingFrameReaction::Reject {
                        code: WirePairingErrorCode::InvalidState,
                        clear_pending: true,
                        defer_terminal: None,
                    },
                );
            }
            if sess
                .keys
                .verify_ack_mac(peer_role, &sess.session_transcript, &ack_mac.0)
                .is_err()
            {
                return (
                    UnifiedPhase::Failed {
                        reason: "PairAck MAC verification failed".to_owned(),
                    },
                    IncomingFrameReaction::Reject {
                        code: WirePairingErrorCode::AuthenticationFailed,
                        clear_pending: true,
                        defer_terminal: None,
                    },
                );
            }

            sess.peer_ack_verified = true;
            let peer = sess.peer_id.clone();
            // Keep PendingAck in memory until TrustStore::register_peer completes on disk;
            // `mark_paired` transitions to Paired and notifies listeners after persistence.
            (
                UnifiedPhase::PendingAck(sess),
                IncomingFrameReaction::SendAndComplete {
                    messages: Vec::new(),
                    complete_peer: Some((peer, now_unix)),
                    clear_pending: false,
                    defer_terminal: None,
                },
            )
        }
        (other, _) => (
            other,
            IncomingFrameReaction::Reject {
                code: WirePairingErrorCode::InvalidState,
                clear_pending: false,
                defer_terminal: None,
            },
        ),
    }
}

fn prepare_confirm_record(
    entry: &mut AttemptEntry,
    now_mono: u64,
) -> Result<PendingPairingRecord, PairingError> {
    let (attempt_id, expires_mono, expires_unix, sess) = match entry {
        AttemptEntry::Inviter(inv) => {
            if now_mono >= inv.expires_monotonic_ms || matches!(inv.phase, InviterPhase::Expired) {
                return Err(PairingError::Expired);
            }
            let InviterPhase::Comparing(sess) = &mut inv.phase else {
                return Err(PairingError::InvalidState(
                    "attempt is not awaiting SAS confirmation",
                ));
            };
            (
                inv.attempt_id.clone(),
                inv.expires_monotonic_ms,
                inv.expires_at_unix_ms,
                sess,
            )
        }
        AttemptEntry::Joiner(joi) => {
            if now_mono >= joi.expires_monotonic_ms || matches!(joi.phase, JoinerPhase::Expired) {
                return Err(PairingError::Expired);
            }
            let JoinerPhase::Comparing(sess) = &mut joi.phase else {
                return Err(PairingError::InvalidState(
                    "attempt is not awaiting SAS confirmation",
                ));
            };
            (
                joi.attempt_id.clone(),
                joi.expires_monotonic_ms,
                joi.expires_at_unix_ms,
                sess,
            )
        }
    };
    let _ = expires_mono;
    if sess.local_confirmed || sess.confirm_in_flight {
        return Err(PairingError::InvalidState("pairing already confirmed"));
    }
    sess.confirm_in_flight = true;

    Ok(PendingPairingRecord {
        attempt_id,
        peer_id: sess.peer_id.clone(),
        display_name: None,
        expires_at_unix_ms: expires_unix,
        local_confirmed: true,
        peer_acknowledged: false,
    })
}

fn clear_confirm_in_flight(entry: &mut AttemptEntry) {
    match entry {
        AttemptEntry::Inviter(inv) => {
            if let InviterPhase::Comparing(sess) = &mut inv.phase {
                sess.confirm_in_flight = false;
            }
        }
        AttemptEntry::Joiner(joi) => {
            if let JoinerPhase::Comparing(sess) = &mut joi.phase {
                sess.confirm_in_flight = false;
            }
        }
    }
}

fn finalize_local_confirm(entry: &mut AttemptEntry, now_mono: u64) -> Result<(), PairingError> {
    match entry {
        AttemptEntry::Inviter(inv) => {
            if now_mono >= inv.expires_monotonic_ms || matches!(inv.phase, InviterPhase::Expired) {
                return Err(PairingError::Expired);
            }
            if matches!(inv.phase, InviterPhase::Cancelled) {
                return Err(PairingError::Cancelled);
            }
            let InviterPhase::Comparing(mut sess) =
                std::mem::replace(&mut inv.phase, InviterPhase::Expired)
            else {
                return Err(PairingError::InvalidState(
                    "attempt state changed while persisting confirmation",
                ));
            };
            sess.confirm_in_flight = false;
            sess.local_confirmed = true;

            let confirm_msg = PairingWireMessage::Confirm {
                version: PAIRING_PROTOCOL_VERSION,
                confirm_mac: HexBytes32(
                    sess.keys
                        .confirm_mac(PairingRole::Inviter, &sess.session_transcript),
                ),
            };
            if let Some(tx) = &inv.outgoing_tx {
                let _ = tx.send(confirm_msg);
            }

            if sess.peer_confirmed {
                if !sess.local_ack_sent {
                    sess.local_ack_sent = true;
                    let ack_msg = PairingWireMessage::Ack {
                        version: PAIRING_PROTOCOL_VERSION,
                        ack_mac: HexBytes32(
                            sess.keys
                                .ack_mac(PairingRole::Inviter, &sess.session_transcript),
                        ),
                    };
                    if let Some(tx) = &inv.outgoing_tx {
                        let _ = tx.send(ack_msg);
                    }
                }
                inv.phase = InviterPhase::PendingAck(sess);
            } else {
                inv.phase = InviterPhase::Comparing(sess);
            }
            Ok(())
        }
        AttemptEntry::Joiner(joi) => {
            if now_mono >= joi.expires_monotonic_ms || matches!(joi.phase, JoinerPhase::Expired) {
                return Err(PairingError::Expired);
            }
            if matches!(joi.phase, JoinerPhase::Cancelled) {
                return Err(PairingError::Cancelled);
            }
            let JoinerPhase::Comparing(mut sess) =
                std::mem::replace(&mut joi.phase, JoinerPhase::Expired)
            else {
                return Err(PairingError::InvalidState(
                    "attempt state changed while persisting confirmation",
                ));
            };
            sess.confirm_in_flight = false;
            sess.local_confirmed = true;

            let confirm_msg = PairingWireMessage::Confirm {
                version: PAIRING_PROTOCOL_VERSION,
                confirm_mac: HexBytes32(
                    sess.keys
                        .confirm_mac(PairingRole::Joiner, &sess.session_transcript),
                ),
            };
            if let Some(tx) = &joi.outgoing_tx {
                let _ = tx.send(confirm_msg);
            }

            if sess.peer_confirmed {
                if !sess.local_ack_sent {
                    sess.local_ack_sent = true;
                    let ack_msg = PairingWireMessage::Ack {
                        version: PAIRING_PROTOCOL_VERSION,
                        ack_mac: HexBytes32(
                            sess.keys
                                .ack_mac(PairingRole::Joiner, &sess.session_transcript),
                        ),
                    };
                    if let Some(tx) = &joi.outgoing_tx {
                        let _ = tx.send(ack_msg);
                    }
                }
                joi.phase = JoinerPhase::PendingAck(sess);
            } else {
                joi.phase = JoinerPhase::Comparing(sess);
            }
            Ok(())
        }
    }
}

fn refresh_expiry(entry: &mut AttemptEntry, now_monotonic_ms: u64) {
    match entry {
        AttemptEntry::Inviter(inv) => {
            let is_active = matches!(
                inv.phase,
                InviterPhase::AwaitingJoiner
                    | InviterPhase::Comparing(_)
                    | InviterPhase::PendingAck(_)
            );
            if is_active && now_monotonic_ms >= inv.expires_monotonic_ms {
                inv.phase = InviterPhase::Expired;
                if let Some(tx) = inv.outgoing_tx.take() {
                    let _ = tx.send(PairingWireMessage::Error {
                        version: PAIRING_PROTOCOL_VERSION,
                        code: WirePairingErrorCode::Expired,
                    });
                }
            }
        }
        AttemptEntry::Joiner(joi) => {
            let is_active = matches!(
                joi.phase,
                JoinerPhase::Comparing(_) | JoinerPhase::PendingAck(_)
            );
            if is_active && now_monotonic_ms >= joi.expires_monotonic_ms {
                joi.phase = JoinerPhase::Expired;
                if let Some(tx) = joi.outgoing_tx.take() {
                    let _ = tx.send(PairingWireMessage::Error {
                        version: PAIRING_PROTOCOL_VERSION,
                        code: WirePairingErrorCode::Expired,
                    });
                }
            }
        }
    }
}

fn mark_entry_expired(entry: &mut AttemptEntry) {
    match entry {
        AttemptEntry::Inviter(inv) => inv.phase = InviterPhase::Expired,
        AttemptEntry::Joiner(joi) => joi.phase = JoinerPhase::Expired,
    }
}

fn mark_entry_cancelled(entry: &mut AttemptEntry) {
    match entry {
        AttemptEntry::Inviter(inv) => inv.phase = InviterPhase::Cancelled,
        AttemptEntry::Joiner(joi) => joi.phase = JoinerPhase::Cancelled,
    }
}

fn mark_entry_failed(entry: &mut AttemptEntry, reason: String) {
    match entry {
        AttemptEntry::Inviter(inv) => inv.phase = InviterPhase::Failed { reason },
        AttemptEntry::Joiner(joi) => joi.phase = JoinerPhase::Failed { reason },
    }
}

fn snapshot_from_entry(entry: &AttemptEntry) -> PairingAttemptSnapshot {
    match entry {
        AttemptEntry::Inviter(inv) => snapshot_from_inviter(inv),
        AttemptEntry::Joiner(joi) => snapshot_from_joiner(joi),
    }
}

fn snapshot_from_inviter(inv: &InviterAttempt) -> PairingAttemptSnapshot {
    let state = match &inv.phase {
        InviterPhase::AwaitingJoiner => PairingAttemptState::AwaitingJoiner,
        InviterPhase::Comparing(sess) => PairingAttemptState::Comparing {
            peer_id: sess.peer_id.clone(),
            sas_code: sess.keys.sas_code().to_owned(),
            local_confirmed: sess.local_confirmed,
            peer_confirmed: sess.peer_confirmed,
        },
        InviterPhase::PendingAck(sess) => PairingAttemptState::PendingAck {
            peer_id: sess.peer_id.clone(),
            sas_code: sess.keys.sas_code().to_owned(),
        },
        InviterPhase::Paired { peer_id } => PairingAttemptState::Paired {
            peer_id: peer_id.clone(),
        },
        InviterPhase::Expired => PairingAttemptState::Expired,
        InviterPhase::Cancelled => PairingAttemptState::Cancelled,
        InviterPhase::Failed { reason } => PairingAttemptState::Failed {
            reason: reason.clone(),
        },
    };
    PairingAttemptSnapshot {
        attempt_id: inv.attempt_id.clone(),
        role: PairingRole::Inviter,
        state,
        expires_at_unix_ms: inv.expires_at_unix_ms,
    }
}

fn snapshot_from_joiner(joi: &JoinerAttempt) -> PairingAttemptSnapshot {
    let state = match &joi.phase {
        JoinerPhase::Comparing(sess) => PairingAttemptState::Comparing {
            peer_id: sess.peer_id.clone(),
            sas_code: sess.keys.sas_code().to_owned(),
            local_confirmed: sess.local_confirmed,
            peer_confirmed: sess.peer_confirmed,
        },
        JoinerPhase::PendingAck(sess) => PairingAttemptState::PendingAck {
            peer_id: sess.peer_id.clone(),
            sas_code: sess.keys.sas_code().to_owned(),
        },
        JoinerPhase::Paired { peer_id } => PairingAttemptState::Paired {
            peer_id: peer_id.clone(),
        },
        JoinerPhase::Expired => PairingAttemptState::Expired,
        JoinerPhase::Cancelled => PairingAttemptState::Cancelled,
        JoinerPhase::Failed { reason } => PairingAttemptState::Failed {
            reason: reason.clone(),
        },
    };
    PairingAttemptSnapshot {
        attempt_id: joi.attempt_id.clone(),
        role: PairingRole::Joiner,
        state,
        expires_at_unix_ms: joi.expires_at_unix_ms,
    }
}
