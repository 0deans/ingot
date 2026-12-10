use ingot_minecraft::launcher::process::ProcessManager;
use ingot_minecraft::logs::{InstanceLogBatchEvent, LogLevel};
use std::path::Path;
use tauri::{AppHandle, Runtime};
use tokio::io::{AsyncReadExt, AsyncSeekExt};

const LOG_READ_LIMIT: usize = 128 * 1024;

pub(super) async fn stream_new_log_lines<R: Runtime>(
    app: &AppHandle<R>,
    process_manager: &ProcessManager,
    instance_id: &str,
    log_path: &Path,
    log_offset: &mut u64,
    pending: &mut Vec<String>,
) -> Result<(), std::io::Error> {
    let file = match tokio::fs::File::open(log_path).await {
        Ok(file) => file,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(()),
        Err(error) => return Err(error),
    };
    let file_length = file.metadata().await?.len();
    if file_length < *log_offset {
        *log_offset = 0;
        pending.clear();
    }
    if file_length == *log_offset {
        return Ok(());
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
    Ok(())
}

pub(super) fn flush_log_lines<R: Runtime>(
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
