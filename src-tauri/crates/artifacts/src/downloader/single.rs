use super::error::DownloadError;
use super::range::validate_content_range;
use super::verify_file_sha1;
use super::worker::{StagingCleanupGuard, WorkerTaskGuard};
use std::fs;
use std::io::SeekFrom;
use std::path::Path;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Arc;
use tokio::io::{AsyncSeekExt, AsyncWriteExt};
use tokio::sync::Semaphore;

const MAX_SINGLE_ATTEMPTS: usize = 3;

fn is_transient_status(status: reqwest::StatusCode) -> bool {
    status.is_server_error()
        || status == reqwest::StatusCode::TOO_MANY_REQUESTS
        || status == reqwest::StatusCode::REQUEST_TIMEOUT
}

fn is_retryable_url(url: &str) -> bool {
    let lower = url.to_ascii_lowercase();
    let is_http = lower.starts_with("http://") || lower.starts_with("https://");
    let is_loopback = lower.starts_with("http://127.0.0.1")
        || lower.starts_with("http://localhost")
        || lower.starts_with("http://[::1]")
        || lower.starts_with("https://127.0.0.1")
        || lower.starts_with("https://localhost")
        || lower.starts_with("https://[::1]");
    is_http && !is_loopback
}

fn single_retry_delay_ms(attempt: usize) -> u64 {
    match attempt {
        0 => 300,
        _ => 900,
    }
}

/// Downloads a large file using HTTP Range multi-threaded chunking if supported,
/// or regular streaming if ranges are not supported or file is small.
pub async fn download_file_chunked(
    client: &reqwest::Client,
    url: &str,
    dest: &Path,
    expected_sha1: Option<&str>,
    progress: Option<Arc<dyn Fn(u64, u64) + Send + Sync>>,
) -> Result<(), DownloadError> {
    download_file_chunked_with_chunk_listener(client, url, dest, expected_sha1, progress, None)
        .await
}

/// Downloads a large file using HTTP Range multi-threaded chunking if supported,
/// supporting an unthrottled chunk written hook for synchronization.
pub(super) async fn download_file_chunked_with_chunk_listener(
    client: &reqwest::Client,
    url: &str,
    dest: &Path,
    expected_sha1: Option<&str>,
    progress: Option<Arc<dyn Fn(u64, u64) + Send + Sync>>,
    on_chunk_written: Option<Arc<dyn Fn(u64, u64) + Send + Sync>>,
) -> Result<(), DownloadError> {
    if dest.exists() {
        let meta = fs::metadata(dest).ok();
        let len = meta.map(|m| m.len()).unwrap_or(0);
        if len > 0 {
            if let Some(sha) = expected_sha1 {
                if verify_file_sha1(dest, sha) {
                    return Ok(());
                }
            } else {
                return Ok(());
            }
        }
    }

    if let Some(parent) = dest.parent() {
        fs::create_dir_all(parent)?;
    }

    // Probe file with HEAD request
    let head_resp = client.head(url).send().await;
    let (target_url, content_length, accept_ranges) = match head_resp {
        Ok(res) if res.status().is_success() => {
            let final_u = res.url().to_string();
            let cl = res
                .headers()
                .get(reqwest::header::CONTENT_LENGTH)
                .and_then(|v| v.to_str().ok())
                .and_then(|v| v.parse::<u64>().ok())
                .unwrap_or(0);
            let ar = res
                .headers()
                .get(reqwest::header::ACCEPT_RANGES)
                .and_then(|v| v.to_str().ok())
                .map(|v| v.to_lowercase().contains("bytes"))
                .unwrap_or(false);
            (final_u, cl, ar)
        }
        _ => (url.to_string(), 0, false),
    };

    const CHUNK_SIZE: u64 = 4 * 1024 * 1024; // 4MB chunks
    const MIN_CHUNKED_SIZE: u64 = 6 * 1024 * 1024; // 6MB threshold for chunking

    let last_report = Arc::new(std::sync::Mutex::new(std::time::Instant::now()));
    let report_throttled = {
        let cb = progress.clone();
        let lr = last_report.clone();
        move |cur: u64, tot: u64, force: bool| {
            if let Some(ref callback) = cb {
                let should_report = if force || cur == 0 || (tot > 0 && cur >= tot) {
                    true
                } else {
                    let mut lock = lr.lock().unwrap();
                    if lock.elapsed() >= std::time::Duration::from_millis(80) {
                        *lock = std::time::Instant::now();
                        true
                    } else {
                        false
                    }
                };
                if should_report {
                    callback(cur, tot);
                }
            }
        }
    };

    #[derive(Debug)]
    enum ChunkResult {
        Success,
        RangeNotSupported,
    }

    enum ChunkCompletion {
        Complete,
        Fallback,
        Failed(DownloadError),
    }

    let staging_uuid = uuid::Uuid::new_v4();
    let staging_dest = if let Some(ext) = dest.extension().and_then(|s| s.to_str()) {
        dest.with_extension(format!("{ext}.tmp.{staging_uuid}"))
    } else {
        dest.with_extension(format!("tmp.{staging_uuid}"))
    };

    let mut staging_guard = StagingCleanupGuard {
        path: staging_dest.clone(),
        committed: false,
    };

    let mut use_streaming = !(accept_ranges && content_length >= MIN_CHUNKED_SIZE);

    if !use_streaming {
        // Multi-threaded chunk range download
        let file = tokio::fs::OpenOptions::new()
            .create(true)
            .write(true)
            .truncate(true)
            .open(&staging_dest)
            .await?;
        if let Err(e) = file.set_len(content_length).await {
            let _ = tokio::fs::remove_file(&staging_dest).await;
            return Err(DownloadError::Io(e));
        }

        let shared_file = Arc::new(tokio::sync::Mutex::new(file));
        let downloaded_bytes = Arc::new(AtomicU64::new(0));
        let num_chunks = content_length.div_ceil(CHUNK_SIZE) as usize;
        let semaphore = Arc::new(Semaphore::new(6)); // Max 6 concurrent chunks

        let mut tasks = WorkerTaskGuard::new(staging_dest.clone());

        for i in 0..num_chunks {
            let start = i as u64 * CHUNK_SIZE;
            let end = std::cmp::min(start + CHUNK_SIZE - 1, content_length - 1);
            let client = client.clone();
            let url = target_url.clone();
            let sem = semaphore.clone();
            let file_lock = shared_file.clone();
            let downloaded = downloaded_bytes.clone();
            let report = report_throttled.clone();
            let chunk_written_cb = on_chunk_written.clone();

            tasks.spawn(async move {
                let _permit = acquire_chunk_permit(&sem).await?;
                let range_header = format!("bytes={}-{}", start, end);
                let can_retry = is_retryable_url(&url);
                let mut chunk_bytes = None;
                let mut last_error: Option<DownloadError> = None;

                for attempt in 0..MAX_SINGLE_ATTEMPTS {
                    let response = match client
                        .get(&url)
                        .header(reqwest::header::RANGE, &range_header)
                        .send()
                        .await
                    {
                        Ok(resp) => resp,
                        Err(err) => {
                            let download_err = DownloadError::from(err);
                            if can_retry && attempt + 1 < MAX_SINGLE_ATTEMPTS {
                                tokio::time::sleep(std::time::Duration::from_millis(
                                    single_retry_delay_ms(attempt),
                                ))
                                .await;
                                last_error = Some(download_err);
                                continue;
                            }
                            return Err(download_err);
                        }
                    };

                    let status = response.status();
                    if status == reqwest::StatusCode::OK {
                        return Ok::<ChunkResult, DownloadError>(ChunkResult::RangeNotSupported);
                    }

                    if is_transient_status(status) && can_retry && attempt + 1 < MAX_SINGLE_ATTEMPTS
                    {
                        tokio::time::sleep(std::time::Duration::from_millis(
                            single_retry_delay_ms(attempt),
                        ))
                        .await;
                        last_error = Some(DownloadError::HttpStatus { status });
                        continue;
                    }

                    if status != reqwest::StatusCode::PARTIAL_CONTENT {
                        return Err(DownloadError::HttpStatus { status });
                    }

                    validate_content_range(response.headers(), start, end, content_length)?;

                    match response.bytes().await {
                        Ok(bytes) => {
                            let expected_len = end - start + 1;
                            if bytes.len() as u64 != expected_len {
                                let err = DownloadError::ChunkLengthMismatch {
                                    expected: expected_len,
                                    actual: bytes.len() as u64,
                                };
                                if can_retry && attempt + 1 < MAX_SINGLE_ATTEMPTS {
                                    tokio::time::sleep(std::time::Duration::from_millis(
                                        single_retry_delay_ms(attempt),
                                    ))
                                    .await;
                                    last_error = Some(err);
                                    continue;
                                }
                                return Err(err);
                            }
                            chunk_bytes = Some(bytes);
                            break;
                        }
                        Err(err) => {
                            let download_err = DownloadError::from(err);
                            if can_retry && attempt + 1 < MAX_SINGLE_ATTEMPTS {
                                tokio::time::sleep(std::time::Duration::from_millis(
                                    single_retry_delay_ms(attempt),
                                ))
                                .await;
                                last_error = Some(download_err);
                                continue;
                            }
                            return Err(download_err);
                        }
                    }
                }

                let chunk_bytes = match chunk_bytes {
                    Some(bytes) => bytes,
                    None => {
                        return Err(last_error
                            .unwrap_or(DownloadError::Integrity("chunk download exhausted")));
                    }
                };

                {
                    let mut file = file_lock.lock().await;
                    file.seek(SeekFrom::Start(start)).await?;
                    file.write_all(&chunk_bytes).await?;
                }

                let total_dl = downloaded.fetch_add(chunk_bytes.len() as u64, Ordering::Relaxed)
                    + chunk_bytes.len() as u64;
                if let Some(ref hook) = chunk_written_cb {
                    hook(total_dl, content_length);
                }
                report(total_dl, content_length, false);

                Ok::<ChunkResult, DownloadError>(ChunkResult::Success)
            });
        }

        let completion = loop {
            match tasks.set.join_next().await {
                None => break ChunkCompletion::Complete,
                Some(Ok(Ok(ChunkResult::Success))) => {}
                Some(Ok(Ok(ChunkResult::RangeNotSupported))) => break ChunkCompletion::Fallback,
                Some(Ok(Err(error))) => break ChunkCompletion::Failed(error),
                Some(Err(error)) => break ChunkCompletion::Failed(DownloadError::Task(error)),
            }
        };

        tasks.shutdown().await;
        tasks.disarm();
        match completion {
            ChunkCompletion::Complete => {
                report_throttled(content_length, content_length, true);
                let mut file = shared_file.lock().await;
                file.flush().await?;
                file.sync_all().await?;
            }
            ChunkCompletion::Fallback => {
                drop(shared_file);
                let _ = tokio::fs::remove_file(&staging_dest).await;
                use_streaming = true;
            }
            ChunkCompletion::Failed(error) => {
                drop(shared_file);
                let _ = tokio::fs::remove_file(&staging_dest).await;
                return Err(error);
            }
        }
    }

    if use_streaming {
        let can_retry = is_retryable_url(url);
        let mut last_error: Option<DownloadError> = None;
        let mut stream_succeeded = false;

        for attempt in 0..MAX_SINGLE_ATTEMPTS {
            let mut response = match client.get(url).send().await {
                Ok(r) => r,
                Err(e) => {
                    let err = DownloadError::from(e);
                    if can_retry && attempt + 1 < MAX_SINGLE_ATTEMPTS {
                        tokio::time::sleep(std::time::Duration::from_millis(
                            single_retry_delay_ms(attempt),
                        ))
                        .await;
                        last_error = Some(err);
                        continue;
                    }
                    let _ = tokio::fs::remove_file(&staging_dest).await;
                    return Err(err);
                }
            };

            let status = response.status();
            if !status.is_success() {
                if is_transient_status(status) && can_retry && attempt + 1 < MAX_SINGLE_ATTEMPTS {
                    tokio::time::sleep(std::time::Duration::from_millis(single_retry_delay_ms(
                        attempt,
                    )))
                    .await;
                    last_error = Some(DownloadError::HttpStatus { status });
                    continue;
                }
                let _ = tokio::fs::remove_file(&staging_dest).await;
                return Err(DownloadError::HttpStatus { status });
            }

            let total_size = response.content_length().unwrap_or(content_length);
            let mut file = tokio::fs::File::create(&staging_dest).await?;
            let mut downloaded: u64 = 0;
            report_throttled(0, total_size, true);

            let mut chunk_error: Option<DownloadError> = None;
            loop {
                match response.chunk().await {
                    Ok(Some(chunk)) => {
                        if let Err(e) = file.write_all(&chunk).await {
                            let _ = tokio::fs::remove_file(&staging_dest).await;
                            return Err(DownloadError::Io(e));
                        }
                        downloaded += chunk.len() as u64;
                        report_throttled(downloaded, total_size, false);
                    }
                    Ok(None) => break,
                    Err(e) => {
                        chunk_error = Some(DownloadError::from(e));
                        break;
                    }
                }
            }

            if let Some(err) = chunk_error {
                drop(file);
                let _ = tokio::fs::remove_file(&staging_dest).await;
                if can_retry && attempt + 1 < MAX_SINGLE_ATTEMPTS {
                    tokio::time::sleep(std::time::Duration::from_millis(single_retry_delay_ms(
                        attempt,
                    )))
                    .await;
                    last_error = Some(err);
                    continue;
                }
                return Err(err);
            }

            report_throttled(total_size, total_size, true);
            file.flush().await?;
            file.sync_all().await?;
            drop(file);
            if let Some(expected) = expected_sha1 {
                if !verify_file_sha1(&staging_dest, expected) {
                    let _ = tokio::fs::remove_file(&staging_dest).await;
                    let err = DownloadError::Sha1Mismatch(dest.to_path_buf());
                    if can_retry && attempt + 1 < MAX_SINGLE_ATTEMPTS {
                        tokio::time::sleep(std::time::Duration::from_millis(
                            single_retry_delay_ms(attempt),
                        ))
                        .await;
                        last_error = Some(err);
                        continue;
                    }
                    return Err(err);
                }
            }
            stream_succeeded = true;
            break;
        }

        if !stream_succeeded {
            let _ = tokio::fs::remove_file(&staging_dest).await;
            return Err(last_error.unwrap_or(DownloadError::Integrity(
                "streaming download attempts exhausted",
            )));
        }
    }

    // Verify SHA-1 on temporary file before committing to dest
    if let Some(expected) = expected_sha1 {
        if !verify_file_sha1(&staging_dest, expected) {
            let _ = tokio::fs::remove_file(&staging_dest).await;
            return Err(DownloadError::Sha1Mismatch(dest.to_path_buf()));
        }
    }

    // Commit file
    tokio::fs::rename(&staging_dest, dest).await.map_err(|e| {
        let _ = fs::remove_file(&staging_dest);
        DownloadError::Io(e)
    })?;

    staging_guard.committed = true;
    Ok(())
}

async fn acquire_chunk_permit(
    semaphore: &Semaphore,
) -> Result<tokio::sync::SemaphorePermit<'_>, DownloadError> {
    Ok(semaphore.acquire().await?)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::error::Error;

    #[tokio::test]
    async fn closed_concurrency_limit_preserves_acquisition_failure() {
        let semaphore = Semaphore::new(1);
        semaphore.close();
        let error = acquire_chunk_permit(&semaphore).await.unwrap_err();
        assert!(matches!(error, DownloadError::Semaphore(_)));
        assert!(error.source().unwrap().is::<tokio::sync::AcquireError>());
    }
}
