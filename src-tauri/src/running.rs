//! Remembers the games and servers Ingot started, so they can be found again after
//! Ingot closes: games are re-attached, servers left running without a console are
//! offered to be stopped.

use serde::{Deserialize, Serialize};
use std::path::PathBuf;
use std::sync::Mutex;
use tauri::{AppHandle, Manager, Runtime};

pub use ingot_core::process::{is_alive, process_start, Entry};

/// A server that keeps Ingot from simply quitting
#[derive(Debug, Clone, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct BusyServer {
    pub server_id: String,
    pub name: String,
    /// Sleeping: no process to stop, but it can only wake while Ingot runs
    pub sleeping: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct QuitRequest {
    pub servers: Vec<BusyServer>,
    /// Games keep running when Ingot quits, and are picked up again when it opens
    #[specta(type = i32)]
    pub games: u32,
}

/// A server still running from before Ingot last closed: its console is gone
#[derive(Debug, Clone, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct LeftoverServer {
    pub server_id: String,
    pub name: String,
    #[specta(type = i32)]
    pub pid: u32,
    #[specta(type = i32)]
    pub started_at: u64,
}

#[derive(Debug, Clone, Copy, PartialEq)]
pub enum Kind {
    Game,
    Server,
}

#[derive(Default, Serialize, Deserialize)]
struct Registry {
    #[serde(default)]
    games: Vec<Entry>,
    #[serde(default)]
    servers: Vec<Entry>,
}

impl Registry {
    fn list(&mut self, kind: Kind) -> &mut Vec<Entry> {
        match kind {
            Kind::Game => &mut self.games,
            Kind::Server => &mut self.servers,
        }
    }
}

static LOCK: Mutex<()> = Mutex::new(());

fn path<R: Runtime>(app: &AppHandle<R>) -> Option<PathBuf> {
    app.path()
        .app_data_dir()
        .ok()
        .map(|d| d.join("running.json"))
}

fn read(path: &PathBuf) -> Registry {
    std::fs::read_to_string(path)
        .ok()
        .and_then(|s| serde_json::from_str(&s).ok())
        .unwrap_or_default()
}

fn update<R: Runtime>(app: &AppHandle<R>, f: impl FnOnce(&mut Registry)) {
    let Some(path) = path(app) else { return };
    let _guard = LOCK.lock().unwrap_or_else(|e| e.into_inner());
    let mut registry = read(&path);
    f(&mut registry);
    let Ok(data) = serde_json::to_string_pretty(&registry) else {
        return;
    };
    let tmp = path.with_extension("json.tmp");
    if std::fs::write(&tmp, data).is_ok() {
        let _ = std::fs::rename(&tmp, &path);
    }
}

/// Remembers a process Ingot just started
pub fn add<R: Runtime>(app: &AppHandle<R>, kind: Kind, id: &str, pid: u32, started_at: u64) {
    let Some(proc_start) = process_start(pid) else {
        return;
    };
    let entry = Entry {
        id: id.to_string(),
        pid,
        started_at,
        proc_start,
    };
    update(app, |r| {
        let list = r.list(kind);
        match kind {
            Kind::Game => list.retain(|e| !(e.id == entry.id && e.pid == entry.pid)),
            Kind::Server => list.retain(|e| e.id != entry.id),
        }
        list.push(entry);
    });
}

/// Forgets a process once it has exited (only that process: the id may have been started again)
pub fn remove<R: Runtime>(app: &AppHandle<R>, kind: Kind, id: &str, pid: u32) {
    update(app, |r| {
        r.list(kind).retain(|e| !(e.id == id && e.pid == pid))
    });
}

pub fn load<R: Runtime>(app: &AppHandle<R>, kind: Kind) -> Vec<Entry> {
    let Some(path) = path(app) else {
        return Vec::new();
    };
    let _guard = LOCK.lock().unwrap_or_else(|e| e.into_inner());
    read(&path).list(kind).clone()
}

/// A completed stop may only acknowledge the saved incarnation that it owned.
pub(crate) fn remove_original<R: Runtime>(app: &AppHandle<R>, kind: Kind, original: &Entry) {
    update(app, |registry| {
        remove_original_entry(registry.list(kind), original)
    });
}

fn remove_original_entry(entries: &mut Vec<Entry>, original: &Entry) {
    entries.retain(|entry| {
        entry.id != original.id
            || entry.pid != original.pid
            || entry.proc_start != original.proc_start
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn acknowledging_termination_preserves_reused_pid_and_replacement_server() {
        let original = Entry {
            id: "server".into(),
            pid: 10,
            started_at: 20,
            proc_start: 30,
        };
        let reused = Entry {
            proc_start: 31,
            ..original.clone()
        };
        let replacement = Entry {
            pid: 11,
            ..original.clone()
        };
        let mut entries = vec![original.clone(), reused.clone(), replacement.clone()];
        remove_original_entry(&mut entries, &original);
        assert_eq!(entries, vec![reused, replacement]);
    }
}
