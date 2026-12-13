use std::collections::{HashMap, VecDeque};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use tokio::sync::Notify;

use super::stream_wire::{
    reconcile_events_after_cursor, sanitize_and_truncate_log_line, RemoteLogSeverity,
    SubscriptionId,
};
use super::wire::{RemoteServerStatus, RemoteWireError, ServerMetrics};
use super::{HostCatalogSource, HostReadError};
use crate::ids::{PeerId, ServerId};
use crate::manager::CancelToken;
use crate::protocol::{MAX_LOG_QUEUE_LINES, MAX_SUBSCRIPTIONS_PER_PEER};

const DEFAULT_METRICS_SAMPLE_INTERVAL: Duration = Duration::from_secs(2);
const DEFAULT_STATUS_QUEUE_LEN: usize = 16;
const DEFAULT_MAX_CONSECUTIVE_DROPPED_LOGS: u64 = 1024;
const DEFAULT_WRITE_STALL_TIMEOUT: Duration = Duration::from_secs(2);

/// Configuration bounds and timing parameters for [`HostStreamHub`].
#[derive(Debug, Clone)]
pub struct HostStreamHubConfig {
    pub metrics_sample_interval: Duration,
    pub max_subscriptions_per_peer: usize,
    pub max_log_queue_lines: usize,
    pub max_status_queue_len: usize,
    pub max_consecutive_dropped_logs: u64,
    pub write_stall_timeout: Duration,
}

impl Default for HostStreamHubConfig {
    fn default() -> Self {
        Self {
            metrics_sample_interval: DEFAULT_METRICS_SAMPLE_INTERVAL,
            max_subscriptions_per_peer: MAX_SUBSCRIPTIONS_PER_PEER,
            max_log_queue_lines: MAX_LOG_QUEUE_LINES,
            max_status_queue_len: DEFAULT_STATUS_QUEUE_LEN,
            max_consecutive_dropped_logs: DEFAULT_MAX_CONSECUTIVE_DROPPED_LOGS,
            write_stall_timeout: DEFAULT_WRITE_STALL_TIMEOUT,
        }
    }
}

/// Queued live log entry after sanitization and bounded UTF-8 truncation.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct QueuedLogLine {
    pub severity: RemoteLogSeverity,
    pub text: String,
    pub truncated: bool,
}

/// Drained items from a [`LogSubscriptionHandle`].
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum LogDrainItem {
    Gap { dropped_count: u64 },
    Line(QueuedLogLine),
    SlowConsumerDisconnected,
}

/// Application-owned non-blocking hub managing remote status, metrics, and log subscriptions.
///
/// Publication methods (`publish_server_status`, `publish_server_log`) use short synchronous
/// mutex scopes with zero `.await` and zero I/O so local server processes and stdout/stderr
/// readers never block on remote viewers.
pub struct HostStreamHub {
    config: HostStreamHubConfig,
    inner: Mutex<HubInner>,
}

struct HubInner {
    next_sub_id: u64,
    next_slot_key: u64,
    next_event_cursor: u64,
    next_sampler_generation: u64,
    active_per_peer: HashMap<PeerId, HashMap<SubscriptionId, CancelToken>>,
    servers: HashMap<ServerId, ServerHubState>,
}

#[derive(Default)]
struct ServerHubState {
    status_subscribers: HashMap<u64, Arc<StatusSubSlot>>,
    log_subscribers: HashMap<u64, Arc<LogSubSlot>>,
    metrics_subscribers: HashMap<u64, Arc<MetricsSubSlot>>,
    metrics_sampler: Option<MetricsSamplerEntry>,
}

impl ServerHubState {
    fn is_empty(&self) -> bool {
        self.status_subscribers.is_empty()
            && self.log_subscribers.is_empty()
            && self.metrics_subscribers.is_empty()
            && self.metrics_sampler.is_none()
    }
}

struct MetricsSamplerEntry {
    generation: u64,
    cancel: CancelToken,
}

struct StatusSubSlot {
    queue: Mutex<VecDeque<(u64, RemoteServerStatus, bool)>>,
    notify: Notify,
}

struct MetricsSubSlot {
    latest: Mutex<Option<(u64, Option<ServerMetrics>, bool)>>,
    notify: Notify,
}

struct LogSubSlot {
    queue: Mutex<LogQueueState>,
    notify: Notify,
}

#[derive(Default)]
struct LogQueueState {
    lines: VecDeque<QueuedLogLine>,
    pending_dropped: u64,
    consecutive_dropped: u64,
    slow_disconnected: bool,
}

impl Default for HostStreamHub {
    fn default() -> Self {
        Self::new()
    }
}

impl HostStreamHub {
    pub fn new() -> Self {
        Self::with_config(HostStreamHubConfig::default())
    }

    pub fn with_config(config: HostStreamHubConfig) -> Self {
        Self {
            config,
            inner: Mutex::new(HubInner {
                next_sub_id: 1,
                next_slot_key: 1,
                next_event_cursor: 0,
                next_sampler_generation: 1,
                active_per_peer: HashMap::new(),
                servers: HashMap::new(),
            }),
        }
    }

    pub fn config(&self) -> &HostStreamHubConfig {
        &self.config
    }

    /// Attempts to reserve one per-peer subscription slot up to `max_subscriptions_per_peer`.
    pub fn acquire_peer_slot(
        self: &Arc<Self>,
        peer_id: &PeerId,
    ) -> Result<PeerSubscriptionLease, RemoteWireError> {
        let mut guard = self
            .inner
            .lock()
            .map_err(|_| RemoteWireError::StorageFailure)?;
        let current_count = guard.active_per_peer.get(peer_id).map_or(0, HashMap::len);
        if current_count >= self.config.max_subscriptions_per_peer {
            return Err(RemoteWireError::Busy);
        }

        let sub_seq = guard.next_sub_id;
        guard.next_sub_id = guard.next_sub_id.saturating_add(1);
        let subscription_id = SubscriptionId::from_u64(sub_seq);
        let cancel = CancelToken::new();

        guard
            .active_per_peer
            .entry(peer_id.clone())
            .or_default()
            .insert(subscription_id.clone(), cancel.clone());

        Ok(PeerSubscriptionLease {
            hub: Arc::clone(self),
            peer_id: peer_id.clone(),
            subscription_id,
            cancel,
        })
    }

    /// Cancels a specific active subscription belonging to `peer_id`.
    pub fn cancel_subscription(&self, peer_id: &PeerId, subscription_id: &SubscriptionId) -> bool {
        let Ok(guard) = self.inner.lock() else {
            return false;
        };
        let Some(peer_subs) = guard.active_per_peer.get(peer_id) else {
            return false;
        };
        let Some(cancel) = peer_subs.get(subscription_id) else {
            return false;
        };
        cancel.cancel();
        true
    }

    /// Cancels all active subscriptions belonging to `peer_id`.
    pub fn retire_peer(&self, peer_id: &PeerId) -> usize {
        let Ok(guard) = self.inner.lock() else {
            return 0;
        };
        let Some(peer_subs) = guard.active_per_peer.get(peer_id) else {
            return 0;
        };
        for cancel in peer_subs.values() {
            cancel.cancel();
        }
        peer_subs.len()
    }

    /// Cancels all active subscriptions and metrics samplers on host shutdown.
    pub fn shutdown(&self) {
        let Ok(mut guard) = self.inner.lock() else {
            return;
        };
        for peer_subs in guard.active_per_peer.values() {
            for cancel in peer_subs.values() {
                cancel.cancel();
            }
        }
        for server in guard.servers.values_mut() {
            if let Some(sampler) = server.metrics_sampler.take() {
                sampler.cancel.cancel();
            }
        }
    }

    pub fn active_subscription_count_for_peer(&self, peer_id: &PeerId) -> usize {
        self.inner
            .lock()
            .ok()
            .and_then(|guard| guard.active_per_peer.get(peer_id).map(HashMap::len))
            .unwrap_or(0)
    }

    pub fn active_metrics_sampler_count(&self) -> usize {
        self.inner.lock().ok().map_or(0, |guard| {
            guard
                .servers
                .values()
                .filter(|s| s.metrics_sampler.is_some())
                .count()
        })
    }

    pub fn has_active_metrics_sampler(&self, server_id: &ServerId) -> bool {
        self.inner.lock().ok().is_some_and(|guard| {
            guard
                .servers
                .get(server_id)
                .is_some_and(|s| s.metrics_sampler.is_some())
        })
    }

    /// Registers a status subscriber and captures `baseline_cursor` atomically BEFORE
    /// reading any baseline snapshot.
    pub fn register_status_subscription(
        self: &Arc<Self>,
        server_id: &ServerId,
    ) -> Result<(StatusSubscriptionHandle, u64), RemoteWireError> {
        let mut guard = self
            .inner
            .lock()
            .map_err(|_| RemoteWireError::StorageFailure)?;
        let baseline_cursor = guard.next_event_cursor;
        let slot_key = guard.next_slot_key;
        guard.next_slot_key = guard.next_slot_key.saturating_add(1);

        let slot = Arc::new(StatusSubSlot {
            queue: Mutex::new(VecDeque::new()),
            notify: Notify::new(),
        });
        guard
            .servers
            .entry(server_id.clone())
            .or_default()
            .status_subscribers
            .insert(slot_key, Arc::clone(&slot));

        Ok((
            StatusSubscriptionHandle {
                hub: Arc::clone(self),
                server_id: server_id.clone(),
                slot_key,
                slot,
            },
            baseline_cursor,
        ))
    }

    /// Registers a metrics subscriber, captures `baseline_cursor`, and starts a shared
    /// per-server sampler if none is currently running for `server_id`.
    pub fn register_metrics_subscription(
        self: &Arc<Self>,
        server_id: &ServerId,
        catalog: Arc<dyn HostCatalogSource>,
    ) -> Result<(MetricsSubscriptionHandle, u64), RemoteWireError> {
        let (baseline_cursor, slot_key, slot, spawn_sampler) = {
            let mut guard = self
                .inner
                .lock()
                .map_err(|_| RemoteWireError::StorageFailure)?;
            let baseline_cursor = guard.next_event_cursor;
            let slot_key = guard.next_slot_key;
            guard.next_slot_key = guard.next_slot_key.saturating_add(1);
            let sampler_gen = guard.next_sampler_generation;

            let slot = Arc::new(MetricsSubSlot {
                latest: Mutex::new(None),
                notify: Notify::new(),
            });

            let server = guard.servers.entry(server_id.clone()).or_default();
            server
                .metrics_subscribers
                .insert(slot_key, Arc::clone(&slot));

            let spawn_sampler = if server.metrics_sampler.is_none() {
                guard.next_sampler_generation = sampler_gen.saturating_add(1);
                let cancel = CancelToken::new();
                guard
                    .servers
                    .get_mut(server_id)
                    .expect("server entry inserted")
                    .metrics_sampler = Some(MetricsSamplerEntry {
                    generation: sampler_gen,
                    cancel: cancel.clone(),
                });
                Some((sampler_gen, cancel))
            } else {
                None
            };

            (baseline_cursor, slot_key, slot, spawn_sampler)
        };

        if let Some((generation, cancel)) = spawn_sampler {
            let hub = Arc::clone(self);
            let server_id_owned = server_id.clone();
            let interval = self.config.metrics_sample_interval;
            tokio::spawn(async move {
                run_shared_metrics_sampler(
                    server_id_owned,
                    generation,
                    cancel,
                    interval,
                    catalog,
                    hub,
                )
                .await;
            });
        }

        Ok((
            MetricsSubscriptionHandle {
                hub: Arc::clone(self),
                server_id: server_id.clone(),
                slot_key,
                slot,
            },
            baseline_cursor,
        ))
    }

    /// Registers a live-only log subscriber for `server_id`.
    pub fn register_log_subscription(
        self: &Arc<Self>,
        server_id: &ServerId,
    ) -> Result<(LogSubscriptionHandle, u64), RemoteWireError> {
        let mut guard = self
            .inner
            .lock()
            .map_err(|_| RemoteWireError::StorageFailure)?;
        let baseline_cursor = guard.next_event_cursor;
        let slot_key = guard.next_slot_key;
        guard.next_slot_key = guard.next_slot_key.saturating_add(1);

        let slot = Arc::new(LogSubSlot {
            queue: Mutex::new(LogQueueState::default()),
            notify: Notify::new(),
        });
        guard
            .servers
            .entry(server_id.clone())
            .or_default()
            .log_subscribers
            .insert(slot_key, Arc::clone(&slot));

        Ok((
            LogSubscriptionHandle {
                hub: Arc::clone(self),
                server_id: server_id.clone(),
                slot_key,
                slot,
            },
            baseline_cursor,
        ))
    }

    /// Non-blocking publication of a server lifecycle status transition.
    pub fn publish_server_status(&self, server_id: &ServerId, status: RemoteServerStatus) {
        let (cursor, slots): (u64, Vec<Arc<StatusSubSlot>>) = {
            let Ok(mut guard) = self.inner.lock() else {
                return;
            };
            guard.next_event_cursor = guard.next_event_cursor.saturating_add(1);
            let cursor = guard.next_event_cursor;
            let Some(server) = guard.servers.get(server_id) else {
                return;
            };
            let slots = server.status_subscribers.values().cloned().collect();
            (cursor, slots)
        };

        let max_len = self.config.max_status_queue_len.max(1);
        for slot in slots {
            if let Ok(mut queue) = slot.queue.lock() {
                if queue.len() >= max_len {
                    queue.pop_front();
                    queue.push_back((cursor, status, true));
                } else {
                    queue.push_back((cursor, status, false));
                }
            }
            slot.notify.notify_one();
        }
    }

    /// Non-blocking publication of a single live server log line.
    ///
    /// Truncates lines exceeding [`crate::protocol::MAX_LOG_LINE_BYTES`] on a UTF-8 boundary,
    /// caps per-subscriber queues at `max_log_queue_lines`, tracks dropped counts for `LogGap`,
    /// and flags persistently slow readers for disconnection without ever blocking the caller.
    pub fn publish_server_log(&self, server_id: &ServerId, level: &str, raw_line: &str) {
        let slots: Vec<Arc<LogSubSlot>> = {
            let Ok(guard) = self.inner.lock() else {
                return;
            };
            let Some(server) = guard.servers.get(server_id) else {
                return;
            };
            if server.log_subscribers.is_empty() {
                return;
            }
            server.log_subscribers.values().cloned().collect()
        };

        let (text, truncated) = sanitize_and_truncate_log_line(raw_line);
        let severity = RemoteLogSeverity::from_level_str(level);
        let max_lines = self.config.max_log_queue_lines.max(1);
        let max_drops = self.config.max_consecutive_dropped_logs.max(1);

        for slot in slots {
            if let Ok(mut queue) = slot.queue.lock() {
                if queue.slow_disconnected {
                    continue;
                }
                if queue.lines.len() >= max_lines {
                    queue.lines.pop_front();
                    queue.pending_dropped = queue.pending_dropped.saturating_add(1);
                    queue.consecutive_dropped = queue.consecutive_dropped.saturating_add(1);
                    if queue.consecutive_dropped >= max_drops {
                        queue.slow_disconnected = true;
                        queue.lines.clear();
                        drop(queue);
                        slot.notify.notify_one();
                        continue;
                    }
                }
                queue.lines.push_back(QueuedLogLine {
                    severity,
                    text: text.clone(),
                    truncated,
                });
            }
            slot.notify.notify_one();
        }
    }

    fn publish_metrics_sample(
        &self,
        server_id: &ServerId,
        sampler_generation: u64,
        sample: Option<ServerMetrics>,
    ) {
        let (cursor, slots): (u64, Vec<Arc<MetricsSubSlot>>) = {
            let Ok(mut guard) = self.inner.lock() else {
                return;
            };
            guard.next_event_cursor = guard.next_event_cursor.saturating_add(1);
            let cursor = guard.next_event_cursor;
            let Some(server) = guard.servers.get(server_id) else {
                return;
            };
            let Some(ref active) = server.metrics_sampler else {
                return;
            };
            if active.generation != sampler_generation || active.cancel.is_cancelled() {
                return;
            }
            let slots = server.metrics_subscribers.values().cloned().collect();
            (cursor, slots)
        };

        for slot in slots {
            if let Ok(mut latest) = slot.latest.lock() {
                let coalesced = latest.is_some();
                *latest = Some((cursor, sample.clone(), coalesced));
            }
            slot.notify.notify_one();
        }
    }
}

async fn run_shared_metrics_sampler(
    server_id: ServerId,
    generation: u64,
    cancel: CancelToken,
    interval: Duration,
    catalog: Arc<dyn HostCatalogSource>,
    hub: Arc<HostStreamHub>,
) {
    let start = tokio::time::Instant::now() + interval;
    let mut ticker = tokio::time::interval_at(start, interval);
    ticker.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Delay);

    loop {
        tokio::select! {
            biased;
            _ = cancel.cancelled() => break,
            _ = ticker.tick() => {}
        }
        if cancel.is_cancelled() {
            break;
        }
        let sample = match catalog.get_server_metrics(&server_id).await {
            Ok(metrics) if metrics.validate().is_ok() => Some(metrics),
            Ok(_) | Err(HostReadError::Unavailable | HostReadError::NotFound) => None,
            Err(_) => continue,
        };
        if cancel.is_cancelled() {
            break;
        }
        hub.publish_metrics_sample(&server_id, generation, sample);
    }
}

/// RAII lease reserving one per-peer subscription slot in [`HostStreamHub`].
pub struct PeerSubscriptionLease {
    hub: Arc<HostStreamHub>,
    peer_id: PeerId,
    subscription_id: SubscriptionId,
    cancel: CancelToken,
}

impl PeerSubscriptionLease {
    pub fn subscription_id(&self) -> &SubscriptionId {
        &self.subscription_id
    }

    pub fn cancel_token(&self) -> &CancelToken {
        &self.cancel
    }
}

impl Drop for PeerSubscriptionLease {
    fn drop(&mut self) {
        self.cancel.cancel();
        if let Ok(mut guard) = self.hub.inner.lock() {
            if let Some(peer_subs) = guard.active_per_peer.get_mut(&self.peer_id) {
                peer_subs.remove(&self.subscription_id);
                if peer_subs.is_empty() {
                    guard.active_per_peer.remove(&self.peer_id);
                }
            }
        }
    }
}

/// RAII handle owning one active status subscription slot.
pub struct StatusSubscriptionHandle {
    hub: Arc<HostStreamHub>,
    server_id: ServerId,
    slot_key: u64,
    slot: Arc<StatusSubSlot>,
}

impl StatusSubscriptionHandle {
    pub fn drain_after_cursor(&self, baseline_cursor: u64) -> Vec<(RemoteServerStatus, bool)> {
        let Ok(mut queue) = self.slot.queue.lock() else {
            return Vec::new();
        };
        let drained: Vec<(u64, (RemoteServerStatus, bool))> = queue
            .drain(..)
            .map(|(cursor, status, coalesced)| (cursor, (status, coalesced)))
            .collect();
        reconcile_events_after_cursor(baseline_cursor, drained)
            .into_iter()
            .map(|(_, item)| item)
            .collect()
    }

    pub async fn notified(&self) {
        self.slot.notify.notified().await;
    }
}

impl Drop for StatusSubscriptionHandle {
    fn drop(&mut self) {
        if let Ok(mut guard) = self.hub.inner.lock() {
            if let Some(server) = guard.servers.get_mut(&self.server_id) {
                server.status_subscribers.remove(&self.slot_key);
                if server.is_empty() {
                    guard.servers.remove(&self.server_id);
                }
            }
        }
    }
}

/// RAII handle owning one active metrics subscription slot and refcounting the shared sampler.
pub struct MetricsSubscriptionHandle {
    hub: Arc<HostStreamHub>,
    server_id: ServerId,
    slot_key: u64,
    slot: Arc<MetricsSubSlot>,
}

impl MetricsSubscriptionHandle {
    pub fn take_after_cursor(&self, baseline_cursor: u64) -> Option<(Option<ServerMetrics>, bool)> {
        let Ok(mut latest) = self.slot.latest.lock() else {
            return None;
        };
        let (cursor, sample, coalesced) = latest.take()?;
        if cursor <= baseline_cursor {
            return None;
        }
        Some((sample, coalesced))
    }

    pub async fn notified(&self) {
        self.slot.notify.notified().await;
    }
}

impl Drop for MetricsSubscriptionHandle {
    fn drop(&mut self) {
        if let Ok(mut guard) = self.hub.inner.lock() {
            if let Some(server) = guard.servers.get_mut(&self.server_id) {
                server.metrics_subscribers.remove(&self.slot_key);
                if server.metrics_subscribers.is_empty() {
                    if let Some(sampler) = server.metrics_sampler.take() {
                        sampler.cancel.cancel();
                    }
                }
                if server.is_empty() {
                    guard.servers.remove(&self.server_id);
                }
            }
        }
    }
}

/// RAII handle owning one active live-only log subscription slot.
pub struct LogSubscriptionHandle {
    hub: Arc<HostStreamHub>,
    server_id: ServerId,
    slot_key: u64,
    slot: Arc<LogSubSlot>,
}

impl LogSubscriptionHandle {
    pub fn drain_next(&self) -> Option<LogDrainItem> {
        let Ok(mut queue) = self.slot.queue.lock() else {
            return None;
        };
        if queue.slow_disconnected {
            return Some(LogDrainItem::SlowConsumerDisconnected);
        }
        if queue.pending_dropped > 0 {
            let dropped = std::mem::take(&mut queue.pending_dropped);
            return Some(LogDrainItem::Gap {
                dropped_count: dropped,
            });
        }
        let line = queue.lines.pop_front()?;
        queue.consecutive_dropped = 0;
        Some(LogDrainItem::Line(line))
    }

    pub fn queued_len(&self) -> usize {
        self.slot.queue.lock().map_or(0, |queue| queue.lines.len())
    }

    pub async fn notified(&self) {
        self.slot.notify.notified().await;
    }
}

impl Drop for LogSubscriptionHandle {
    fn drop(&mut self) {
        if let Ok(mut guard) = self.hub.inner.lock() {
            if let Some(server) = guard.servers.get_mut(&self.server_id) {
                server.log_subscribers.remove(&self.slot_key);
                if server.is_empty() {
                    guard.servers.remove(&self.server_id);
                }
            }
        }
    }
}
