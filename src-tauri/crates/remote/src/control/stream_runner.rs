use std::sync::Arc;
use std::time::Duration;

use tokio::io::AsyncWriteExt;
use tokio::sync::watch;

use super::handler::{
    authorize_server_action, ensure_server_visible, load_verified_policy, map_host_read_error,
    ControlPolicySource, DispatchFailure,
};
use super::hub::{HostStreamHub, LogDrainItem, PeerSubscriptionLease};
use super::stream_wire::{
    StreamClientAction, StreamClientControl, StreamEvent, StreamFrameEnvelope,
    SubscriptionBaseline, SubscriptionId,
};
use super::wire::{
    sanitize_server_display_name, ControlRequestEnvelope, ControlResponse, ControlResponseEnvelope,
    RemoteWireError, RequestId, ServerSummary,
};
use super::{HostCatalogSource, HostReadError};
use crate::action::{ActionCategory, SupportedActions};
use crate::ids::{PeerId, ServerId};
use crate::manager::{CancelToken, CLOSE_HOST_DISABLED, CLOSE_INVALID_FRAMING};
use crate::protocol::{read_bounded_frame_opt, write_bounded_frame, FrameError, MAX_FRAME_BYTES};
use crate::transport::{RemoteBiStream, RemoteConnection};

pub(super) struct StreamDispatchContext<'a> {
    pub(super) stream: RemoteBiStream,
    pub(super) peer_id: &'a PeerId,
    pub(super) request_id: RequestId,
    pub(super) session_cancel: CancelToken,
    pub(super) conn_cancel: CancelToken,
    pub(super) connection: Arc<dyn RemoteConnection>,
    pub(super) policy_source: Arc<dyn ControlPolicySource>,
    pub(super) host_enabled: Arc<dyn Fn() -> bool + Send + Sync>,
    pub(super) catalog: Arc<dyn HostCatalogSource>,
    pub(super) stream_hub: Arc<HostStreamHub>,
}

pub(super) async fn run_status_subscription(
    mut ctx: StreamDispatchContext<'_>,
    server_id: ServerId,
) {
    let deadline = Duration::from_millis(super::wire::DEFAULT_CONTROL_DEADLINE_MS);
    let setup = tokio::time::timeout(deadline, async {
        if !(ctx.host_enabled)() {
            return Err(DispatchFailure::CloseSession(
                RemoteWireError::Denied,
                CLOSE_HOST_DISABLED,
                b"host-disabled",
            ));
        }
        let initial_policy = load_verified_policy(ctx.policy_source.as_ref(), ctx.peer_id).await?;
        ensure_server_visible(&initial_policy.policy, ctx.peer_id, &server_id)?;

        let lease = ctx
            .stream_hub
            .acquire_peer_slot(ctx.peer_id)
            .map_err(DispatchFailure::Wire)?;

        // Establish cursor BEFORE reading the baseline snapshot so zero transitions are lost.
        let (handle, baseline_cursor) = ctx
            .stream_hub
            .register_status_subscription(&server_id)
            .map_err(DispatchFailure::Wire)?;

        let record = ctx
            .catalog
            .get_server_summary(&server_id)
            .await
            .map_err(|err| DispatchFailure::Wire(map_host_read_error(err)))?;

        if !(ctx.host_enabled)() {
            return Err(DispatchFailure::CloseSession(
                RemoteWireError::Denied,
                CLOSE_HOST_DISABLED,
                b"host-disabled",
            ));
        }
        let current_policy = load_verified_policy(ctx.policy_source.as_ref(), ctx.peer_id).await?;
        let effective_grant = authorize_server_action(
            &current_policy.policy,
            ctx.peer_id,
            &server_id,
            ActionCategory::ViewStatus,
            &record.supported_actions,
        )?;

        let summary = ServerSummary {
            server_id: record.server_id,
            display_name: sanitize_server_display_name(&record.display_name),
            lifecycle_state: record.lifecycle_state,
            effective_grant,
            supported_actions: record.supported_actions.clone(),
        };

        Ok((
            lease,
            handle,
            baseline_cursor,
            summary,
            record.supported_actions,
        ))
    })
    .await;

    let (lease, handle, baseline_cursor, summary, supported) = match setup {
        Ok(Ok(parts)) => parts,
        Ok(Err(failure)) => {
            send_setup_failure(&mut ctx.stream, &ctx.connection, ctx.request_id, failure).await;
            return;
        }
        Err(_) => {
            let reply =
                ControlResponseEnvelope::err(Some(ctx.request_id), RemoteWireError::Timeout);
            let _ = send_unary_reply(&mut ctx.stream, &reply).await;
            return;
        }
    };

    let sub_id = lease.subscription_id().clone();
    let accepted = ControlResponseEnvelope::ok(
        ctx.request_id,
        ControlResponse::SubscriptionAccepted {
            subscription_id: sub_id.clone(),
            baseline_cursor,
            baseline: SubscriptionBaseline::Status { summary },
        },
    );
    if send_stream_frame_bytes(&mut ctx.stream, &accepted.encode())
        .await
        .is_err()
    {
        return;
    }

    let mut policy_rx = ctx.policy_source.subscribe_policy_changes();
    let mut seq = 1u64;
    let write_timeout = ctx.stream_hub.config().write_stall_timeout;

    loop {
        let buffered = handle.drain_after_cursor(baseline_cursor);
        for (lifecycle_state, coalesced) in buffered {
            if let Err(failure) = ensure_authorized_for_frame(
                &mut policy_rx,
                ctx.host_enabled.as_ref(),
                ctx.policy_source.as_ref(),
                ctx.peer_id,
                &server_id,
                ActionCategory::ViewStatus,
                &supported,
            )
            .await
            {
                terminate_stream_with_failure(
                    &mut ctx.stream,
                    &ctx.connection,
                    &sub_id,
                    seq,
                    failure,
                )
                .await;
                return;
            }
            let frame = StreamFrameEnvelope::new(
                sub_id.clone(),
                seq,
                StreamEvent::StatusChanged {
                    lifecycle_state,
                    coalesced,
                },
            );
            seq = seq.saturating_add(1);
            if send_stream_envelope(&mut ctx.stream, &frame, write_timeout)
                .await
                .is_err()
            {
                return;
            }
        }

        if wait_next_stream_event(
            &mut ctx.stream,
            &ctx.connection,
            &ctx.session_cancel,
            &ctx.conn_cancel,
            &lease,
            &mut policy_rx,
            handle.notified(),
        )
        .await
        .is_break()
        {
            let _ = send_closed_ok(&mut ctx.stream, &sub_id, seq, None).await;
            return;
        }

        if let Err(failure) = recheck_stream_auth(
            &mut policy_rx,
            ctx.host_enabled.as_ref(),
            ctx.policy_source.as_ref(),
            ctx.peer_id,
            &server_id,
            ActionCategory::ViewStatus,
            &supported,
        )
        .await
        {
            terminate_stream_with_failure(&mut ctx.stream, &ctx.connection, &sub_id, seq, failure)
                .await;
            return;
        }
    }
}

pub(super) async fn run_metrics_subscription(
    mut ctx: StreamDispatchContext<'_>,
    server_id: ServerId,
) {
    let deadline = Duration::from_millis(super::wire::DEFAULT_CONTROL_DEADLINE_MS);
    let setup = tokio::time::timeout(deadline, async {
        if !(ctx.host_enabled)() {
            return Err(DispatchFailure::CloseSession(
                RemoteWireError::Denied,
                CLOSE_HOST_DISABLED,
                b"host-disabled",
            ));
        }
        let initial_policy = load_verified_policy(ctx.policy_source.as_ref(), ctx.peer_id).await?;
        ensure_server_visible(&initial_policy.policy, ctx.peer_id, &server_id)?;

        let lease = ctx
            .stream_hub
            .acquire_peer_slot(ctx.peer_id)
            .map_err(DispatchFailure::Wire)?;

        let record = ctx
            .catalog
            .get_server_summary(&server_id)
            .await
            .map_err(|err| DispatchFailure::Wire(map_host_read_error(err)))?;

        if !(ctx.host_enabled)() {
            return Err(DispatchFailure::CloseSession(
                RemoteWireError::Denied,
                CLOSE_HOST_DISABLED,
                b"host-disabled",
            ));
        }
        let current_policy = load_verified_policy(ctx.policy_source.as_ref(), ctx.peer_id).await?;
        let effective_grant = authorize_server_action(
            &current_policy.policy,
            ctx.peer_id,
            &server_id,
            ActionCategory::SubscribeMetrics,
            &record.supported_actions,
        )?;

        // Establish cursor and register shared metrics sampler BEFORE reading baseline metrics.
        let (handle, baseline_cursor) = ctx
            .stream_hub
            .register_metrics_subscription(&server_id, ctx.catalog.clone())
            .map_err(DispatchFailure::Wire)?;

        let initial_metrics = match ctx.catalog.get_server_metrics(&server_id).await {
            Ok(metrics) => {
                metrics
                    .validate()
                    .map_err(|_| DispatchFailure::Wire(RemoteWireError::Unavailable))?;
                Some(metrics)
            }
            Err(HostReadError::Unavailable | HostReadError::NotFound) => None,
            Err(other) => return Err(DispatchFailure::Wire(map_host_read_error(other))),
        };

        if !(ctx.host_enabled)() {
            return Err(DispatchFailure::CloseSession(
                RemoteWireError::Denied,
                CLOSE_HOST_DISABLED,
                b"host-disabled",
            ));
        }
        let after_metrics_policy =
            load_verified_policy(ctx.policy_source.as_ref(), ctx.peer_id).await?;
        authorize_server_action(
            &after_metrics_policy.policy,
            ctx.peer_id,
            &server_id,
            ActionCategory::SubscribeMetrics,
            &record.supported_actions,
        )?;

        let summary = ServerSummary {
            server_id: record.server_id,
            display_name: sanitize_server_display_name(&record.display_name),
            lifecycle_state: record.lifecycle_state,
            effective_grant,
            supported_actions: record.supported_actions.clone(),
        };

        Ok((
            lease,
            handle,
            baseline_cursor,
            summary,
            initial_metrics,
            record.supported_actions,
        ))
    })
    .await;

    let (lease, handle, baseline_cursor, summary, initial_metrics, supported) = match setup {
        Ok(Ok(parts)) => parts,
        Ok(Err(failure)) => {
            send_setup_failure(&mut ctx.stream, &ctx.connection, ctx.request_id, failure).await;
            return;
        }
        Err(_) => {
            let reply =
                ControlResponseEnvelope::err(Some(ctx.request_id), RemoteWireError::Timeout);
            let _ = send_unary_reply(&mut ctx.stream, &reply).await;
            return;
        }
    };

    let sub_id = lease.subscription_id().clone();
    let accepted = ControlResponseEnvelope::ok(
        ctx.request_id,
        ControlResponse::SubscriptionAccepted {
            subscription_id: sub_id.clone(),
            baseline_cursor,
            baseline: SubscriptionBaseline::Metrics {
                summary,
                metrics: initial_metrics,
            },
        },
    );
    if send_stream_frame_bytes(&mut ctx.stream, &accepted.encode())
        .await
        .is_err()
    {
        return;
    }

    let mut policy_rx = ctx.policy_source.subscribe_policy_changes();
    let mut seq = 1u64;
    let write_timeout = ctx.stream_hub.config().write_stall_timeout;

    loop {
        if let Some((metrics, coalesced)) = handle.take_after_cursor(baseline_cursor) {
            if let Err(failure) = ensure_authorized_for_frame(
                &mut policy_rx,
                ctx.host_enabled.as_ref(),
                ctx.policy_source.as_ref(),
                ctx.peer_id,
                &server_id,
                ActionCategory::SubscribeMetrics,
                &supported,
            )
            .await
            {
                terminate_stream_with_failure(
                    &mut ctx.stream,
                    &ctx.connection,
                    &sub_id,
                    seq,
                    failure,
                )
                .await;
                return;
            }
            let frame = StreamFrameEnvelope::new(
                sub_id.clone(),
                seq,
                StreamEvent::MetricsSample { metrics, coalesced },
            );
            seq = seq.saturating_add(1);
            if send_stream_envelope(&mut ctx.stream, &frame, write_timeout)
                .await
                .is_err()
            {
                return;
            }
        }

        if wait_next_stream_event(
            &mut ctx.stream,
            &ctx.connection,
            &ctx.session_cancel,
            &ctx.conn_cancel,
            &lease,
            &mut policy_rx,
            handle.notified(),
        )
        .await
        .is_break()
        {
            let _ = send_closed_ok(&mut ctx.stream, &sub_id, seq, None).await;
            return;
        }

        if let Err(failure) = recheck_stream_auth(
            &mut policy_rx,
            ctx.host_enabled.as_ref(),
            ctx.policy_source.as_ref(),
            ctx.peer_id,
            &server_id,
            ActionCategory::SubscribeMetrics,
            &supported,
        )
        .await
        {
            terminate_stream_with_failure(&mut ctx.stream, &ctx.connection, &sub_id, seq, failure)
                .await;
            return;
        }
    }
}

pub(super) async fn run_logs_subscription(mut ctx: StreamDispatchContext<'_>, server_id: ServerId) {
    let deadline = Duration::from_millis(super::wire::DEFAULT_CONTROL_DEADLINE_MS);
    let setup = tokio::time::timeout(deadline, async {
        if !(ctx.host_enabled)() {
            return Err(DispatchFailure::CloseSession(
                RemoteWireError::Denied,
                CLOSE_HOST_DISABLED,
                b"host-disabled",
            ));
        }
        let initial_policy = load_verified_policy(ctx.policy_source.as_ref(), ctx.peer_id).await?;
        ensure_server_visible(&initial_policy.policy, ctx.peer_id, &server_id)?;

        let record = ctx
            .catalog
            .get_server_summary(&server_id)
            .await
            .map_err(|err| DispatchFailure::Wire(map_host_read_error(err)))?;

        if !(ctx.host_enabled)() {
            return Err(DispatchFailure::CloseSession(
                RemoteWireError::Denied,
                CLOSE_HOST_DISABLED,
                b"host-disabled",
            ));
        }
        let current_policy = load_verified_policy(ctx.policy_source.as_ref(), ctx.peer_id).await?;
        authorize_server_action(
            &current_policy.policy,
            ctx.peer_id,
            &server_id,
            ActionCategory::SubscribeLogs,
            &record.supported_actions,
        )?;

        let lease = ctx
            .stream_hub
            .acquire_peer_slot(ctx.peer_id)
            .map_err(DispatchFailure::Wire)?;
        let (handle, baseline_cursor) = ctx
            .stream_hub
            .register_log_subscription(&server_id)
            .map_err(DispatchFailure::Wire)?;

        Ok((lease, handle, baseline_cursor, record.supported_actions))
    })
    .await;

    let (lease, handle, baseline_cursor, supported) = match setup {
        Ok(Ok(parts)) => parts,
        Ok(Err(failure)) => {
            send_setup_failure(&mut ctx.stream, &ctx.connection, ctx.request_id, failure).await;
            return;
        }
        Err(_) => {
            let reply =
                ControlResponseEnvelope::err(Some(ctx.request_id), RemoteWireError::Timeout);
            let _ = send_unary_reply(&mut ctx.stream, &reply).await;
            return;
        }
    };

    let sub_id = lease.subscription_id().clone();
    let accepted = ControlResponseEnvelope::ok(
        ctx.request_id,
        ControlResponse::SubscriptionAccepted {
            subscription_id: sub_id.clone(),
            baseline_cursor,
            baseline: SubscriptionBaseline::Logs,
        },
    );
    if send_stream_frame_bytes(&mut ctx.stream, &accepted.encode())
        .await
        .is_err()
    {
        return;
    }

    let mut policy_rx = ctx.policy_source.subscribe_policy_changes();
    let mut seq = 1u64;
    let write_timeout = ctx.stream_hub.config().write_stall_timeout;

    loop {
        while let Some(item) = handle.drain_next() {
            if let Err(failure) = ensure_authorized_for_frame(
                &mut policy_rx,
                ctx.host_enabled.as_ref(),
                ctx.policy_source.as_ref(),
                ctx.peer_id,
                &server_id,
                ActionCategory::SubscribeLogs,
                &supported,
            )
            .await
            {
                terminate_stream_with_failure(
                    &mut ctx.stream,
                    &ctx.connection,
                    &sub_id,
                    seq,
                    failure,
                )
                .await;
                return;
            }

            let event = match item {
                LogDrainItem::Gap { dropped_count } => StreamEvent::LogGap { dropped_count },
                LogDrainItem::Line(line) => StreamEvent::LogLine {
                    severity: line.severity,
                    text: line.text,
                    truncated: line.truncated,
                },
                LogDrainItem::SlowConsumerDisconnected => {
                    let _ =
                        send_closed_ok(&mut ctx.stream, &sub_id, seq, Some(RemoteWireError::Busy))
                            .await;
                    return;
                }
            };

            let frame = StreamFrameEnvelope::new(sub_id.clone(), seq, event);
            seq = seq.saturating_add(1);
            if send_stream_envelope(&mut ctx.stream, &frame, write_timeout)
                .await
                .is_err()
            {
                return;
            }
        }

        if wait_next_stream_event(
            &mut ctx.stream,
            &ctx.connection,
            &ctx.session_cancel,
            &ctx.conn_cancel,
            &lease,
            &mut policy_rx,
            handle.notified(),
        )
        .await
        .is_break()
        {
            let _ = send_closed_ok(&mut ctx.stream, &sub_id, seq, None).await;
            return;
        }

        if let Err(failure) = recheck_stream_auth(
            &mut policy_rx,
            ctx.host_enabled.as_ref(),
            ctx.policy_source.as_ref(),
            ctx.peer_id,
            &server_id,
            ActionCategory::SubscribeLogs,
            &supported,
        )
        .await
        {
            terminate_stream_with_failure(&mut ctx.stream, &ctx.connection, &sub_id, seq, failure)
                .await;
            return;
        }
    }
}

enum WaitStep {
    Continue,
    Break,
}

impl WaitStep {
    fn is_break(&self) -> bool {
        matches!(self, Self::Break)
    }
}

async fn wait_next_stream_event<F>(
    stream: &mut RemoteBiStream,
    connection: &Arc<dyn RemoteConnection>,
    session_cancel: &CancelToken,
    conn_cancel: &CancelToken,
    lease: &PeerSubscriptionLease,
    policy_rx: &mut Option<watch::Receiver<u64>>,
    notified: F,
) -> WaitStep
where
    F: std::future::Future<Output = ()> + Send,
{
    tokio::select! {
        biased;
        _ = session_cancel.cancelled() => WaitStep::Break,
        _ = conn_cancel.cancelled() => WaitStep::Break,
        _ = lease.cancel_token().cancelled() => WaitStep::Break,
        _ = wait_policy_change(policy_rx) => WaitStep::Continue,
        _ = notified => WaitStep::Continue,
        client_ctrl = read_bounded_frame_opt(&mut stream.recv, MAX_FRAME_BYTES) => {
            match client_ctrl {
                Ok(Some(bytes)) => {
                    match StreamClientControl::decode(&bytes) {
                        Ok(ctrl) if ctrl.action == StreamClientAction::Unsubscribe => WaitStep::Break,
                        _ => {
                            connection.close(CLOSE_INVALID_FRAMING, b"invalid-stream-control");
                            WaitStep::Break
                        }
                    }
                }
                Ok(None) | Err(FrameError::UnexpectedEof | FrameError::Io(_)) => WaitStep::Break,
                Err(_) => {
                    connection.close(CLOSE_INVALID_FRAMING, b"invalid-stream-control");
                    WaitStep::Break
                }
            }
        }
    }
}

async fn wait_policy_change(policy_rx: &mut Option<watch::Receiver<u64>>) {
    match policy_rx {
        Some(rx) => {
            if rx.changed().await.is_err() {
                std::future::pending::<()>().await;
            }
        }
        None => std::future::pending::<()>().await,
    }
}

async fn ensure_authorized_for_frame(
    policy_rx: &mut Option<watch::Receiver<u64>>,
    host_enabled: &(dyn Fn() -> bool + Send + Sync),
    policy_source: &dyn ControlPolicySource,
    peer_id: &PeerId,
    server_id: &ServerId,
    action: ActionCategory,
    supported: &SupportedActions,
) -> Result<(), DispatchFailure> {
    let needs_check = match policy_rx {
        Some(rx) => rx.has_changed().unwrap_or(true),
        None => true,
    };
    if !needs_check && host_enabled() {
        return Ok(());
    }
    recheck_stream_auth(
        policy_rx,
        host_enabled,
        policy_source,
        peer_id,
        server_id,
        action,
        supported,
    )
    .await
}

async fn recheck_stream_auth(
    policy_rx: &mut Option<watch::Receiver<u64>>,
    host_enabled: &(dyn Fn() -> bool + Send + Sync),
    policy_source: &dyn ControlPolicySource,
    peer_id: &PeerId,
    server_id: &ServerId,
    action: ActionCategory,
    supported: &SupportedActions,
) -> Result<(), DispatchFailure> {
    if let Some(rx) = policy_rx.as_mut() {
        let _ = rx.borrow_and_update();
    }
    if !host_enabled() {
        return Err(DispatchFailure::CloseSession(
            RemoteWireError::Denied,
            CLOSE_HOST_DISABLED,
            b"host-disabled",
        ));
    }
    let snap = load_verified_policy(policy_source, peer_id).await?;
    authorize_server_action(&snap.policy, peer_id, server_id, action, supported)?;
    Ok(())
}

async fn send_setup_failure(
    stream: &mut RemoteBiStream,
    connection: &Arc<dyn RemoteConnection>,
    request_id: RequestId,
    failure: DispatchFailure,
) {
    match failure {
        DispatchFailure::Wire(err) => {
            let reply = ControlResponseEnvelope::err(Some(request_id), err);
            let _ = send_unary_reply(stream, &reply).await;
        }
        DispatchFailure::CloseSession(err, code, reason) => {
            let reply = ControlResponseEnvelope::err(Some(request_id), err);
            let _ = send_unary_reply(stream, &reply).await;
            connection.close(code, reason);
        }
    }
}

async fn terminate_stream_with_failure(
    stream: &mut RemoteBiStream,
    connection: &Arc<dyn RemoteConnection>,
    sub_id: &SubscriptionId,
    seq: u64,
    failure: DispatchFailure,
) {
    match failure {
        DispatchFailure::Wire(err) => {
            let _ = send_closed_ok(stream, sub_id, seq, Some(err)).await;
        }
        DispatchFailure::CloseSession(err, code, reason) => {
            let _ = send_closed_ok(stream, sub_id, seq, Some(err)).await;
            connection.close(code, reason);
        }
    }
}

async fn send_closed_ok(
    stream: &mut RemoteBiStream,
    sub_id: &SubscriptionId,
    seq: u64,
    error: Option<RemoteWireError>,
) -> Result<(), ()> {
    let frame = StreamFrameEnvelope::new(sub_id.clone(), seq, StreamEvent::Closed { error });
    if let Ok(bytes) = frame.encode() {
        let _ = tokio::time::timeout(
            Duration::from_millis(500),
            write_bounded_frame(&mut stream.send, &bytes, MAX_FRAME_BYTES),
        )
        .await;
    }
    let _ = stream.send.finish();
    let _ = stream.send.shutdown().await;
    Ok(())
}

async fn send_stream_envelope(
    stream: &mut RemoteBiStream,
    frame: &StreamFrameEnvelope,
    timeout: Duration,
) -> Result<(), ()> {
    let encoded = frame.encode().map_err(|_| ())?;
    tokio::time::timeout(
        timeout,
        write_bounded_frame(&mut stream.send, &encoded, MAX_FRAME_BYTES),
    )
    .await
    .map_err(|_| ())?
    .map_err(|_| ())
}

async fn send_stream_frame_bytes(
    stream: &mut RemoteBiStream,
    encoded: &Result<Vec<u8>, RemoteWireError>,
) -> Result<(), ()> {
    let bytes = encoded.as_ref().map_err(|_| ())?;
    write_bounded_frame(&mut stream.send, bytes, MAX_FRAME_BYTES)
        .await
        .map_err(|_| ())
}

async fn send_unary_reply(
    stream: &mut RemoteBiStream,
    response: &ControlResponseEnvelope,
) -> Result<(), ()> {
    let encoded = match response.encode() {
        Ok(bytes) => bytes,
        Err(_) => {
            let fallback = ControlResponseEnvelope::err(
                response.request_id.clone(),
                RemoteWireError::InvalidInput,
            );
            fallback.encode().map_err(|_| ())?
        }
    };
    write_bounded_frame(&mut stream.send, &encoded, MAX_FRAME_BYTES)
        .await
        .map_err(|_| ())?;
    let _ = stream.send.finish();
    let _ = stream.send.shutdown().await;
    Ok(())
}

/// Ensures `ControlRequestEnvelope` remains referenced cleanly across module split.
#[allow(dead_code)]
fn _keep_envelope_type(_: &ControlRequestEnvelope) {}
