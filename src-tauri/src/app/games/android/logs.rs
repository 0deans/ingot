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
}

impl LogStreamState {
    pub(super) async fn stream_available<R: Runtime>(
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
            )
            .await
            {
                Ok(0) => break,
                Ok(_) => {}
                Err(error) => {
                    eprintln!("[Horizon Android] Could not read game logs: {error}");
                    self.read_failed = true;
                    break;
                }
            }
        }
    }

    pub(super) async fn finish<R: Runtime>(
        &mut self,
        app: &AppHandle<R>,
        process_manager: &ProcessManager,
        instance_id: &str,
        log_path: &Path,
    ) {
        self.stream_available(app, process_manager, instance_id, log_path)
            .await;
        if !self.pending.is_empty() {
            flush_log_lines(app, process_manager, instance_id, &mut self.pending);
        }
    }
}

pub(super) fn emit_launcher_log<R: Runtime>(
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

async fn stream_new_log_lines<R: Runtime>(
    app: &AppHandle<R>,
    process_manager: &ProcessManager,
    instance_id: &str,
    log_path: &Path,
    log_offset: &mut u64,
    pending: &mut Vec<String>,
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
    file.read_exact(&mut bytes).await?;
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
