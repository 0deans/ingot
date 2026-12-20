use std::future::Future;
use std::pin::Pin;
use std::sync::Arc;

use tokio::io::AsyncWriteExt;
use tokio::sync::mpsc;

use super::crypto::{
    compute_hello_transcript, compute_joiner_hello_mac, compute_session_transcript,
    derive_session_keys, HelloTranscriptInputs, PairingRole,
};
use super::invitation::PairingInvitation;
use super::session::{
    HelloCheckOutcome, IncomingFrameReaction, PairHelloInput, PairingAttemptSnapshot,
    PairingCoordinator,
};
use super::wire::{
    read_pairing_message, write_pairing_message, HexBytes16, HexBytes32, PairingWireMessage,
    WirePairingErrorCode, MAX_PAIRING_FRAME_BYTES,
};
use super::{export_pairing_channel_binding, PairingError, PAIRING_PROTOCOL_VERSION};
use crate::identity::{IdentityKeyProvider, IdentitySecretStore};
use crate::ids::PeerId;
use crate::manager::{
    CancelToken, PairingChannelHandler, SessionContext, CLOSE_INVALID_FRAMING,
    CLOSE_SESSION_RETIRED,
};
use crate::protocol::read_bounded_frame_opt;
use crate::transport::{RemoteBiStream, RemoteConnection, RemoteSendStream};
use crate::trust_store::TrustStorageBackend;

/// [`PairingChannelHandler`] adapter forwarding admitted `ingot/pair/1` connections to [`PairingCoordinator`].
pub struct CoordinatorPairingChannelHandler<S, K, B>(pub Arc<PairingCoordinator<S, K, B>>);

impl<S, K, B> PairingChannelHandler for CoordinatorPairingChannelHandler<S, K, B>
where
    S: IdentitySecretStore + 'static,
    K: IdentityKeyProvider + 'static,
    B: TrustStorageBackend + 'static,
{
    fn handle_connection(
        &self,
        ctx: SessionContext,
        connection: Arc<dyn RemoteConnection>,
    ) -> Pin<Box<dyn Future<Output = ()> + Send>> {
        let coordinator = self.0.clone();
        Box::pin(async move {
            handle_inbound_pairing_connection(coordinator, ctx, connection).await;
        })
    }
}

async fn handle_inbound_pairing_connection<S, K, B>(
    coordinator: Arc<PairingCoordinator<S, K, B>>,
    ctx: SessionContext,
    connection: Arc<dyn RemoteConnection>,
) where
    S: IdentitySecretStore + 'static,
    K: IdentityKeyProvider + 'static,
    B: TrustStorageBackend + 'static,
{
    let mut stream = tokio::select! {
        biased;
        _ = ctx.cancel.cancelled() => {
            connection.close(CLOSE_SESSION_RETIRED, b"pairing-retired");
            return;
        }
        res = connection.accept_bi() => match res {
            Ok(stream) => stream,
            Err(_) => return,
        },
    };

    let Ok(tls_binding) = export_pairing_channel_binding(connection.as_ref()) else {
        connection.close(CLOSE_SESSION_RETIRED, b"tls-exporter-unavailable");
        return;
    };

    let first_msg = tokio::select! {
        biased;
        _ = ctx.cancel.cancelled() => {
            connection.close(CLOSE_SESSION_RETIRED, b"pairing-retired");
            return;
        }
        res = read_pairing_message(&mut stream.recv) => match res {
            Ok(msg) => msg,
            Err(PairingError::UnsupportedProtocolVersion(_)) => {
                let _ = write_pairing_message(
                    &mut stream.send,
                    &PairingWireMessage::Error {
                        version: PAIRING_PROTOCOL_VERSION,
                        code: WirePairingErrorCode::UnsupportedVersion,
                    },
                )
                .await;
                let _ = finish_send(&mut stream.send).await;
                return;
            }
            Err(_) => {
                connection.close(CLOSE_INVALID_FRAMING, b"invalid-pairing-frame");
                return;
            }
        },
    };

    match first_msg {
        PairingWireMessage::Hello {
            version,
            invitation_id,
            joiner_nonce,
            joiner_mac,
        } => {
            let (out_tx, out_rx) = mpsc::unbounded_channel();
            match coordinator.handle_pair_hello(PairHelloInput {
                joiner_peer_id: &ctx.peer_id,
                tls_binding: &tls_binding,
                version,
                invitation_id: invitation_id.0,
                joiner_nonce: joiner_nonce.0,
                joiner_mac: joiner_mac.0,
                outgoing_tx: out_tx,
            }) {
                HelloCheckOutcome::Challenge {
                    attempt_id,
                    message,
                } => {
                    if write_pairing_message(&mut stream.send, &message)
                        .await
                        .is_err()
                    {
                        coordinator.on_stream_closed(&attempt_id);
                        return;
                    }
                    drive_session_stream(
                        coordinator,
                        attempt_id,
                        PairingRole::Inviter,
                        ctx.peer_id,
                        connection,
                        ctx.cancel,
                        stream,
                        out_rx,
                    )
                    .await;
                }
                HelloCheckOutcome::Reject(code) => {
                    let _ = write_pairing_message(
                        &mut stream.send,
                        &PairingWireMessage::Error {
                            version: PAIRING_PROTOCOL_VERSION,
                            code,
                        },
                    )
                    .await;
                    let _ = finish_send(&mut stream.send).await;
                }
            }
        }
        PairingWireMessage::ResumeAck {
            attempt_id,
            confirm_mac,
            ack_mac,
            resume_binding_mac,
            ..
        } => {
            match coordinator.handle_resume_ack(
                &ctx.peer_id,
                &tls_binding,
                &attempt_id,
                &confirm_mac.0,
                &ack_mac.0,
                &resume_binding_mac.0,
            ) {
                Ok((reply, maybe_complete_peer)) => {
                    if let Some((paired_peer, paired_at)) = maybe_complete_peer {
                        let observed_addrs = connection.remote_addrs();
                        if coordinator
                            .register_paired_peer_with_addrs_blocking(
                                paired_peer.clone(),
                                paired_at,
                                observed_addrs,
                            )
                            .await
                            .is_err()
                        {
                            coordinator.mark_failed(
                                &attempt_id,
                                "failed to persist paired peer during resume".to_owned(),
                            );
                            let _ = write_pairing_message(
                                &mut stream.send,
                                &PairingWireMessage::Error {
                                    version: PAIRING_PROTOCOL_VERSION,
                                    code: WirePairingErrorCode::InvalidState,
                                },
                            )
                            .await;
                            let _ = finish_send(&mut stream.send).await;
                            return;
                        }
                        coordinator.mark_paired(&attempt_id, paired_peer);
                    }
                    let _ = write_pairing_message(&mut stream.send, &reply).await;
                    let _ = finish_send(&mut stream.send).await;
                }
                Err(code) => {
                    let _ = write_pairing_message(
                        &mut stream.send,
                        &PairingWireMessage::Error {
                            version: PAIRING_PROTOCOL_VERSION,
                            code,
                        },
                    )
                    .await;
                    let _ = finish_send(&mut stream.send).await;
                }
            }
        }
        _ => {
            let _ = write_pairing_message(
                &mut stream.send,
                &PairingWireMessage::Error {
                    version: PAIRING_PROTOCOL_VERSION,
                    code: WirePairingErrorCode::InvalidState,
                },
            )
            .await;
            let _ = finish_send(&mut stream.send).await;
        }
    }
}

impl<S, K, B> PairingCoordinator<S, K, B>
where
    S: IdentitySecretStore + 'static,
    K: IdentityKeyProvider + 'static,
    B: TrustStorageBackend + 'static,
{
    /// Runs the joiner's `PairHello` -> `PairChallenge` handshake over an authenticated
    /// `ingot/pair/1` connection and spawns the background confirmation/ack stream loop.
    pub(crate) async fn run_joiner_handshake(
        self: &Arc<Self>,
        invitation: &PairingInvitation,
        local_peer_id: PeerId,
        connection: Arc<dyn RemoteConnection>,
        cancel: CancelToken,
        on_done: Option<Box<dyn FnOnce() + Send>>,
    ) -> Result<PairingAttemptSnapshot, PairingError> {
        let actual_peer_id = connection.remote_peer_id().clone();
        if actual_peer_id != invitation.inviter_peer_id {
            connection.close(CLOSE_SESSION_RETIRED, b"wrong-inviter");
            return Err(PairingError::WrongPeer {
                expected: invitation.inviter_peer_id.clone(),
                actual: actual_peer_id,
            });
        }
        if local_peer_id == invitation.inviter_peer_id {
            return Err(PairingError::SelfPairingNotAllowed);
        }

        let tls_binding = export_pairing_channel_binding(connection.as_ref())?;
        let mut joiner_nonce = [0u8; 32];
        self.rng().fill_bytes(&mut joiner_nonce)?;

        let t_hello = compute_hello_transcript(&HelloTranscriptInputs {
            version: PAIRING_PROTOCOL_VERSION,
            invitation_id: &invitation.invitation_id,
            inviter_peer_id: &invitation.inviter_peer_id,
            joiner_peer_id: &local_peer_id,
            tls_binding: &tls_binding,
            joiner_nonce: &joiner_nonce,
        })?;
        let joiner_mac = compute_joiner_hello_mac(
            invitation.secret.as_bytes(),
            &invitation.invitation_id,
            &tls_binding,
            &t_hello,
        )?;

        let mut stream = connection.open_bi().await?;
        let hello = PairingWireMessage::Hello {
            version: PAIRING_PROTOCOL_VERSION,
            invitation_id: HexBytes16(invitation.invitation_id),
            joiner_nonce: HexBytes32(joiner_nonce),
            joiner_mac: HexBytes32(joiner_mac),
        };
        write_pairing_message(&mut stream.send, &hello).await?;

        let response = tokio::select! {
            biased;
            _ = cancel.cancelled() => return Err(PairingError::Cancelled),
            res = read_pairing_message(&mut stream.recv) => res?,
        };

        let (inviter_nonce, inviter_mac) = match response {
            PairingWireMessage::Challenge {
                inviter_nonce,
                inviter_mac,
                ..
            } => (inviter_nonce.0, inviter_mac.0),
            PairingWireMessage::Error { code, .. } => {
                return Err(map_wire_error(code));
            }
            _ => return Err(PairingError::ProtocolViolation("expected PairChallenge")),
        };

        let t_session = compute_session_transcript(&t_hello, &inviter_nonce);
        let keys = derive_session_keys(
            invitation.secret.as_bytes(),
            &invitation.invitation_id,
            &tls_binding,
            &joiner_nonce,
            &inviter_nonce,
            &t_session,
        )?;
        if keys
            .verify_inviter_challenge_mac(&t_session, &inviter_mac)
            .is_err()
        {
            let _ = write_pairing_message(
                &mut stream.send,
                &PairingWireMessage::Error {
                    version: PAIRING_PROTOCOL_VERSION,
                    code: WirePairingErrorCode::AuthenticationFailed,
                },
            )
            .await;
            let _ = finish_send(&mut stream.send).await;
            return Err(PairingError::AuthenticationFailed);
        }

        let (out_tx, out_rx) = mpsc::unbounded_channel();
        let snapshot =
            self.register_joiner_comparing(invitation, joiner_nonce, t_session, keys, out_tx)?;

        let coord = self.clone();
        let attempt_id = snapshot.attempt_id.clone();
        let inviter_peer_id = invitation.inviter_peer_id.clone();
        tokio::spawn(async move {
            drive_session_stream(
                coord,
                attempt_id,
                PairingRole::Joiner,
                inviter_peer_id,
                connection,
                cancel,
                stream,
                out_rx,
            )
            .await;
            if let Some(cleanup) = on_done {
                cleanup();
            }
        });

        Ok(snapshot)
    }

    /// Sends `PairResumeAck` over a fresh `ingot/pair/1` connection to idempotently complete
    /// a `PendingAck` pairing within its 2-minute deadline.
    pub(crate) async fn run_joiner_resume_ack(
        self: &Arc<Self>,
        attempt_id: &str,
        expected_peer_id: &PeerId,
        connection: Arc<dyn RemoteConnection>,
        resume_msg: PairingWireMessage,
    ) -> Result<PairingAttemptSnapshot, PairingError> {
        let actual_peer_id = connection.remote_peer_id().clone();
        if &actual_peer_id != expected_peer_id {
            connection.close(CLOSE_SESSION_RETIRED, b"wrong-peer");
            return Err(PairingError::WrongPeer {
                expected: expected_peer_id.clone(),
                actual: actual_peer_id,
            });
        }

        let mut stream = connection.open_bi().await?;
        write_pairing_message(&mut stream.send, &resume_msg).await?;
        finish_send(&mut stream.send).await?;

        match read_pairing_message(&mut stream.recv).await? {
            PairingWireMessage::Ack { ack_mac, .. } => {
                let mut observed_addrs = connection.remote_addrs();
                if observed_addrs.is_empty() {
                    observed_addrs = self.attempt_inviter_addrs(attempt_id);
                }
                self.finish_resumed_ack(attempt_id, &ack_mac.0, observed_addrs)
                    .await
            }
            PairingWireMessage::Error {
                code: WirePairingErrorCode::Expired,
                ..
            } => {
                self.clear_pending_pairing_blocking().await?;
                Err(PairingError::Expired)
            }
            PairingWireMessage::Error { code, .. } => Err(map_wire_error(code)),
            _ => Err(PairingError::ProtocolViolation("expected PairAck")),
        }
    }
}

#[allow(clippy::too_many_arguments)]
async fn drive_session_stream<S, K, B>(
    coordinator: Arc<PairingCoordinator<S, K, B>>,
    attempt_id: String,
    role: PairingRole,
    peer_id: PeerId,
    connection: Arc<dyn RemoteConnection>,
    cancel: CancelToken,
    mut stream: RemoteBiStream,
    mut out_rx: mpsc::UnboundedReceiver<PairingWireMessage>,
) where
    S: IdentitySecretStore + 'static,
    K: IdentityKeyProvider + 'static,
    B: TrustStorageBackend + 'static,
{
    loop {
        tokio::select! {
            biased;
            _ = cancel.cancelled() => {
                coordinator.on_stream_closed(&attempt_id);
                connection.close(CLOSE_SESSION_RETIRED, b"pairing-retired");
                return;
            }
            maybe_out = out_rx.recv() => {
                match maybe_out {
                    Some(msg) => {
                        let is_terminal_err = matches!(msg, PairingWireMessage::Error { .. });
                        if write_pairing_message(&mut stream.send, &msg).await.is_err() {
                            coordinator.on_stream_closed(&attempt_id);
                            return;
                        }
                        if is_terminal_err {
                            let _ = finish_send(&mut stream.send).await;
                            return;
                        }
                    }
                    None => {
                        return;
                    }
                }
            }
            incoming_res = read_bounded_frame_opt(&mut stream.recv, MAX_PAIRING_FRAME_BYTES) => {
                match incoming_res {
                    Ok(Some(bytes)) => {
                        let msg = match PairingWireMessage::decode(&bytes) {
                            Ok(msg) => msg,
                            Err(PairingError::UnsupportedProtocolVersion(_)) => {
                                let _ = write_pairing_message(
                                    &mut stream.send,
                                    &PairingWireMessage::Error {
                                        version: PAIRING_PROTOCOL_VERSION,
                                        code: WirePairingErrorCode::UnsupportedVersion,
                                    },
                                )
                                .await;
                                let _ = finish_send(&mut stream.send).await;
                                coordinator.on_stream_closed(&attempt_id);
                                return;
                            }
                            Err(_) => {
                                let _ = write_pairing_message(
                                    &mut stream.send,
                                    &PairingWireMessage::Error {
                                        version: PAIRING_PROTOCOL_VERSION,
                                        code: WirePairingErrorCode::InvalidMessage,
                                    },
                                )
                                .await;
                                let _ = finish_send(&mut stream.send).await;
                                coordinator.on_stream_closed(&attempt_id);
                                return;
                            }
                        };

                        match coordinator.handle_session_message(&attempt_id, &peer_id, msg) {
                            IncomingFrameReaction::Reject {
                                code,
                                clear_pending,
                                defer_terminal,
                            } => {
                                if clear_pending {
                                    let _ = coordinator.clear_pending_pairing_blocking().await;
                                    coordinator.finalize_cleared_attempt(&attempt_id, defer_terminal);
                                }
                                let _ = write_pairing_message(
                                    &mut stream.send,
                                    &PairingWireMessage::Error {
                                        version: PAIRING_PROTOCOL_VERSION,
                                        code,
                                    },
                                )
                                .await;
                                let _ = finish_send(&mut stream.send).await;
                                return;
                            }
                            IncomingFrameReaction::SendAndComplete {
                                messages,
                                complete_peer,
                                clear_pending,
                                defer_terminal,
                            } => {
                                if clear_pending {
                                    let _ = coordinator.clear_pending_pairing_blocking().await;
                                    coordinator.finalize_cleared_attempt(&attempt_id, defer_terminal);
                                }
                                for out_msg in messages {
                                    if write_pairing_message(&mut stream.send, &out_msg).await.is_err() {
                                        coordinator.on_stream_closed(&attempt_id);
                                        return;
                                    }
                                }
                                if let Some((paired_peer, paired_at)) = complete_peer {
                                    let mut observed_addrs = connection.remote_addrs();
                                    if observed_addrs.is_empty() && role == PairingRole::Joiner {
                                        observed_addrs =
                                            coordinator.attempt_inviter_addrs(&attempt_id);
                                    }
                                    match coordinator
                                        .register_paired_peer_with_addrs_blocking(
                                            paired_peer.clone(),
                                            paired_at,
                                            observed_addrs,
                                        )
                                        .await
                                    {
                                        Ok(()) => {
                                            coordinator.mark_paired(&attempt_id, paired_peer);
                                        }
                                        Err(err) => {
                                            coordinator.mark_failed(
                                                &attempt_id,
                                                format!("failed to persist paired peer: {err}"),
                                            );
                                            return;
                                        }
                                    }
                                    if role == PairingRole::Joiner {
                                        let _ = finish_send(&mut stream.send).await;
                                        return;
                                    }
                                }
                            }
                        }
                    }
                    Ok(None) | Err(_) => {
                        coordinator.on_stream_closed(&attempt_id);
                        return;
                    }
                }
            }
        }
    }
}

async fn finish_send(send: &mut Box<dyn RemoteSendStream>) -> Result<(), PairingError> {
    let _ = send.finish();
    let _ = send.shutdown().await;
    Ok(())
}

pub(crate) fn map_wire_error(code: WirePairingErrorCode) -> PairingError {
    match code {
        WirePairingErrorCode::UnsupportedVersion => PairingError::UnsupportedProtocolVersion(0),
        WirePairingErrorCode::RateLimited => PairingError::RateLimited { retry_after_ms: 0 },
        WirePairingErrorCode::AuthenticationFailed => PairingError::AuthenticationFailed,
        WirePairingErrorCode::AlreadyReserved => PairingError::AlreadyReserved,
        WirePairingErrorCode::Expired => PairingError::Expired,
        WirePairingErrorCode::SasMismatch => PairingError::SasMismatch,
        WirePairingErrorCode::Cancelled => PairingError::Cancelled,
        other => PairingError::PeerRejected(other),
    }
}
