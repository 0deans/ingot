use ingot_minecraft::launcher::process::ProcessManager;
use ingot_minecraft::logs::{InstanceLogBatchEvent, InstanceLogEvent, LogLevel};
use std::path::Path;
use tauri::{AppHandle, Runtime};
use tokio::io::{AsyncReadExt, AsyncSeekExt};

const LOG_READ_LIMIT: usize = 128 * 1024;
const MAX_DRAIN_CHUNKS: usize = 32;

#[derive(Default)]
pub(in crate::app::games) struct LogStreamState {
    offset: u64,
    pending: Vec<String>,
    read_failed: bool,
    redacted_tokens: Vec<String>,
}

impl LogStreamState {
    pub(in crate::app::games) fn with_redacted_tokens(tokens: Vec<String>) -> Self {
        let filtered = tokens
            .into_iter()
            .filter(|token| token.len() >= 8 && token != "0")
            .collect();
        Self {
            redacted_tokens: filtered,
            ..Default::default()
        }
    }

    fn apply_read_error(&mut self, error: &std::io::Error) {
        if error.kind() == std::io::ErrorKind::UnexpectedEof {
            // File was truncated or replaced between metadata() and read_exact().
            // Reset stream state so subsequent reads restart cleanly without stale partial data.
            self.reset();
        } else {
            eprintln!("[Horizon Android] Could not read game logs: {error}");
            self.read_failed = true;
        }
    }

    pub(in crate::app::games) async fn stream_available<R: Runtime>(
        &mut self,
        app: &AppHandle<R>,
        process_manager: &ProcessManager,
        instance_id: &str,
        log_path: &Path,
    ) {
        if self.read_failed {
            return;
        }
        for _ in 0..MAX_DRAIN_CHUNKS {
            match stream_new_log_lines(
                app,
                process_manager,
                instance_id,
                log_path,
                &mut self.offset,
                &mut self.pending,
                &self.redacted_tokens,
            )
            .await
            {
                Ok(0) => break,
                Ok(_) => {}
                Err(error) => {
                    self.apply_read_error(&error);
                    break;
                }
            }
        }
    }

    pub(in crate::app::games) fn reset(&mut self) {
        self.offset = 0;
        self.pending.clear();
    }

    pub(in crate::app::games) async fn finish<R: Runtime>(
        &mut self,
        app: &AppHandle<R>,
        process_manager: &ProcessManager,
        instance_id: &str,
        log_path: &Path,
    ) {
        self.stream_available(app, process_manager, instance_id, log_path)
            .await;
        if !self.pending.is_empty() {
            redact_lines(&mut self.pending, &self.redacted_tokens);
            flush_log_lines(app, process_manager, instance_id, &mut self.pending);
        }
    }
}

pub(in crate::app::games) fn emit_launcher_log<R: Runtime>(
    app: &AppHandle<R>,
    process_manager: &ProcessManager,
    instance_id: &str,
    message: &str,
    level: LogLevel,
) {
    let line = process_manager.append_instance_log(instance_id, message, level);
    crate::app::events::instance_log(
        app,
        InstanceLogEvent {
            instance_id: instance_id.to_owned(),
            line,
        },
    );
}

fn redact_lines(lines: &mut [String], tokens: &[String]) {
    if tokens.is_empty() {
        return;
    }
    for line in lines {
        for token in tokens {
            if line.contains(token.as_str()) {
                *line = line.replace(token.as_str(), "[REDACTED]");
            }
        }
    }
}

async fn stream_new_log_lines<R: Runtime>(
    app: &AppHandle<R>,
    process_manager: &ProcessManager,
    instance_id: &str,
    log_path: &Path,
    log_offset: &mut u64,
    pending: &mut Vec<String>,
    redacted_tokens: &[String],
) -> Result<usize, std::io::Error> {
    let file = match tokio::fs::File::open(log_path).await {
        Ok(file) => file,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(0),
        Err(error) => return Err(error),
    };
    let file_length = file.metadata().await?.len();
    if file_length < *log_offset {
        *log_offset = 0;
        pending.clear();
    }
    if file_length == *log_offset {
        return Ok(0);
    }

    let mut file = file;
    file.seek(std::io::SeekFrom::Start(*log_offset)).await?;
    let bytes_to_read = (file_length - *log_offset).min(LOG_READ_LIMIT as u64) as usize;
    let mut bytes = vec![0; bytes_to_read];
    if let Err(error) = file.read_exact(&mut bytes).await {
        if error.kind() == std::io::ErrorKind::UnexpectedEof {
            *log_offset = 0;
            pending.clear();
        }
        return Err(error);
    }
    *log_offset += bytes_to_read as u64;

    let chunk = String::from_utf8_lossy(&bytes);
    let mut content =
        String::with_capacity(pending.iter().map(String::len).sum::<usize>() + chunk.len());
    for line in pending.drain(..) {
        content.push_str(&line);
    }
    content.push_str(&chunk);
    let mut lines = content
        .split_inclusive('\n')
        .map(str::to_owned)
        .collect::<Vec<_>>();
    if let Some(last) = lines.last() {
        if !last.ends_with('\n') {
            if let Some(incomplete) = lines.pop() {
                pending.push(incomplete);
            }
        }
    }
    let mut messages = lines
        .into_iter()
        .map(|line| line.trim_end_matches(['\r', '\n']).to_owned())
        .filter(|line| !line.is_empty())
        .collect::<Vec<_>>();
    redact_lines(&mut messages, redacted_tokens);
    flush_log_lines(app, process_manager, instance_id, &mut messages);
    Ok(bytes_to_read)
}

fn flush_log_lines<R: Runtime>(
    app: &AppHandle<R>,
    process_manager: &ProcessManager,
    instance_id: &str,
    messages: &mut Vec<String>,
) {
    if messages.is_empty() {
        return;
    }
    let entries = messages
        .drain(..)
        .map(|message| (message, LogLevel::Info))
        .collect::<Vec<_>>();
    let lines = process_manager.append_instance_logs_batch(instance_id, &entries);
    if !lines.is_empty() {
        crate::app::events::instance_log_batch(
            app,
            InstanceLogBatchEvent {
                instance_id: instance_id.to_owned(),
                lines,
            },
        );
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn unexpected_eof_resets_offset_and_clears_pending_partial_line() {
        let mut state = LogStreamState {
            offset: 4096,
            pending: vec!["stale partial".to_owned()],
            read_failed: false,
        };
        let error = std::io::Error::from(std::io::ErrorKind::UnexpectedEof);
        state.apply_read_error(&error);

        assert_eq!(state.offset, 0);
        assert!(state.pending.is_empty());
        assert!(!state.read_failed);
    }

    #[tokio::test]
    async fn finish_after_unexpected_eof_does_not_flush_stale_partial_line() {
        let dir = tempfile::tempdir().unwrap();
        let log_path = dir.path().join("session.log");
        std::fs::write(&log_path, b"first line\npartial").unwrap();

        let pm = ProcessManager::new();
        let app = tauri::test::mock_builder()
            .build(tauri::test::mock_context(tauri::test::noop_assets()))
            .unwrap();
        let mut state = LogStreamState::default();
        state
            .stream_available(app.handle(), &pm, "inst", &log_path)
            .await;
        assert_eq!(state.pending, vec!["partial".to_owned()]);

        std::fs::write(&log_path, b"after").unwrap();
        state.finish(app.handle(), &pm, "inst", &log_path).await;

        let lines = pm.get_instance_logs("inst");
        let messages: Vec<&str> = lines.iter().map(|line| line.message.as_str()).collect();
        assert_eq!(messages, vec!["first line", "after"]);
    }

    #[tokio::test]
    async fn redacts_sensitive_tokens_before_buffering_logs() {
        let dir = tempfile::tempdir().unwrap();
        let log_path = dir.path().join("session.log");
        std::fs::write(
            &log_path,
            b"Launching with --accessToken super-secret-token-value\nReady!\n",
        )
        .unwrap();

        let pm = ProcessManager::new();
        let app = tauri::test::mock_builder()
            .build(tauri::test::mock_context(tauri::test::noop_assets()))
            .unwrap();
        let mut state =
            LogStreamState::with_redacted_tokens(vec!["super-secret-token-value".to_owned()]);
        state.finish(app.handle(), &pm, "inst", &log_path).await;

        let lines = pm.get_instance_logs("inst");
        let messages: Vec<&str> = lines.iter().map(|line| line.message.as_str()).collect();
        assert_eq!(
            messages,
            vec!["Launching with --accessToken [REDACTED]", "Ready!"]
        );
    }
}
