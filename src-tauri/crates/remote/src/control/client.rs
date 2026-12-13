use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Arc;
use std::time::Duration;

use thiserror::Error;
use tokio::io::AsyncWriteExt;

use super::stream_wire::{
    RemoteLogSeverity, StreamClientControl, StreamEvent, StreamFrameEnvelope, SubscriptionBaseline,
    SubscriptionId,
};
use super::wire::{
    CapabilitiesInfo, CatalogCursor, ControlCapability, ControlRequest, ControlRequestEnvelope,
    ControlResponse, ControlResponseEnvelope, ControlResponseResult, RemoteServerStatus,
    RemoteWireError, RequestId, ServerMetrics, ServerSummary, ServersPage,
    CONTROL_PROTOCOL_VERSION, DEFAULT_CONTROL_DEADLINE_MS, MAX_CONTROL_DEADLINE_MS,
};
use crate::ids::ServerId;
use crate::operations::{MutationAction, OperationId, OperationSnapshot, OperationTicket};
use crate::protocol::{
    read_bounded_frame, read_bounded_frame_opt, write_bounded_frame, FrameError, MAX_FRAME_BYTES,
};
use crate::transport::{RemoteBiStream, RemoteConnection, TransportError};

/// Typed client error returned when invoking `ingot/remote/1` requests over a session.
#[derive(Debug, Error)]
pub enum ControlClientError {
    #[error("transport error: {0}")]
    Transport(#[from] TransportError),
    #[error("wire framing error: {0}")]
    Framing(#[from] FrameError),
    #[error("remote host error: {0}")]
    Remote(#[from] RemoteWireError),
    #[error("control protocol violation: {0}")]
    ProtocolViolation(&'static str),
    #[error("control request timed out waiting for host response")]
    Timeout,
}

/// Update emitted by [`StatusSubscription::next_event`].
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum StatusStreamUpdate {
    Changed {
        sequence: u64,
        lifecycle_state: RemoteServerStatus,
        coalesced: bool,
    },
    Reconciled {
        sequence: u64,
        summary: ServerSummary,
    },
}

/// Update emitted by [`MetricsSubscription::next_event`].
#[derive(Debug, Clone, PartialEq)]
pub enum MetricsStreamUpdate {
    Sample {
        sequence: u64,
        metrics: Option<ServerMetrics>,
        coalesced: bool,
    },
    Reconciled {
        sequence: u64,
        metrics: Option<ServerMetrics>,
    },
}

/// Update emitted by [`LogsSubscription::next_event`].
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum LogStreamUpdate {
    Line {
        sequence: u64,
        severity: RemoteLogSeverity,
        text: String,
        truncated: bool,
    },
    Gap {
        sequence: u64,
        dropped_count: u64,
    },
}

enum ConnectionHandle<'a> {
    Borrowed(&'a dyn RemoteConnection),
    Owned(Arc<dyn RemoteConnection>),
}

impl ConnectionHandle<'_> {
    fn as_ref(&self) -> &dyn RemoteConnection {
        match self {
            Self::Borrowed(connection) => *connection,
            Self::Owned(connection) => connection.as_ref(),
        }
    }
}

/// Active per-server lifecycle status subscription over an owned bidirectional stream.
pub struct StatusSubscription<'a> {
    connection: ConnectionHandle<'a>,
    server_id: ServerId,
    subscription_id: SubscriptionId,
    baseline_cursor: u64,
    current: ServerSummary,
    stream: RemoteBiStream,
    last_sequence: u64,
}

impl<'a> StatusSubscription<'a> {
    /// Converts this subscription into a `'static` owner backed by `connection`.
    pub fn into_owned(self, connection: Arc<dyn RemoteConnection>) -> StatusSubscription<'static> {
        StatusSubscription {
            connection: ConnectionHandle::Owned(connection),
            server_id: self.server_id,
            subscription_id: self.subscription_id,
            baseline_cursor: self.baseline_cursor,
            current: self.current,
            stream: self.stream,
            last_sequence: self.last_sequence,
        }
    }

    pub fn subscription_id(&self) -> &SubscriptionId {
        &self.subscription_id
    }

    pub fn baseline_cursor(&self) -> u64 {
        self.baseline_cursor
    }

    pub fn current(&self) -> &ServerSummary {
        &self.current
    }

    pub async fn next_event(&mut self) -> Result<Option<StatusStreamUpdate>, ControlClientError> {
        let Some(envelope) = read_next_stream_frame(
            &mut self.stream,
            &self.subscription_id,
            &mut self.last_sequence,
        )
        .await?
        else {
            return Ok(None);
        };

        let expected_seq = self.last_sequence.saturating_add(1);
        let is_gap = envelope.sequence != expected_seq;
        self.last_sequence = envelope.sequence;

        match envelope.event {
            StreamEvent::Closed { error: Some(err) } => Err(ControlClientError::Remote(err)),
            StreamEvent::Closed { error: None } => Ok(None),
            StreamEvent::StatusChanged {
                lifecycle_state,
                coalesced,
            } => {
                if is_gap {
                    let summary = RemoteControlClient::new(self.connection.as_ref())
                        .get_server_summary(&self.server_id)
                        .await?;
                    self.current = summary.clone();
                    return Ok(Some(StatusStreamUpdate::Reconciled {
                        sequence: envelope.sequence,
                        summary,
                    }));
                }
                self.current.lifecycle_state = lifecycle_state;
                Ok(Some(StatusStreamUpdate::Changed {
                    sequence: envelope.sequence,
                    lifecycle_state,
                    coalesced,
                }))
            }
            _ => Err(ControlClientError::ProtocolViolation(
                "unexpected event variant on status stream",
            )),
        }
    }

    pub async fn unsubscribe(mut self) -> Result<(), ControlClientError> {
        close_subscription_stream(&mut self.stream).await
    }
}

/// Active per-server metrics subscription over an owned bidirectional stream.
pub struct MetricsSubscription<'a> {
    connection: ConnectionHandle<'a>,
    server_id: ServerId,
    subscription_id: SubscriptionId,
    baseline_cursor: u64,
    baseline_summary: ServerSummary,
    latest_metrics: Option<ServerMetrics>,
    stream: RemoteBiStream,
    last_sequence: u64,
}

impl<'a> MetricsSubscription<'a> {
    /// Converts this subscription into a `'static` owner backed by `connection`.
    pub fn into_owned(self, connection: Arc<dyn RemoteConnection>) -> MetricsSubscription<'static> {
        MetricsSubscription {
            connection: ConnectionHandle::Owned(connection),
            server_id: self.server_id,
            subscription_id: self.subscription_id,
            baseline_cursor: self.baseline_cursor,
            baseline_summary: self.baseline_summary,
            latest_metrics: self.latest_metrics,
            stream: self.stream,
            last_sequence: self.last_sequence,
        }
    }

    pub fn subscription_id(&self) -> &SubscriptionId {
        &self.subscription_id
    }

    pub fn baseline_cursor(&self) -> u64 {
        self.baseline_cursor
    }

    pub fn baseline_summary(&self) -> &ServerSummary {
        &self.baseline_summary
    }

    pub fn latest_metrics(&self) -> Option<&ServerMetrics> {
        self.latest_metrics.as_ref()
    }

    pub async fn next_event(&mut self) -> Result<Option<MetricsStreamUpdate>, ControlClientError> {
        let Some(envelope) = read_next_stream_frame(
            &mut self.stream,
            &self.subscription_id,
            &mut self.last_sequence,
        )
        .await?
        else {
            return Ok(None);
        };

        let expected_seq = self.last_sequence.saturating_add(1);
        let is_gap = envelope.sequence != expected_seq;
        self.last_sequence = envelope.sequence;

        match envelope.event {
            StreamEvent::Closed { error: Some(err) } => Err(ControlClientError::Remote(err)),
            StreamEvent::Closed { error: None } => Ok(None),
            StreamEvent::MetricsSample { metrics, coalesced } => {
                if is_gap {
                    let reconciled = match RemoteControlClient::new(self.connection.as_ref())
                        .get_server_metrics(&self.server_id)
                        .await
                    {
                        Ok(fresh) => Some(fresh),
                        Err(ControlClientError::Remote(RemoteWireError::Unavailable)) => None,
                        Err(err) => return Err(err),
                    };
                    self.latest_metrics = reconciled.clone();
                    return Ok(Some(MetricsStreamUpdate::Reconciled {
                        sequence: envelope.sequence,
                        metrics: reconciled,
                    }));
                }
                self.latest_metrics = metrics.clone();
                Ok(Some(MetricsStreamUpdate::Sample {
                    sequence: envelope.sequence,
                    metrics,
                    coalesced,
                }))
            }
            _ => Err(ControlClientError::ProtocolViolation(
                "unexpected event variant on metrics stream",
            )),
        }
    }

    pub async fn unsubscribe(mut self) -> Result<(), ControlClientError> {
        close_subscription_stream(&mut self.stream).await
    }
}

/// Active live-only per-server log subscription over an owned bidirectional stream.
pub struct LogsSubscription {
    subscription_id: SubscriptionId,
    baseline_cursor: u64,
    stream: RemoteBiStream,
    last_sequence: u64,
}

impl LogsSubscription {
    pub fn subscription_id(&self) -> &SubscriptionId {
        &self.subscription_id
    }

    pub fn baseline_cursor(&self) -> u64 {
        self.baseline_cursor
    }

    pub async fn next_event(&mut self) -> Result<Option<LogStreamUpdate>, ControlClientError> {
        let Some(envelope) = read_next_stream_frame(
            &mut self.stream,
            &self.subscription_id,
            &mut self.last_sequence,
        )
        .await?
        else {
            return Ok(None);
        };
        self.last_sequence = envelope.sequence;

        match envelope.event {
            StreamEvent::Closed { error: Some(err) } => Err(ControlClientError::Remote(err)),
            StreamEvent::Closed { error: None } => Ok(None),
            StreamEvent::LogLine {
                severity,
                text,
                truncated,
            } => Ok(Some(LogStreamUpdate::Line {
                sequence: envelope.sequence,
                severity,
                text,
                truncated,
            })),
            StreamEvent::LogGap { dropped_count } => Ok(Some(LogStreamUpdate::Gap {
                sequence: envelope.sequence,
                dropped_count,
            })),
            _ => Err(ControlClientError::ProtocolViolation(
                "unexpected event variant on log stream",
            )),
        }
    }

    pub async fn unsubscribe(mut self) -> Result<(), ControlClientError> {
        close_subscription_stream(&mut self.stream).await
    }
}

async fn read_next_stream_frame(
    stream: &mut RemoteBiStream,
    expected_sub_id: &SubscriptionId,
    last_sequence: &mut u64,
) -> Result<Option<StreamFrameEnvelope>, ControlClientError> {
    let Some(bytes) = read_bounded_frame_opt(&mut stream.recv, MAX_FRAME_BYTES).await? else {
        return Ok(None);
    };
    let envelope = StreamFrameEnvelope::decode(&bytes)?;
    if &envelope.subscription_id != expected_sub_id {
        return Err(ControlClientError::ProtocolViolation(
            "stream frame subscription_id mismatch",
        ));
    }
    if envelope.sequence <= *last_sequence {
        return Err(ControlClientError::ProtocolViolation(
            "non-monotonic stream frame sequence",
        ));
    }
    Ok(Some(envelope))
}

async fn close_subscription_stream(stream: &mut RemoteBiStream) -> Result<(), ControlClientError> {
    let bytes = StreamClientControl::unsubscribe().encode()?;
    let _ = write_bounded_frame(&mut stream.send, &bytes, MAX_FRAME_BYTES).await;
    let _ = stream.send.finish();
    let _ = stream.send.shutdown().await;
    Ok(())
}

/// Bounded request/response client over an authenticated `ingot/remote/1` connection.
pub struct RemoteControlClient<'a> {
    connection: &'a dyn RemoteConnection,
    next_seq: AtomicU64,
}

impl<'a> RemoteControlClient<'a> {
    pub fn new(connection: &'a dyn RemoteConnection) -> Self {
        Self {
            connection,
            next_seq: AtomicU64::new(1),
        }
    }

    pub async fn negotiate(
        &self,
        offered_capabilities: Vec<String>,
    ) -> Result<CapabilitiesInfo, ControlClientError> {
        let request = ControlRequest::Negotiate {
            offered_capabilities,
        };
        match self
            .send_payload(request, DEFAULT_CONTROL_DEADLINE_MS)
            .await?
        {
            ControlResponse::Capabilities {
                supported_capabilities,
                max_frame_bytes,
                max_page_limit,
            } => Ok(CapabilitiesInfo {
                supported_capabilities,
                max_frame_bytes,
                max_page_limit,
            }),
            _ => Err(ControlClientError::ProtocolViolation(
                "expected capabilities response",
            )),
        }
    }

    pub async fn list_servers(
        &self,
        cursor: Option<CatalogCursor>,
        limit: Option<u16>,
    ) -> Result<ServersPage, ControlClientError> {
        let request = ControlRequest::ListServers { cursor, limit };
        match self
            .send_payload(request, DEFAULT_CONTROL_DEADLINE_MS)
            .await?
        {
            ControlResponse::ServersPage {
                servers,
                next_cursor,
                grant_revision,
            } => Ok(ServersPage {
                servers,
                next_cursor,
                grant_revision,
            }),
            _ => Err(ControlClientError::ProtocolViolation(
                "expected serversPage response",
            )),
        }
    }

    pub async fn get_server_summary(
        &self,
        server_id: &ServerId,
    ) -> Result<ServerSummary, ControlClientError> {
        let request = ControlRequest::GetServerSummary {
            server_id: server_id.clone(),
        };
        match self
            .send_payload(request, DEFAULT_CONTROL_DEADLINE_MS)
            .await?
        {
            ControlResponse::ServerSummary { server } => {
                if &server.server_id != server_id {
                    return Err(ControlClientError::ProtocolViolation(
                        "server_id mismatch in summary response",
                    ));
                }
                Ok(server)
            }
            _ => Err(ControlClientError::ProtocolViolation(
                "expected serverSummary response",
            )),
        }
    }

    pub async fn get_server_metrics(
        &self,
        server_id: &ServerId,
    ) -> Result<ServerMetrics, ControlClientError> {
        let request = ControlRequest::GetServerMetrics {
            server_id: server_id.clone(),
        };
        match self
            .send_payload(request, DEFAULT_CONTROL_DEADLINE_MS)
            .await?
        {
            ControlResponse::ServerMetrics {
                server_id: resp_id,
                metrics,
            } => {
                if &resp_id != server_id {
                    return Err(ControlClientError::ProtocolViolation(
                        "server_id mismatch in metrics response",
                    ));
                }
                Ok(metrics)
            }
            _ => Err(ControlClientError::ProtocolViolation(
                "expected serverMetrics response",
            )),
        }
    }

    pub async fn subscribe_status(
        &self,
        server_id: &ServerId,
    ) -> Result<StatusSubscription<'a>, ControlClientError> {
        let (stream, subscription_id, baseline_cursor, baseline) = self
            .open_subscription(ControlRequest::SubscribeStatus {
                server_id: server_id.clone(),
            })
            .await?;
        let SubscriptionBaseline::Status { summary } = baseline else {
            return Err(ControlClientError::ProtocolViolation(
                "expected status baseline",
            ));
        };
        if &summary.server_id != server_id {
            return Err(ControlClientError::ProtocolViolation(
                "server_id mismatch in status baseline",
            ));
        }
        Ok(StatusSubscription {
            connection: ConnectionHandle::Borrowed(self.connection),
            server_id: server_id.clone(),
            subscription_id,
            baseline_cursor,
            current: summary,
            stream,
            last_sequence: 0,
        })
    }

    pub async fn subscribe_metrics(
        &self,
        server_id: &ServerId,
    ) -> Result<MetricsSubscription<'a>, ControlClientError> {
        let (stream, subscription_id, baseline_cursor, baseline) = self
            .open_subscription(ControlRequest::SubscribeMetrics {
                server_id: server_id.clone(),
            })
            .await?;
        let SubscriptionBaseline::Metrics { summary, metrics } = baseline else {
            return Err(ControlClientError::ProtocolViolation(
                "expected metrics baseline",
            ));
        };
        if &summary.server_id != server_id {
            return Err(ControlClientError::ProtocolViolation(
                "server_id mismatch in metrics baseline",
            ));
        }
        Ok(MetricsSubscription {
            connection: ConnectionHandle::Borrowed(self.connection),
            server_id: server_id.clone(),
            subscription_id,
            baseline_cursor,
            baseline_summary: summary,
            latest_metrics: metrics,
            stream,
            last_sequence: 0,
        })
    }

    pub async fn subscribe_logs(
        &self,
        server_id: &ServerId,
    ) -> Result<LogsSubscription, ControlClientError> {
        let (stream, subscription_id, baseline_cursor, baseline) = self
            .open_subscription(ControlRequest::SubscribeLogs {
                server_id: server_id.clone(),
            })
            .await?;
        if !matches!(baseline, SubscriptionBaseline::Logs) {
            return Err(ControlClientError::ProtocolViolation(
                "expected logs baseline",
            ));
        }
        Ok(LogsSubscription {
            subscription_id,
            baseline_cursor,
            stream,
            last_sequence: 0,
        })
    }

    pub async fn unsubscribe(
        &self,
        subscription_id: &SubscriptionId,
    ) -> Result<(), ControlClientError> {
        let request = ControlRequest::Unsubscribe {
            subscription_id: subscription_id.clone(),
        };
        match self
            .send_payload(request, DEFAULT_CONTROL_DEADLINE_MS)
            .await?
        {
            ControlResponse::Unsubscribed {
                subscription_id: resp_id,
            } => {
                if &resp_id != subscription_id {
                    return Err(ControlClientError::ProtocolViolation(
                        "subscription_id mismatch in unsubscribe response",
                    ));
                }
                Ok(())
            }
            _ => Err(ControlClientError::ProtocolViolation(
                "expected unsubscribed response",
            )),
        }
    }

    /// Requests a fresh host-issued, HMAC-bound operation ticket for one mutation.
    pub async fn issue_operation_ticket(&self) -> Result<OperationTicket, ControlClientError> {
        if self.connection.is_closed() {
            return Err(ControlClientError::Remote(RemoteWireError::Disconnected));
        }
        let seq = self.next_seq.fetch_add(1, Ordering::Relaxed);
        let request_id = RequestId::from_u64(seq);
        let envelope = ControlRequestEnvelope::new(
            request_id.clone(),
            DEFAULT_CONTROL_DEADLINE_MS,
            ControlRequest::IssueOperationTicket,
        )
        .with_required_capabilities(vec![ControlCapability::Mutations.as_str().to_owned()]);

        match self.send_envelope_checked(request_id, &envelope).await? {
            ControlResponse::OperationTicket { ticket } => Ok(ticket),
            _ => Err(ControlClientError::ProtocolViolation(
                "expected operationTicket response",
            )),
        }
    }

    /// Dispatches a mutation over an already-connected, authenticated control session stream
    /// without 0-RTT early data.
    pub async fn run_action(
        &self,
        server_id: &ServerId,
        operation_id: OperationId,
        action: MutationAction,
        issued_at_unix_ms: u64,
        ticket: OperationTicket,
    ) -> Result<OperationSnapshot, ControlClientError> {
        if self.connection.is_closed() {
            return Err(ControlClientError::Remote(RemoteWireError::Disconnected));
        }
        action
            .validate()
            .map_err(|_| ControlClientError::Remote(RemoteWireError::InvalidInput))?;
        let seq = self.next_seq.fetch_add(1, Ordering::Relaxed);
        let request_id = RequestId::from_u64(seq);
        let envelope = ControlRequestEnvelope::new(
            request_id.clone(),
            MAX_CONTROL_DEADLINE_MS,
            ControlRequest::RunAction {
                server_id: server_id.clone(),
                operation_id: operation_id.clone(),
                action,
                issued_at_unix_ms,
                ticket,
            },
        )
        .with_required_capabilities(vec![ControlCapability::Mutations.as_str().to_owned()]);

        match self.send_envelope_checked(request_id, &envelope).await? {
            ControlResponse::OperationResult { operation } => {
                if operation.operation_id != operation_id || &operation.server_id != server_id {
                    return Err(ControlClientError::ProtocolViolation(
                        "operation metadata mismatch in runAction response",
                    ));
                }
                Ok(operation)
            }
            _ => Err(ControlClientError::ProtocolViolation(
                "expected operationResult response",
            )),
        }
    }

    /// Queries the host-owned status of a previously submitted operation.
    pub async fn get_operation(
        &self,
        operation_id: &OperationId,
    ) -> Result<OperationSnapshot, ControlClientError> {
        if self.connection.is_closed() {
            return Err(ControlClientError::Remote(RemoteWireError::Disconnected));
        }
        let seq = self.next_seq.fetch_add(1, Ordering::Relaxed);
        let request_id = RequestId::from_u64(seq);
        let envelope = ControlRequestEnvelope::new(
            request_id.clone(),
            DEFAULT_CONTROL_DEADLINE_MS,
            ControlRequest::GetOperation {
                operation_id: operation_id.clone(),
            },
        )
        .with_required_capabilities(vec![ControlCapability::Mutations.as_str().to_owned()]);

        match self.send_envelope_checked(request_id, &envelope).await? {
            ControlResponse::OperationResult { operation } => {
                if &operation.operation_id != operation_id {
                    return Err(ControlClientError::ProtocolViolation(
                        "operation_id mismatch in getOperation response",
                    ));
                }
                Ok(operation)
            }
            _ => Err(ControlClientError::ProtocolViolation(
                "expected operationResult response",
            )),
        }
    }

    async fn open_subscription(
        &self,
        payload: ControlRequest,
    ) -> Result<(RemoteBiStream, SubscriptionId, u64, SubscriptionBaseline), ControlClientError>
    {
        let seq = self.next_seq.fetch_add(1, Ordering::Relaxed);
        let request_id = RequestId::from_u64(seq);
        let envelope =
            ControlRequestEnvelope::new(request_id.clone(), DEFAULT_CONTROL_DEADLINE_MS, payload);
        let bytes = envelope.encode()?;
        let timeout = Duration::from_millis(envelope.deadline_ms.saturating_add(1_000));

        let (mut stream, response_bytes) = tokio::time::timeout(timeout, async {
            let mut stream = self.connection.open_bi().await?;
            write_bounded_frame(&mut stream.send, &bytes, MAX_FRAME_BYTES).await?;
            let reply = read_bounded_frame(&mut stream.recv, MAX_FRAME_BYTES).await?;
            Ok::<_, ControlClientError>((stream, reply))
        })
        .await
        .map_err(|_| ControlClientError::Timeout)??;

        let response_env = ControlResponseEnvelope::decode(&response_bytes)?;
        if response_env.version != CONTROL_PROTOCOL_VERSION {
            return Err(ControlClientError::Remote(
                RemoteWireError::IncompatibleVersion,
            ));
        }
        if response_env.request_id.as_ref() != Some(&request_id) {
            return Err(ControlClientError::ProtocolViolation(
                "response request_id mismatch",
            ));
        }

        match response_env.result {
            ControlResponseResult::Ok {
                response:
                    ControlResponse::SubscriptionAccepted {
                        subscription_id,
                        baseline_cursor,
                        baseline,
                    },
            } => Ok((stream, subscription_id, baseline_cursor, baseline)),
            ControlResponseResult::Ok { .. } => {
                let _ = stream.send.finish();
                Err(ControlClientError::ProtocolViolation(
                    "expected subscriptionAccepted response",
                ))
            }
            ControlResponseResult::Err { error } => {
                let _ = stream.send.finish();
                Err(ControlClientError::Remote(error))
            }
        }
    }

    pub async fn send_payload(
        &self,
        payload: ControlRequest,
        deadline_ms: u64,
    ) -> Result<ControlResponse, ControlClientError> {
        let seq = self.next_seq.fetch_add(1, Ordering::Relaxed);
        let request_id = RequestId::from_u64(seq);
        let envelope = ControlRequestEnvelope::new(request_id.clone(), deadline_ms, payload);
        self.send_envelope_checked(request_id, &envelope).await
    }

    async fn send_envelope_checked(
        &self,
        request_id: RequestId,
        envelope: &ControlRequestEnvelope,
    ) -> Result<ControlResponse, ControlClientError> {
        let response_env = self.send_envelope(envelope).await?;

        if response_env.version != CONTROL_PROTOCOL_VERSION {
            return Err(ControlClientError::Remote(
                RemoteWireError::IncompatibleVersion,
            ));
        }
        if response_env.request_id.as_ref() != Some(&request_id) {
            return Err(ControlClientError::ProtocolViolation(
                "response request_id mismatch",
            ));
        }

        match response_env.result {
            ControlResponseResult::Ok { response } => Ok(response),
            ControlResponseResult::Err { error } => Err(ControlClientError::Remote(error)),
        }
    }

    pub async fn send_envelope(
        &self,
        envelope: &ControlRequestEnvelope,
    ) -> Result<ControlResponseEnvelope, ControlClientError> {
        let bytes = envelope.encode()?;
        let response_bytes = self
            .send_raw_frame(
                &bytes,
                Duration::from_millis(envelope.deadline_ms.saturating_add(1_000)),
            )
            .await?;
        let decoded = ControlResponseEnvelope::decode(&response_bytes)?;
        Ok(decoded)
    }

    /// Sends raw wire frame bytes and reads back the raw response frame bytes.
    pub async fn send_raw_frame(
        &self,
        raw_payload: &[u8],
        timeout: Duration,
    ) -> Result<Vec<u8>, ControlClientError> {
        tokio::time::timeout(timeout, async {
            let mut stream = self.connection.open_bi().await?;
            write_bounded_frame(&mut stream.send, raw_payload, MAX_FRAME_BYTES).await?;
            stream.send.finish()?;
            let reply = read_bounded_frame(&mut stream.recv, MAX_FRAME_BYTES).await?;
            Ok(reply)
        })
        .await
        .map_err(|_| ControlClientError::Timeout)?
    }
}
