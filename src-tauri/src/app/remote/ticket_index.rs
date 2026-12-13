use std::collections::HashMap;
use std::fs;
use std::path::{Path, PathBuf};

use ingot_remote::{LocalTrustStorage, OperationId, OperationTicket, PeerId, TrustStorageBackend};
use serde::{Deserialize, Serialize};
use thiserror::Error;

const TICKET_INDEX_VERSION: u32 = 1;
const MAX_DURABLE_TICKETS: usize = 16_384;
const COMPACTION_TARGET: usize = MAX_DURABLE_TICKETS / 4;

#[derive(Debug, Error)]
pub(super) enum TicketIndexError {
    #[error("operation index is full and no timestamped identities can be compacted")]
    Full,
    #[error("operation identity expired from the durable index")]
    Expired,
    #[error("operation identity index is unavailable: {0}")]
    Unavailable(String),
}

#[derive(Debug, Default)]
pub(super) struct TicketIndex {
    path: Option<PathBuf>,
    loaded: bool,
    tickets: HashMap<(PeerId, OperationId), OperationTicket>,
    watermarks: HashMap<PeerId, u64>,
}

#[derive(Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct TicketIndexSnapshot {
    version: u32,
    tickets: Vec<TicketIndexEntry>,
    watermarks: Vec<TicketWatermark>,
}

#[derive(Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct TicketIndexEntry {
    peer_id: PeerId,
    client_operation_id: OperationId,
    ticket: OperationTicket,
}

#[derive(Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct TicketWatermark {
    peer_id: PeerId,
    timestamp_ms: u64,
}

impl TicketIndex {
    pub(super) fn new(path: Option<PathBuf>) -> Self {
        Self {
            path,
            loaded: false,
            tickets: HashMap::new(),
            watermarks: HashMap::new(),
        }
    }

    pub(super) fn load(&mut self) -> Result<(), TicketIndexError> {
        if self.loaded {
            return Ok(());
        }
        let Some(path) = self.path.as_deref() else {
            self.loaded = true;
            return Ok(());
        };
        let snapshot = read_snapshot(path)?;
        let mut tickets = HashMap::new();
        for entry in snapshot.tickets {
            let key = (entry.peer_id, entry.client_operation_id);
            if let Some(previous) = tickets.get(&key) {
                if previous != &entry.ticket {
                    return Err(TicketIndexError::Unavailable(
                        "operation index contains conflicting identities".to_owned(),
                    ));
                }
                continue;
            }
            tickets.insert(key, entry.ticket);
        }
        let mut watermarks = HashMap::new();
        for watermark in snapshot.watermarks {
            let current = watermarks.entry(watermark.peer_id).or_insert(0u64);
            *current = (*current).max(watermark.timestamp_ms);
        }
        self.tickets = tickets;
        self.watermarks = watermarks;
        self.tickets.retain(
            |(peer_id, operation_id), _| match self.watermarks.get(peer_id) {
                Some(watermark) => client_operation_timestamp(operation_id)
                    .is_none_or(|timestamp| timestamp > *watermark),
                None => true,
            },
        );
        self.loaded = true;
        Ok(())
    }

    pub(super) fn get(
        &self,
        peer_id: &PeerId,
        client_operation_id: &OperationId,
    ) -> Option<OperationTicket> {
        self.tickets
            .get(&(peer_id.clone(), client_operation_id.clone()))
            .cloned()
    }

    pub(super) fn check_new_identity(
        &self,
        peer_id: &PeerId,
        client_operation_id: &OperationId,
    ) -> Result<(), TicketIndexError> {
        if self.get(peer_id, client_operation_id).is_some() {
            return Ok(());
        }
        self.reject_expired_identity(peer_id, client_operation_id)
    }

    pub(super) fn resolve_or_insert(
        &mut self,
        peer_id: PeerId,
        client_operation_id: OperationId,
        issued_ticket: OperationTicket,
    ) -> Result<OperationTicket, TicketIndexError> {
        if let Some(existing) = self.get(&peer_id, &client_operation_id) {
            return Ok(existing);
        }
        self.check_new_identity(&peer_id, &client_operation_id)?;

        let mut next = self.clone_state();
        if next.tickets.len() >= MAX_DURABLE_TICKETS {
            next.compact()?;
        }
        next.check_new_identity(&peer_id, &client_operation_id)?;
        if next.tickets.len() >= MAX_DURABLE_TICKETS {
            return Err(TicketIndexError::Full);
        }
        next.tickets
            .insert((peer_id, client_operation_id), issued_ticket.clone());
        next.persist()?;
        *self = next;
        Ok(issued_ticket)
    }

    fn reject_expired_identity(
        &self,
        peer_id: &PeerId,
        client_operation_id: &OperationId,
    ) -> Result<(), TicketIndexError> {
        let Some(watermark) = self.watermarks.get(peer_id) else {
            return Ok(());
        };
        if client_operation_timestamp(client_operation_id)
            .is_some_and(|timestamp| timestamp > *watermark)
        {
            return Ok(());
        }
        Err(TicketIndexError::Expired)
    }

    fn compact(&mut self) -> Result<(), TicketIndexError> {
        let mut timestamped: Vec<(PeerId, u64)> = self
            .tickets
            .keys()
            .filter_map(|(peer_id, operation_id)| {
                client_operation_timestamp(operation_id)
                    .map(|timestamp| (peer_id.clone(), timestamp))
            })
            .collect();
        timestamped.sort_by_key(|(_, timestamp)| *timestamp);
        if timestamped.is_empty() {
            return Err(TicketIndexError::Full);
        }

        let mut raised_watermarks = HashMap::new();
        for (peer_id, timestamp) in timestamped.into_iter().take(COMPACTION_TARGET) {
            let watermark = raised_watermarks.entry(peer_id).or_insert(0u64);
            *watermark = (*watermark).max(timestamp);
        }
        for (peer_id, timestamp) in raised_watermarks {
            let current_watermark = self.watermarks.get(&peer_id).copied().unwrap_or_default();
            let next_watermark = current_watermark.max(timestamp);
            self.watermarks.insert(peer_id.clone(), next_watermark);
            self.tickets.retain(|(entry_peer, operation_id), _| {
                if entry_peer != &peer_id {
                    return true;
                }
                client_operation_timestamp(operation_id)
                    .is_none_or(|created_at| created_at > next_watermark)
            });
        }
        Ok(())
    }

    fn clone_state(&self) -> Self {
        Self {
            path: self.path.clone(),
            loaded: self.loaded,
            tickets: self.tickets.clone(),
            watermarks: self.watermarks.clone(),
        }
    }

    fn persist(&self) -> Result<(), TicketIndexError> {
        let Some(path) = self.path.as_deref() else {
            return Ok(());
        };
        let snapshot = TicketIndexSnapshot {
            version: TICKET_INDEX_VERSION,
            tickets: self
                .tickets
                .iter()
                .map(
                    |((peer_id, client_operation_id), ticket)| TicketIndexEntry {
                        peer_id: peer_id.clone(),
                        client_operation_id: client_operation_id.clone(),
                        ticket: ticket.clone(),
                    },
                )
                .collect(),
            watermarks: self
                .watermarks
                .iter()
                .map(|(peer_id, timestamp_ms)| TicketWatermark {
                    peer_id: peer_id.clone(),
                    timestamp_ms: *timestamp_ms,
                })
                .collect(),
        };
        let bytes = serde_json::to_vec(&snapshot)
            .map_err(|error| TicketIndexError::Unavailable(error.to_string()))?;
        write_snapshot(path, &bytes)
    }
}

fn read_snapshot(path: &Path) -> Result<TicketIndexSnapshot, TicketIndexError> {
    let bytes = match fs::read(path) {
        Ok(bytes) => bytes,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => {
            return Ok(TicketIndexSnapshot {
                version: TICKET_INDEX_VERSION,
                tickets: Vec::new(),
                watermarks: Vec::new(),
            });
        }
        Err(error) => {
            return Err(TicketIndexError::Unavailable(format!(
                "could not read operation index: {error}"
            )));
        }
    };
    let snapshot: TicketIndexSnapshot = serde_json::from_slice(&bytes).map_err(|error| {
        TicketIndexError::Unavailable(format!("operation index contains invalid data: {error}"))
    })?;
    if snapshot.version != TICKET_INDEX_VERSION {
        return Err(TicketIndexError::Unavailable(
            "operation index version is unsupported".to_owned(),
        ));
    }
    if snapshot.tickets.len() > MAX_DURABLE_TICKETS {
        return Err(TicketIndexError::Unavailable(
            "operation index exceeds its supported capacity".to_owned(),
        ));
    }
    Ok(snapshot)
}

fn write_snapshot(path: &Path, bytes: &[u8]) -> Result<(), TicketIndexError> {
    let parent = path
        .parent()
        .filter(|parent| !parent.as_os_str().is_empty())
        .unwrap_or_else(|| Path::new("."));
    let file_name = path
        .file_name()
        .and_then(|name| name.to_str())
        .unwrap_or("client-operation-tickets");
    let backend = LocalTrustStorage;
    backend
        .ensure_dir(parent)
        .map_err(storage_error("create index directory"))?;
    let mut staged = backend
        .stage_temp(parent, file_name)
        .map_err(storage_error("stage index"))?;
    backend
        .write_staged(&mut staged, bytes)
        .map_err(storage_error("write index"))?;
    backend
        .flush_staged(&mut staged)
        .map_err(storage_error("flush index"))?;
    backend
        .replace_staged(staged, path)
        .map_err(storage_error("replace index"))
}

fn storage_error(operation: &'static str) -> impl FnOnce(std::io::Error) -> TicketIndexError {
    move |error| TicketIndexError::Unavailable(format!("could not {operation}: {error}"))
}

fn client_operation_timestamp(operation_id: &OperationId) -> Option<u64> {
    let (timestamp, _) = operation_id.as_str().split_once('-')?;
    if timestamp.len() != 13 || !timestamp.bytes().all(|byte| byte.is_ascii_digit()) {
        return None;
    }
    timestamp.parse().ok()
}

#[cfg(test)]
mod tests {
    use super::*;
    use ingot_remote::{OperationHmacKey, OperationId};

    fn make_ticket(peer_id: &PeerId, operation_id: &str, seq: u64) -> OperationTicket {
        OperationTicket::issue(
            &OperationHmacKey::from_bytes([7; 32]),
            peer_id.clone(),
            OperationId::new(operation_id).unwrap(),
            seq,
            1_700_000_000_000 + seq,
            1_700_000_300_000 + seq,
        )
    }

    #[test]
    fn reload_keeps_identity_mapping_and_watermark_rejects_pruned_ids() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("tickets.json");
        let peer_id = PeerId::new("03".repeat(32)).unwrap();
        let host_peer_id = PeerId::new("04".repeat(32)).unwrap();
        let operation_id = OperationId::new("1700000000000-random-a").unwrap();
        let ticket = make_ticket(&host_peer_id, "host-issued-1", 1);
        assert_ne!(peer_id, ticket.peer_id);
        let mut index = TicketIndex::new(Some(path.clone()));
        index.load().unwrap();
        assert_eq!(
            index
                .resolve_or_insert(peer_id.clone(), operation_id.clone(), ticket.clone())
                .unwrap(),
            ticket
        );

        let mut reopened = TicketIndex::new(Some(path.clone()));
        reopened.load().unwrap();
        assert_eq!(reopened.get(&peer_id, &operation_id), Some(ticket.clone()));
        reopened.compact().unwrap();
        reopened.persist().unwrap();

        let mut compacted = TicketIndex::new(Some(path));
        compacted.load().unwrap();
        assert!(compacted.get(&peer_id, &operation_id).is_none());
        assert!(matches!(
            compacted.resolve_or_insert(peer_id.clone(), operation_id.clone(), ticket),
            Err(TicketIndexError::Expired)
        ));
        let newer = OperationId::new("1700000000001-random-b").unwrap();
        compacted.check_new_identity(&peer_id, &newer).unwrap();
        compacted
            .check_new_identity(&host_peer_id, &operation_id)
            .unwrap();
    }

    #[test]
    fn failed_persistence_does_not_publish_a_ticket_and_corruption_is_preserved() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("tickets.json");
        let mut index = TicketIndex::new(Some(path.clone()));
        index.load().unwrap();
        fs::create_dir(&path).unwrap();
        let peer = PeerId::new("04".repeat(32)).unwrap();
        let id = OperationId::new("1700000000000-failed").unwrap();
        let ticket = make_ticket(&peer, "uncommitted", 3);
        assert!(matches!(
            index.resolve_or_insert(peer.clone(), id.clone(), ticket),
            Err(TicketIndexError::Unavailable(_))
        ));
        assert!(index.get(&peer, &id).is_none());

        let corrupt = dir.path().join("corrupt.json");
        fs::write(&corrupt, b"{").unwrap();
        let mut damaged = TicketIndex::new(Some(corrupt.clone()));
        assert!(matches!(
            damaged.load(),
            Err(TicketIndexError::Unavailable(_))
        ));
        assert_eq!(fs::read(corrupt).unwrap(), b"{");
    }
}
