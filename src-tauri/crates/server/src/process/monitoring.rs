use super::console::{
    clean_console_line, extract_player_keyword, parse_bedrock_connected, parse_bedrock_disconnected,
};
use super::lifecycle::ServerLifecycleHooks;
use super::manager::ServerProcessManager;
use crate::config::{ServerCoreType, ServerLogEvent, ServerStatus, ServerStatusEvent};
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::{Duration, SystemTime};
use tokio::io::{AsyncBufReadExt, BufReader};
use tokio::process::{Child, ChildStderr, ChildStdout};
use tokio::sync::Mutex;

pub(crate) struct StdoutReaderContext {
    pub(crate) stdout: ChildStdout,
    pub(crate) server_id: String,
    pub(crate) server_dir: PathBuf,
    pub(crate) ready: Arc<std::sync::atomic::AtomicBool>,
    pub(crate) line_tx: tokio::sync::broadcast::Sender<String>,
    pub(crate) pending_queries: Arc<std::sync::atomic::AtomicUsize>,
    pub(crate) log_history: Arc<Mutex<Vec<String>>>,
    pub(crate) online_players: Arc<Mutex<Vec<String>>>,
    pub(crate) player_xuids: Arc<Mutex<HashMap<String, String>>>,
    pub(crate) on_log: Arc<dyn Fn(ServerLogEvent) + Send + Sync + 'static>,
}

pub(crate) fn spawn_stdout_reader(ctx: StdoutReaderContext) -> tokio::task::JoinHandle<()> {
    let StdoutReaderContext {
        stdout,
        server_id,
        server_dir,
        ready,
        line_tx,
        pending_queries,
        log_history,
        online_players,
        player_xuids,
        on_log,
    } = ctx;
    tokio::spawn(async move {
        let mut lines = BufReader::new(stdout).lines();
        while let Ok(Some(raw)) = lines.next_line().await {
            let line = clean_console_line(&raw);
            if (line.contains("Done (") && line.contains("For help"))
                || line.contains("Server started")
            {
                ready.store(true, std::sync::atomic::Ordering::SeqCst);
                ingot_artifacts::crash::first_start_ok(&server_dir);
            }
            let _ = line_tx.send(line.clone());
            if pending_queries.load(std::sync::atomic::Ordering::SeqCst) > 0
                && super::console::is_query_reply(&line)
            {
                continue;
            }

            let level = if line.contains("WARN]") || line.contains("WARN:") {
                "warn".to_string()
            } else if line.contains("ERROR]")
                || line.contains("ERROR:")
                || line.contains("Exception:")
            {
                "error".to_string()
            } else {
                "info".to_string()
            };

            process_player_events(&line, &online_players, &player_xuids).await;

            {
                let mut guard = log_history.lock().await;
                guard.push(line.clone());
                if guard.len() > 1000 {
                    guard.remove(0);
                }
            }

            on_log(ServerLogEvent {
                server_id: server_id.clone(),
                line,
                level,
            });
        }

        let mut guard = online_players.lock().await;
        guard.clear();
        let mut x_guard = player_xuids.lock().await;
        x_guard.clear();
    })
}

async fn process_player_events(
    line: &str,
    online_players: &Mutex<Vec<String>>,
    player_xuids: &Mutex<HashMap<String, String>>,
) {
    if line.contains("joined the game") {
        if let Some(name) = extract_player_keyword(line, " joined the game") {
            let mut guard = online_players.lock().await;
            if !guard.contains(&name) {
                guard.push(name);
            }
        }
    } else if line.contains("left the game") {
        if let Some(name) = extract_player_keyword(line, " left the game") {
            let mut guard = online_players.lock().await;
            guard.retain(|p| p != &name);
        }
    } else if line.contains("Player connected: ") {
        if let Some((name, xuid_opt)) = parse_bedrock_connected(line) {
            let mut guard = online_players.lock().await;
            if !guard.contains(&name) {
                guard.push(name.clone());
            }
            if let Some(xuid) = xuid_opt {
                let mut x_guard = player_xuids.lock().await;
                x_guard.insert(name, xuid);
            }
        }
    } else if line.contains("Player disconnected: ") {
        if let Some(name) = parse_bedrock_disconnected(line) {
            let mut guard = online_players.lock().await;
            guard.retain(|p| p != &name);
            let mut x_guard = player_xuids.lock().await;
            x_guard.remove(&name);
        }
    }
}

pub(crate) fn spawn_stderr_reader(
    stderr: ChildStderr,
    server_id: String,
    log_history: Arc<Mutex<Vec<String>>>,
    on_log: Arc<dyn Fn(ServerLogEvent) + Send + Sync + 'static>,
) -> tokio::task::JoinHandle<()> {
    tokio::spawn(async move {
        let mut lines = BufReader::new(stderr).lines();
        while let Ok(Some(raw)) = lines.next_line().await {
            let line = clean_console_line(&raw);
            {
                let mut guard = log_history.lock().await;
                guard.push(line.clone());
                if guard.len() > 1000 {
                    guard.remove(0);
                }
            }

            on_log(ServerLogEvent {
                server_id: server_id.clone(),
                line,
                level: "error".to_string(),
            });
        }
    })
}

pub(crate) struct ExitMonitorContext {
    pub(crate) pm: ServerProcessManager,
    pub(crate) child_arc: Arc<Mutex<Child>>,
    pub(crate) readers: Vec<tokio::task::JoinHandle<()>>,
    pub(crate) server_id: String,
    pub(crate) server_dir: PathBuf,
    pub(crate) server_name: String,
    pub(crate) core: ServerCoreType,
    pub(crate) pid: u32,
    pub(crate) ready_flag: Arc<std::sync::atomic::AtomicBool>,
    pub(crate) hooks: Arc<dyn ServerLifecycleHooks>,
    pub(crate) on_status: Arc<dyn Fn(ServerStatusEvent) + Send + Sync + 'static>,
}

pub(crate) fn spawn_exit_monitor(ctx: ExitMonitorContext) -> tokio::task::JoinHandle<()> {
    let ExitMonitorContext {
        pm,
        child_arc,
        readers,
        server_id,
        server_dir,
        server_name,
        core,
        pid,
        ready_flag,
        hooks,
        on_status,
    } = ctx;
    let started_at = SystemTime::now() - Duration::from_secs(2);
    tokio::spawn(async move {
        let mut child = child_arc.lock().await;
        let exited = child.wait().await;
        for mut reader in readers {
            if tokio::time::timeout(Duration::from_secs(1), &mut reader)
                .await
                .is_err()
            {
                reader.abort();
            }
        }
        if !pm.owns(&server_id, pid).await {
            return;
        }
        let stopping = pm.get_server_status(&server_id).await == ServerStatus::Stopping;
        let started = ready_flag.load(std::sync::atomic::Ordering::SeqCst);
        if !stopping {
            let clean = exited.as_ref().ok().is_some_and(|s| s.success());
            let exit_code = exited.as_ref().ok().and_then(|s| s.code());
            let folder = crate::plugins::platform(&core).map(|p| p.folder);
            let version_crash = if !started {
                ingot_artifacts::crash::after_exit(
                    &server_dir,
                    clean,
                    ingot_artifacts::models::TargetKind::Server,
                    &server_id,
                    &server_name,
                    folder.as_slice(),
                    started_at,
                )
            } else {
                None
            };
            if let Some(crash) = version_crash {
                hooks.on_crash(crash);
            } else if let Some(crash) = analyze_server_crash(
                &server_dir,
                &server_id,
                &server_name,
                clean,
                exit_code,
                folder.as_slice(),
                started_at,
            ) {
                hooks.on_server_crash(crash);
            }
        }

        hooks.on_process_exited(&server_id, pid);
        if !pm.remove_if_pid_matches(&server_id, pid).await {
            return;
        }

        on_status(ServerStatusEvent {
            server_id,
            status: ServerStatus::Stopped,
            pid: None,
        });
    })
}

const MAX_CRASH_READ_BYTES: u64 = 512 * 1024;

fn read_bounded_tail(path: &Path) -> String {
    use std::io::{Read, Seek, SeekFrom};
    let Ok(mut file) = std::fs::File::open(path) else {
        return String::new();
    };
    let Ok(len) = file.metadata().map(|m| m.len()) else {
        return String::new();
    };
    if len > MAX_CRASH_READ_BYTES {
        let _ = file.seek(SeekFrom::Start(len - MAX_CRASH_READ_BYTES));
    }
    let mut buf = Vec::new();
    let _ = file.take(MAX_CRASH_READ_BYTES).read_to_end(&mut buf);
    String::from_utf8_lossy(&buf).into_owned()
}

fn extract_description(text: &str) -> Option<String> {
    text.lines().find_map(|line| {
        let rest = line.trim().strip_prefix("Description:")?;
        let trimmed = rest.trim();
        if trimmed.is_empty() {
            return None;
        }
        Some(trimmed.to_string())
    })
}

pub(crate) fn analyze_server_crash(
    server_dir: &Path,
    server_id: &str,
    server_name: &str,
    clean_exit: bool,
    exit_code: Option<i32>,
    folders: &[&str],
    since: SystemTime,
) -> Option<crate::config::ServerCrashEvent> {
    let newest_report = ingot_artifacts::crash::crash_report(server_dir, since);
    if clean_exit && newest_report.is_none() {
        return None;
    }

    let (text, excerpt, crash_report_file, description) = match newest_report {
        Some(path) => {
            let file_name = path.file_name().map(|n| n.to_string_lossy().into_owned());
            let report = read_bounded_tail(&path);
            let desc = extract_description(&report);
            let section = report
                .lines()
                .skip_while(|l| !l.starts_with("Description:"))
                .take(25)
                .collect::<Vec<_>>()
                .join("\n");
            let fallback_excerpt = if section.trim().is_empty() {
                report.lines().take(25).collect::<Vec<_>>().join("\n")
            } else {
                section
            };
            (report, fallback_excerpt, file_name, desc)
        }
        None => {
            let log = read_bounded_tail(&server_dir.join("logs/latest.log"));
            let lines: Vec<&str> = log.lines().collect();
            let tail = lines[lines.len().saturating_sub(400)..].join("\n");
            let excerpt = lines[lines.len().saturating_sub(25)..].join("\n");
            let desc = extract_description(&tail);
            (tail, excerpt, None, desc)
        }
    };

    if text.trim().is_empty() && exit_code.is_none() {
        return None;
    }

    let suspects = ingot_artifacts::crash::find_suspect_jars(server_dir, folders, &text);
    Some(crate::config::ServerCrashEvent {
        server_id: server_id.to_string(),
        server_name: server_name.to_string(),
        exit_code,
        crash_report_file,
        description,
        excerpt: excerpt.chars().take(4000).collect(),
        suspects,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn clean_exit_without_report_is_not_a_crash() {
        let dir = tempfile::tempdir().unwrap();
        let since = SystemTime::now() - Duration::from_secs(5);
        assert!(analyze_server_crash(dir.path(), "s1", "Srv", true, Some(0), &[], since).is_none());
    }

    #[test]
    fn nonzero_exit_reports_log_tail_and_exit_code() {
        let dir = tempfile::tempdir().unwrap();
        let logs = dir.path().join("logs");
        std::fs::create_dir_all(&logs).unwrap();
        std::fs::write(logs.join("latest.log"), "line 1\nError: out of memory\n").unwrap();
        let since = SystemTime::now() - Duration::from_secs(5);

        let event =
            analyze_server_crash(dir.path(), "s1", "Srv", false, Some(137), &[], since).unwrap();
        assert_eq!(event.server_id, "s1");
        assert_eq!(event.server_name, "Srv");
        assert_eq!(event.exit_code, Some(137));
        assert!(event.crash_report_file.is_none());
        assert!(event.excerpt.contains("out of memory"));
    }

    #[test]
    fn clean_exit_with_new_crash_report_emits_event() {
        let dir = tempfile::tempdir().unwrap();
        let reports = dir.path().join("crash-reports");
        std::fs::create_dir_all(&reports).unwrap();
        let since = SystemTime::now() - Duration::from_secs(5);
        std::fs::write(
            reports.join("crash-test.txt"),
            "---- Minecraft Crash Report ----\nDescription: Exception in server tick loop\nStack\n",
        )
        .unwrap();

        let event =
            analyze_server_crash(dir.path(), "s1", "Srv", true, Some(0), &[], since).unwrap();
        assert_eq!(event.crash_report_file.as_deref(), Some("crash-test.txt"));
        assert_eq!(
            event.description.as_deref(),
            Some("Exception in server tick loop")
        );
    }
}
