use std::future::Future;
use std::pin::Pin;
use std::sync::Arc;
use std::time::Duration;

use tokio::io::AsyncWriteExt;
use tokio::sync::{watch, Semaphore};

use super::hub::HostStreamHub;
use super::stream_runner::{
    run_logs_subscription, run_metrics_subscription, run_status_subscription, StreamDispatchContext,
};
use super::wire::{
    sanitize_server_display_name, ControlCapability, ControlRequest, ControlRequestEnvelope,
    ControlResponse, ControlResponseEnvelope, RemoteWireError, RequestId, ServerSummary,
    CONTROL_PROTOCOL_VERSION, DEFAULT_CATALOG_PAGE_LIMIT,
};
use super::{HostCatalogSource, HostOperationService, HostReadError};
use crate::action::ActionCategory;
use crate::identity::{IdentityKeyProvider, IdentitySecretStore};
use crate::ids::{PeerId, ServerId};
use crate::manager::{
    CancelToken, ControlChannelHandler, SessionContext, CLOSE_HOST_DISABLED, CLOSE_INVALID_FRAMING,
    CLOSE_SESSION_RETIRED,
};
use crate::operations::{OperationError, SubmitOperationRequest};
use crate::policy::{authorize, AuthorizationRequest, Decision, DenyReason, TrustPolicy};
use crate::protocol::{read_bounded_frame, write_bounded_frame, FrameError, MAX_FRAME_BYTES};
use crate::transport::{BoxFuture, RemoteBiStream, RemoteConnection};
use crate::trust_store::{
    GrantRevision, RemoteTrustCoordinator, TrustStorageBackend, TrustStoreError,
};

const MAX_CONCURRENT_CONTROL_STREAMS: usize = 16;
const STREAM_READ_TIMEOUT: Duration = Duration::from_secs(10);

/// Snapshot of recovered host trust policy and its monotonic revision.
#[derive(Debug, Clone)]
pub struct ControlPolicySnapshot {
    pub policy: TrustPolicy,
    pub grant_revision: GrantRevision,
}

/// Typed policy load error returned by [`ControlPolicySource`].
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ControlPolicyError {
    InboundHalted,
    StorageFailure,
}

/// Source of recovered host trust policy evaluated on each control request.
pub trait ControlPolicySource: Send + Sync {
    fn load_policy_snapshot(
        &self,
    ) -> BoxFuture<'_, Result<ControlPolicySnapshot, ControlPolicyError>>;

    fn subscribe_policy_changes(&self) -> Option<watch::Receiver<u64>> {
        None
    }
}

/// [`ControlPolicySource`] adapter backed by [`RemoteTrustCoordinator`].
pub struct CoordinatorPolicySource<S, K, B>(pub Arc<RemoteTrustCoordinator<S, K, B>>);

impl<S, K, B> ControlPolicySource for CoordinatorPolicySource<S, K, B>
where
    S: IdentitySecretStore + 'static,
    K: IdentityKeyProvider + 'static,
    B: TrustStorageBackend + 'static,
{
    fn load_policy_snapshot(
        &self,
    ) -> BoxFuture<'_, Result<ControlPolicySnapshot, ControlPolicyError>> {
        let coordinator = self.0.clone();
        Box::pin(async move {
            let outcome = tokio::task::spawn_blocking(move || coordinator.trust_store().load())
                .await
                .map_err(|_| ControlPolicyError::StorageFailure)?;
            match outcome {
                Ok(loaded) => Ok(ControlPolicySnapshot {
                    policy: loaded.state.to_trust_policy(),
                    grant_revision: loaded.state.grant_revision,
                }),
                Err(TrustStoreError::InboundAccessHalted) => Err(ControlPolicyError::InboundHalted),
                Err(_) => Err(ControlPolicyError::StorageFailure),
            }
        })
    }

    fn subscribe_policy_changes(&self) -> Option<watch::Receiver<u64>> {
        Some(self.0.trust_store().subscribe_policy_changes())
    }
}

/// [`ControlChannelHandler`] implementing `ingot/remote/1` catalog, metrics, bounded
/// streaming, and host-owned remote mutations.
pub struct HostControlChannelHandler {
    policy_source: Arc<dyn ControlPolicySource>,
    host_enabled: Arc<dyn Fn() -> bool + Send + Sync>,
    catalog: Arc<dyn HostCatalogSource>,
    stream_hub: Arc<HostStreamHub>,
    operations: Option<Arc<dyn HostOperationService>>,
}

impl HostControlChannelHandler {
    pub fn new(
        policy_source: Arc<dyn ControlPolicySource>,
        host_enabled: Arc<dyn Fn() -> bool + Send + Sync>,
        catalog: Arc<dyn HostCatalogSource>,
    ) -> Self {
        Self::with_stream_hub(
            policy_source,
            host_enabled,
            catalog,
            Arc::new(HostStreamHub::new()),
        )
    }

    pub fn with_stream_hub(
        policy_source: Arc<dyn ControlPolicySource>,
        host_enabled: Arc<dyn Fn() -> bool + Send + Sync>,
        catalog: Arc<dyn HostCatalogSource>,
        stream_hub: Arc<HostStreamHub>,
    ) -> Self {
        Self {
            policy_source,
            host_enabled,
            catalog,
            stream_hub,
            operations: None,
        }
    }

    pub fn with_operations(
        policy_source: Arc<dyn ControlPolicySource>,
        host_enabled: Arc<dyn Fn() -> bool + Send + Sync>,
        catalog: Arc<dyn HostCatalogSource>,
        stream_hub: Arc<HostStreamHub>,
        operations: Arc<dyn HostOperationService>,
    ) -> Self {
        Self {
            policy_source,
            host_enabled,
            catalog,
            stream_hub,
            operations: Some(operations),
        }
    }

    pub fn stream_hub(&self) -> &Arc<HostStreamHub> {
        &self.stream_hub
    }
}

impl ControlChannelHandler for HostControlChannelHandler {
    fn handle_connection(
        &self,
        ctx: SessionContext,
        connection: Arc<dyn RemoteConnection>,
    ) -> Pin<Box<dyn Future<Output = ()> + Send>> {
        let policy_source = self.policy_source.clone();
        let host_enabled = self.host_enabled.clone();
        let catalog = self.catalog.clone();
        let stream_hub = self.stream_hub.clone();
        let operations = self.operations.clone();
        Box::pin(async move {
            drive_control_connection(
                ctx,
                connection,
                policy_source,
                host_enabled,
                catalog,
                stream_hub,
                operations,
            )
            .await;
        })
    }
}

async fn drive_control_connection(
    ctx: SessionContext,
    connection: Arc<dyn RemoteConnection>,
    policy_source: Arc<dyn ControlPolicySource>,
    host_enabled: Arc<dyn Fn() -> bool + Send + Sync>,
    catalog: Arc<dyn HostCatalogSource>,
    stream_hub: Arc<HostStreamHub>,
    operations: Option<Arc<dyn HostOperationService>>,
) {
    let stream_permits = Arc::new(Semaphore::new(MAX_CONCURRENT_CONTROL_STREAMS));
    let conn_cancel = CancelToken::new();

    loop {
        let permit = tokio::select! {
            biased;
            _ = ctx.cancel.cancelled() => {
                conn_cancel.cancel();
                connection.close(CLOSE_SESSION_RETIRED, b"session-retired");
                return;
            }
            res = stream_permits.clone().acquire_owned() => match res {
                Ok(permit) => permit,
                Err(_) => {
                    conn_cancel.cancel();
                    return;
                }
            }
        };

        let stream = tokio::select! {
            biased;
            _ = ctx.cancel.cancelled() => {
                conn_cancel.cancel();
                connection.close(CLOSE_SESSION_RETIRED, b"session-retired");
                return;
            }
            _ = connection.closed() => {
                conn_cancel.cancel();
                return;
            }
            res = connection.accept_bi() => match res {
                Ok(stream) => stream,
                Err(_) => {
                    conn_cancel.cancel();
                    return;
                }
            }
        };

        let peer_id = ctx.peer_id.clone();
        let session_cancel = ctx.cancel.clone();
        let local_cancel = conn_cancel.clone();
        let connection = connection.clone();
        let policy_source = policy_source.clone();
        let host_enabled = host_enabled.clone();
        let catalog = catalog.clone();
        let stream_hub = stream_hub.clone();
        let operations = operations.clone();

        tokio::spawn(async move {
            let _permit = permit;
            handle_control_stream(
                stream,
                peer_id,
                session_cancel,
                local_cancel,
                connection,
                policy_source,
                host_enabled,
                catalog,
                stream_hub,
                operations,
            )
            .await;
        });
    }
}

#[allow(clippy::too_many_arguments)]
async fn handle_control_stream(
    mut stream: RemoteBiStream,
    peer_id: PeerId,
    session_cancel: CancelToken,
    conn_cancel: CancelToken,
    connection: Arc<dyn RemoteConnection>,
    policy_source: Arc<dyn ControlPolicySource>,
    host_enabled: Arc<dyn Fn() -> bool + Send + Sync>,
    catalog: Arc<dyn HostCatalogSource>,
    stream_hub: Arc<HostStreamHub>,
    operations: Option<Arc<dyn HostOperationService>>,
) {
    let frame_bytes = tokio::select! {
        biased;
        _ = session_cancel.cancelled() => return,
        _ = conn_cancel.cancelled() => return,
        res = tokio::time::timeout(STREAM_READ_TIMEOUT, read_bounded_frame(&mut stream.recv, MAX_FRAME_BYTES)) => {
            match res {
                Ok(Ok(bytes)) => bytes,
                Ok(Err(
                    FrameError::FrameTooLarge { .. }
                    | FrameError::EmptyFrame
                    | FrameError::TruncatedHeader { .. }
                    | FrameError::TruncatedPayload,
                )) => {
                    connection.close(CLOSE_INVALID_FRAMING, b"invalid-framing");
                    return;
                }
                Ok(Err(FrameError::UnexpectedEof | FrameError::Io(_))) => return,
                Err(_) => {
                    let reply = ControlResponseEnvelope::err(None, RemoteWireError::Timeout);
                    let _ = send_response_and_finish(&mut stream, &reply).await;
                    return;
                }
            }
        }
    };

    let envelope = match ControlRequestEnvelope::decode(&frame_bytes) {
        Ok(env) => env,
        Err((request_id, wire_err)) => {
            let reply = ControlResponseEnvelope::err(request_id, wire_err);
            let _ = send_response_and_finish(&mut stream, &reply).await;
            return;
        }
    };

    let request_id = envelope.request_id.clone();

    match envelope.payload {
        ControlRequest::SubscribeStatus { server_id } => {
            run_status_subscription(
                StreamDispatchContext {
                    stream,
                    peer_id: &peer_id,
                    request_id,
                    session_cancel,
                    conn_cancel,
                    connection,
                    policy_source,
                    host_enabled,
                    catalog,
                    stream_hub,
                },
                server_id,
            )
            .await;
            return;
        }
        ControlRequest::SubscribeMetrics { server_id } => {
            run_metrics_subscription(
                StreamDispatchContext {
                    stream,
                    peer_id: &peer_id,
                    request_id,
                    session_cancel,
                    conn_cancel,
                    connection,
                    policy_source,
                    host_enabled,
                    catalog,
                    stream_hub,
                },
                server_id,
            )
            .await;
            return;
        }
        ControlRequest::SubscribeLogs { server_id } => {
            run_logs_subscription(
                StreamDispatchContext {
                    stream,
                    peer_id: &peer_id,
                    request_id,
                    session_cancel,
                    conn_cancel,
                    connection,
                    policy_source,
                    host_enabled,
                    catalog,
                    stream_hub,
                },
                server_id,
            )
            .await;
            return;
        }
        _ => {}
    }

    let deadline = Duration::from_millis(envelope.deadline_ms);

    let outcome = tokio::select! {
        biased;
        _ = session_cancel.cancelled() => return,
        _ = conn_cancel.cancelled() => return,
        res = tokio::time::timeout(
            deadline,
            dispatch_request(
                &peer_id,
                &envelope,
                policy_source.as_ref(),
                host_enabled.as_ref(),
                catalog.as_ref(),
                stream_hub.as_ref(),
                operations.as_deref(),
                &conn_cancel,
            ),
        ) => match res {
            Ok(inner) => inner,
            Err(_) => Err(DispatchFailure::Wire(RemoteWireError::Timeout)),
        }
    };

    if session_cancel.is_cancelled() || conn_cancel.is_cancelled() {
        return;
    }

    let reply = match outcome {
        Ok(response) => ControlResponseEnvelope::ok(request_id, response),
        Err(DispatchFailure::Wire(err)) => ControlResponseEnvelope::err(Some(request_id), err),
        Err(DispatchFailure::CloseSession(err, code, reason)) => {
            let reply = ControlResponseEnvelope::err(Some(request_id), err);
            let _ = send_response_and_finish(&mut stream, &reply).await;
            connection.close(code, reason);
            return;
        }
    };

    let _ = send_response_and_finish(&mut stream, &reply).await;
}

pub(super) enum DispatchFailure {
    Wire(RemoteWireError),
    CloseSession(RemoteWireError, u32, &'static [u8]),
}

#[allow(clippy::too_many_arguments)]
async fn dispatch_request(
    peer_id: &PeerId,
    envelope: &ControlRequestEnvelope,
    policy_source: &dyn ControlPolicySource,
    host_enabled: &(dyn Fn() -> bool + Send + Sync),
    catalog: &dyn HostCatalogSource,
    stream_hub: &HostStreamHub,
    operations: Option<&dyn HostOperationService>,
    conn_cancel: &CancelToken,
) -> Result<ControlResponse, DispatchFailure> {
    if operations.is_none()
        && envelope
            .required_capabilities
            .iter()
            .any(|cap| cap == ControlCapability::Mutations.as_str())
    {
        return Err(DispatchFailure::Wire(RemoteWireError::Unsupported));
    }

    if !host_enabled() {
        record_mutation_denial_if_applicable(operations, peer_id, &envelope.payload);
        return Err(DispatchFailure::CloseSession(
            RemoteWireError::Denied,
            CLOSE_HOST_DISABLED,
            b"host-disabled",
        ));
    }

    let policy_snap = match load_verified_policy(policy_source, peer_id).await {
        Ok(snap) => snap,
        Err(failure) => {
            if matches!(failure, DispatchFailure::CloseSession(..)) {
                record_mutation_denial_if_applicable(operations, peer_id, &envelope.payload);
            }
            return Err(failure);
        }
    };

    match &envelope.payload {
        ControlRequest::Negotiate {
            offered_capabilities,
        } => {
            let host_caps: &[ControlCapability] = if operations.is_some() {
                &ControlCapability::HOST_SUPPORTED
            } else {
                &ControlCapability::READ_AND_STREAM_SUPPORTED
            };
            let mut supported = Vec::new();
            for name in offered_capabilities {
                if let Some(cap) = ControlCapability::from_wire_str(name) {
                    if host_caps.contains(&cap) && !supported.contains(&cap) {
                        supported.push(cap);
                    }
                }
            }
            if offered_capabilities.is_empty() {
                supported.extend_from_slice(host_caps);
            }
            Ok(ControlResponse::Capabilities {
                supported_capabilities: supported,
                max_frame_bytes: MAX_FRAME_BYTES as u32,
                max_page_limit: super::wire::MAX_CATALOG_PAGE_LIMIT,
            })
        }
        ControlRequest::ListServers { cursor, limit } => {
            let raw_servers = catalog
                .list_servers()
                .await
                .map_err(|err| DispatchFailure::Wire(map_host_read_error(err)))?;

            // Re-verify host state and trust policy after async catalog read.
            if !host_enabled() {
                return Err(DispatchFailure::CloseSession(
                    RemoteWireError::Denied,
                    CLOSE_HOST_DISABLED,
                    b"host-disabled",
                ));
            }
            let current_snap = load_verified_policy(policy_source, peer_id).await?;

            let mut visible: Vec<ServerSummary> = raw_servers
                .into_iter()
                .filter_map(|record| {
                    let decision = authorize(AuthorizationRequest {
                        host_enabled: true,
                        peer_id,
                        server_id: &record.server_id,
                        action: ActionCategory::List,
                        policy: &current_snap.policy,
                        supported: &record.supported_actions,
                    });
                    if !decision.is_allowed() {
                        return None;
                    }
                    let effective_grant = current_snap
                        .policy
                        .effective_grant(peer_id, &record.server_id)?;
                    if !effective_grant.is_granted() {
                        return None;
                    }
                    Some(ServerSummary {
                        server_id: record.server_id,
                        display_name: sanitize_server_display_name(&record.display_name),
                        lifecycle_state: record.lifecycle_state,
                        effective_grant,
                        supported_actions: record.supported_actions,
                    })
                })
                .collect();

            visible.sort_by(|left, right| left.server_id.cmp(&right.server_id));

            if let Some(cursor) = cursor {
                let after_id = cursor.after_server_id();
                visible.retain(|summary| &summary.server_id > after_id);
            }

            let effective_limit = usize::from(limit.unwrap_or(DEFAULT_CATALOG_PAGE_LIMIT));
            let has_more = visible.len() > effective_limit;
            visible.truncate(effective_limit);

            let next_cursor = if has_more {
                visible
                    .last()
                    .map(|summary| super::CatalogCursor::after(summary.server_id.clone()))
            } else {
                None
            };

            Ok(ControlResponse::ServersPage {
                servers: visible,
                next_cursor,
                grant_revision: current_snap.grant_revision.into(),
            })
        }
        ControlRequest::GetServerSummary { server_id } => {
            ensure_server_visible(&policy_snap.policy, peer_id, server_id)?;

            let record = catalog
                .get_server_summary(server_id)
                .await
                .map_err(|err| DispatchFailure::Wire(map_host_read_error(err)))?;

            if !host_enabled() {
                return Err(DispatchFailure::CloseSession(
                    RemoteWireError::Denied,
                    CLOSE_HOST_DISABLED,
                    b"host-disabled",
                ));
            }
            let current_snap = load_verified_policy(policy_source, peer_id).await?;
            let effective_grant = authorize_server_action(
                &current_snap.policy,
                peer_id,
                server_id,
                ActionCategory::ViewStatus,
                &record.supported_actions,
            )?;

            Ok(ControlResponse::ServerSummary {
                server: ServerSummary {
                    server_id: record.server_id,
                    display_name: sanitize_server_display_name(&record.display_name),
                    lifecycle_state: record.lifecycle_state,
                    effective_grant,
                    supported_actions: record.supported_actions,
                },
            })
        }
        ControlRequest::GetServerMetrics { server_id } => {
            ensure_server_visible(&policy_snap.policy, peer_id, server_id)?;

            let record = catalog
                .get_server_summary(server_id)
                .await
                .map_err(|err| DispatchFailure::Wire(map_host_read_error(err)))?;

            authorize_server_action(
                &policy_snap.policy,
                peer_id,
                server_id,
                ActionCategory::SubscribeMetrics,
                &record.supported_actions,
            )?;

            let metrics = catalog
                .get_server_metrics(server_id)
                .await
                .map_err(|err| DispatchFailure::Wire(map_host_read_error(err)))?;
            metrics
                .validate()
                .map_err(|_| DispatchFailure::Wire(RemoteWireError::Unavailable))?;

            if !host_enabled() {
                return Err(DispatchFailure::CloseSession(
                    RemoteWireError::Denied,
                    CLOSE_HOST_DISABLED,
                    b"host-disabled",
                ));
            }
            let current_snap = load_verified_policy(policy_source, peer_id).await?;
            authorize_server_action(
                &current_snap.policy,
                peer_id,
                server_id,
                ActionCategory::SubscribeMetrics,
                &record.supported_actions,
            )?;

            Ok(ControlResponse::ServerMetrics {
                server_id: server_id.clone(),
                metrics,
            })
        }
        ControlRequest::Unsubscribe { subscription_id } => {
            let _ = stream_hub.cancel_subscription(peer_id, subscription_id);
            Ok(ControlResponse::Unsubscribed {
                subscription_id: subscription_id.clone(),
            })
        }
        ControlRequest::IssueOperationTicket => {
            let Some(ops) = operations else {
                return Err(DispatchFailure::Wire(RemoteWireError::Unsupported));
            };
            let ticket = ops
                .issue_operation_ticket(peer_id)
                .await
                .map_err(map_operation_error_to_dispatch)?;
            Ok(ControlResponse::OperationTicket { ticket })
        }
        ControlRequest::RunAction {
            server_id,
            operation_id,
            action,
            issued_at_unix_ms,
            ticket,
        } => {
            let Some(ops) = operations else {
                return Err(DispatchFailure::Wire(RemoteWireError::Unsupported));
            };

            if let Err(failure) = ensure_server_visible(&policy_snap.policy, peer_id, server_id) {
                let _ = ops.record_audit_denial(
                    peer_id.clone(),
                    Some(server_id.clone()),
                    Some(operation_id.clone()),
                    action.category(),
                );
                return Err(failure);
            }

            if let Err(read_err) = catalog.get_server_summary(server_id).await {
                if matches!(
                    read_err,
                    HostReadError::NotFound | HostReadError::Unavailable
                ) {
                    let _ = ops.record_audit_denial(
                        peer_id.clone(),
                        Some(server_id.clone()),
                        Some(operation_id.clone()),
                        action.category(),
                    );
                }
                return Err(DispatchFailure::Wire(map_host_read_error(read_err)));
            }

            let request = SubmitOperationRequest {
                peer_id: peer_id.clone(),
                server_id: server_id.clone(),
                operation_id: operation_id.clone(),
                action: action.clone(),
                issued_at_unix_ms: *issued_at_unix_ms,
                ticket: ticket.clone(),
            };
            let operation = ops
                .submit_operation(request, Some(conn_cancel.clone()))
                .await
                .map_err(map_operation_error_to_dispatch)?;
            Ok(ControlResponse::OperationResult { operation })
        }
        ControlRequest::GetOperation { operation_id } => {
            let Some(ops) = operations else {
                return Err(DispatchFailure::Wire(RemoteWireError::Unsupported));
            };
            let operation = ops
                .get_operation(peer_id, operation_id)
                .map_err(map_operation_error_to_dispatch)?;
            ensure_server_visible(&policy_snap.policy, peer_id, &operation.server_id)?;
            Ok(ControlResponse::OperationResult { operation })
        }
        ControlRequest::SubscribeStatus { .. }
        | ControlRequest::SubscribeMetrics { .. }
        | ControlRequest::SubscribeLogs { .. } => {
            Err(DispatchFailure::Wire(RemoteWireError::InvalidInput))
        }
    }
}

fn record_mutation_denial_if_applicable(
    operations: Option<&dyn HostOperationService>,
    peer_id: &PeerId,
    payload: &ControlRequest,
) {
    let Some(ops) = operations else {
        return;
    };
    if let ControlRequest::RunAction {
        server_id,
        operation_id,
        action,
        ..
    } = payload
    {
        let _ = ops.record_audit_denial(
            peer_id.clone(),
            Some(server_id.clone()),
            Some(operation_id.clone()),
            action.category(),
        );
    }
}

fn map_operation_error_to_dispatch(err: OperationError) -> DispatchFailure {
    match err {
        OperationError::Denied(DenyReason::HostDisabled)
        | OperationError::PolicyFailure(ControlPolicyError::InboundHalted) => {
            DispatchFailure::CloseSession(
                RemoteWireError::Denied,
                CLOSE_HOST_DISABLED,
                b"host-disabled",
            )
        }
        OperationError::Denied(DenyReason::UnknownPeer) => DispatchFailure::CloseSession(
            RemoteWireError::Denied,
            CLOSE_SESSION_RETIRED,
            b"peer-revoked",
        ),
        other => DispatchFailure::Wire(other.to_wire_error()),
    }
}

pub(super) async fn load_verified_policy(
    policy_source: &dyn ControlPolicySource,
    peer_id: &PeerId,
) -> Result<ControlPolicySnapshot, DispatchFailure> {
    let snap = policy_source
        .load_policy_snapshot()
        .await
        .map_err(|err| match err {
            ControlPolicyError::InboundHalted => DispatchFailure::CloseSession(
                RemoteWireError::Denied,
                CLOSE_HOST_DISABLED,
                b"inbound-halted",
            ),
            ControlPolicyError::StorageFailure => {
                DispatchFailure::Wire(RemoteWireError::StorageFailure)
            }
        })?;
    if !snap.policy.has_peer(peer_id) {
        return Err(DispatchFailure::CloseSession(
            RemoteWireError::Denied,
            CLOSE_SESSION_RETIRED,
            b"peer-revoked",
        ));
    }
    Ok(snap)
}

pub(super) fn ensure_server_visible(
    policy: &TrustPolicy,
    peer_id: &PeerId,
    server_id: &ServerId,
) -> Result<(), DispatchFailure> {
    let Some(grant) = policy.effective_grant(peer_id, server_id) else {
        return Err(DispatchFailure::CloseSession(
            RemoteWireError::Denied,
            CLOSE_SESSION_RETIRED,
            b"peer-revoked",
        ));
    };
    if !grant.is_granted() {
        return Err(DispatchFailure::Wire(RemoteWireError::Unavailable));
    }
    Ok(())
}

pub(super) fn authorize_server_action(
    policy: &TrustPolicy,
    peer_id: &PeerId,
    server_id: &ServerId,
    action: ActionCategory,
    supported: &crate::action::SupportedActions,
) -> Result<crate::grant::GrantLevel, DispatchFailure> {
    let decision = authorize(AuthorizationRequest {
        host_enabled: true,
        peer_id,
        server_id,
        action,
        policy,
        supported,
    });
    match decision {
        Decision::Allowed => policy
            .effective_grant(peer_id, server_id)
            .filter(|grant| grant.is_granted())
            .ok_or(DispatchFailure::Wire(RemoteWireError::Unavailable)),
        Decision::Denied(DenyReason::HostDisabled) => Err(DispatchFailure::CloseSession(
            RemoteWireError::Denied,
            CLOSE_HOST_DISABLED,
            b"host-disabled",
        )),
        Decision::Denied(DenyReason::UnknownPeer) => Err(DispatchFailure::CloseSession(
            RemoteWireError::Denied,
            CLOSE_SESSION_RETIRED,
            b"peer-revoked",
        )),
        Decision::Denied(DenyReason::Unavailable) => {
            Err(DispatchFailure::Wire(RemoteWireError::Unavailable))
        }
        Decision::Denied(DenyReason::Unsupported) => {
            Err(DispatchFailure::Wire(RemoteWireError::Unsupported))
        }
        Decision::Denied(DenyReason::InsufficientGrant) => {
            Err(DispatchFailure::Wire(RemoteWireError::Denied))
        }
    }
}

pub(super) fn map_host_read_error(err: HostReadError) -> RemoteWireError {
    match err {
        HostReadError::NotFound | HostReadError::Unavailable => RemoteWireError::Unavailable,
        HostReadError::StorageFailure => RemoteWireError::StorageFailure,
        HostReadError::Busy => RemoteWireError::Busy,
        HostReadError::Timeout => RemoteWireError::Timeout,
    }
}

async fn send_response_and_finish(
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

/// Ensures `CONTROL_PROTOCOL_VERSION` is imported for caller clarity.
pub const fn protocol_version() -> u16 {
    CONTROL_PROTOCOL_VERSION
}

/// Ensures unused `RequestId` type stays linked for handler consumers.
pub type HandlerRequestId = RequestId;
