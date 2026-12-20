use super::error::DownloadError;
use super::{is_download_task_cached, DownloadTask};
use sha1::{Digest, Sha1};
use std::collections::HashSet;
use std::io::Write;
use std::sync::Arc;

pub type BatchProgressCallback = Arc<dyn Fn(usize, usize, &str) + Send + Sync>;

fn sha1_hex(bytes: &[u8]) -> String {
    Sha1::digest(bytes)
        .iter()
        .map(|byte| format!("{byte:02x}"))
        .collect()
}

async fn download_one(
    client: reqwest::Client,
    task: DownloadTask,
) -> Result<DownloadTask, DownloadError> {
    download_one_with_preparer(client, task, prepare_download).await
}

fn prepare_download(
    bytes: &[u8],
    destination: &std::path::Path,
) -> std::io::Result<tempfile::NamedTempFile> {
    let parent = destination.parent().ok_or_else(|| {
        std::io::Error::new(
            std::io::ErrorKind::InvalidInput,
            "Destination has no parent",
        )
    })?;
    std::fs::create_dir_all(parent)?;
    let mut staging = tempfile::NamedTempFile::new_in(parent)?;
    staging.write_all(bytes)?;
    staging.as_file().sync_all()?;
    Ok(staging)
}

const MAX_ATTEMPTS: usize = 4;
const MAX_RETRY_WAVES: usize = 2;

fn retry_delay_ms(attempt: usize) -> u64 {
    match attempt {
        0 => 300,
        1 => 900,
        _ => 2100,
    }
}

fn parse_retry_after_ms(headers: &reqwest::header::HeaderMap) -> Option<u64> {
    let raw = headers.get(reqwest::header::RETRY_AFTER)?.to_str().ok()?;
    let seconds = raw.trim().parse::<u64>().ok()?;
    Some(seconds.min(10).saturating_mul(1000))
}

fn is_transient_http_status(status: reqwest::StatusCode) -> bool {
    status.is_server_error()
        || status == reqwest::StatusCode::TOO_MANY_REQUESTS
        || status == reqwest::StatusCode::REQUEST_TIMEOUT
}

fn is_retryable_download_error(error: &DownloadError) -> bool {
    match error {
        DownloadError::Transport(source) => match source.status() {
            Some(status) => is_transient_http_status(status),
            None => true,
        },
        DownloadError::HttpStatus { status } => is_transient_http_status(*status),
        DownloadError::Integrity(_) => true,
        _ => false,
    }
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

async fn fetch_task_bytes(
    client: &reqwest::Client,
    task: &DownloadTask,
) -> Result<Vec<u8>, DownloadError> {
    let can_retry = is_retryable_url(&task.url);
    let mut last_error = None;

    for attempt in 0..MAX_ATTEMPTS {
        let resp_result = client.get(&task.url).send().await;
        let resp = match resp_result {
            Ok(resp) => resp,
            Err(err) => {
                let download_err = DownloadError::from(err);
                if can_retry && attempt + 1 < MAX_ATTEMPTS {
                    tokio::time::sleep(std::time::Duration::from_millis(retry_delay_ms(attempt)))
                        .await;
                    last_error = Some(download_err);
                    continue;
                }
                return Err(download_err);
            }
        };

        let status = resp.status();
        if is_transient_http_status(status) && can_retry && attempt + 1 < MAX_ATTEMPTS {
            let delay_ms = parse_retry_after_ms(resp.headers()).unwrap_or(retry_delay_ms(attempt));
            tokio::time::sleep(std::time::Duration::from_millis(delay_ms)).await;
            if let Err(status_err) = resp.error_for_status() {
                last_error = Some(DownloadError::from(status_err));
            }
            continue;
        }

        let resp = resp.error_for_status()?;
        match resp.bytes().await {
            Ok(bytes) => {
                let bytes = bytes.to_vec();
                let size_mismatch = task.size.is_some_and(|size| size != bytes.len() as u64);
                let sha_mismatch = task
                    .sha1
                    .as_deref()
                    .is_some_and(|expected| !sha1_hex(&bytes).eq_ignore_ascii_case(expected));
                if (size_mismatch || sha_mismatch) && can_retry && attempt + 1 < MAX_ATTEMPTS {
                    tokio::time::sleep(std::time::Duration::from_millis(retry_delay_ms(attempt)))
                        .await;
                    last_error = Some(if size_mismatch {
                        DownloadError::Integrity("size")
                    } else {
                        DownloadError::Integrity("SHA-1")
                    });
                    continue;
                }
                return Ok(bytes);
            }
            Err(err) => {
                let download_err = DownloadError::from(err);
                if can_retry && attempt + 1 < MAX_ATTEMPTS {
                    tokio::time::sleep(std::time::Duration::from_millis(retry_delay_ms(attempt)))
                        .await;
                    last_error = Some(download_err);
                    continue;
                }
                return Err(download_err);
            }
        }
    }

    if let Some(err) = last_error {
        Err(err)
    } else {
        Err(DownloadError::Integrity("download attempts exhausted"))
    }
}

async fn download_one_with_preparer(
    client: reqwest::Client,
    task: DownloadTask,
    prepare: impl FnOnce(&[u8], &std::path::Path) -> std::io::Result<tempfile::NamedTempFile>
        + Send
        + 'static,
) -> Result<DownloadTask, DownloadError> {
    let bytes = fetch_task_bytes(&client, &task).await?;
    if task.size.is_some_and(|size| size != bytes.len() as u64) {
        return Err(DownloadError::Integrity("size"));
    }
    if let Some(expected) = &task.sha1 {
        let hash = sha1_hex(&bytes);
        if !hash.eq_ignore_ascii_case(expected) {
            return Err(DownloadError::Integrity("SHA-1"));
        }
    }
    let destination = task.dest.clone();
    // Blocking work only prepares an owned temporary file. A dropped receiver can
    // never publish it; the returned tempfile is removed when the task result drops.
    let prepared = tokio::task::spawn_blocking(move || prepare(&bytes, &destination)).await??;
    // No await separates ownership of verified bytes and atomic publication.
    prepared
        .persist(&task.dest)
        .map_err(|error| DownloadError::Io(error.error))?;
    Ok(task)
}

/// Completed files are committed individually. Transient failures are retried in
/// calmer follow-up waves so a brief drop does not discard an otherwise healthy batch.
pub async fn download_files_concurrent(
    client: &reqwest::Client,
    tasks: Vec<DownloadTask>,
    max_concurrency: usize,
    progress: Option<BatchProgressCallback>,
) -> Result<(), DownloadError> {
    run_batch(client, tasks, max_concurrency, progress).await
}

async fn run_batch(
    client: &reqwest::Client,
    tasks: Vec<DownloadTask>,
    max_concurrency: usize,
    progress: Option<BatchProgressCallback>,
) -> Result<(), DownloadError> {
    run_batch_with_policy(client, tasks, max_concurrency, progress, false).await
}

async fn run_batch_with_policy(
    client: &reqwest::Client,
    tasks: Vec<DownloadTask>,
    max_concurrency: usize,
    progress: Option<BatchProgressCallback>,
    allow_loopback_retries: bool,
) -> Result<(), DownloadError> {
    let mut destinations = HashSet::new();
    for task in &tasks {
        if !destinations.insert(task.dest.clone()) {
            return Err(DownloadError::Duplicate(task.dest.clone()));
        }
    }
    let mut pending = tasks
        .into_iter()
        .filter(|task| !is_download_task_cached(task))
        .collect::<Vec<_>>();
    let total = pending.len();
    let mut completed = 0usize;

    for wave in 0..=MAX_RETRY_WAVES {
        if pending.is_empty() {
            break;
        }
        let wave_concurrency = match wave {
            0 => max_concurrency.max(1).min(pending.len()),
            1 => max_concurrency.clamp(1, 4).min(pending.len()),
            _ => 1,
        };
        if wave > 0 {
            let pause_ms = if wave == 1 { 500 } else { 1500 };
            tokio::time::sleep(std::time::Duration::from_millis(pause_ms)).await;
        }
        let can_retry_wave = wave < MAX_RETRY_WAVES;
        let mut workers = tokio::task::JoinSet::new();
        for _ in 0..wave_concurrency {
            if let Some(task) = pending.pop() {
                let task_for_retry = task.clone();
                let client = client.clone();
                workers.spawn(async move {
                    let result = download_one(client, task).await;
                    (task_for_retry, result)
                });
            }
        }
        let mut retry_later = Vec::new();
        let mut last_transient_error: Option<DownloadError> = None;

        while let Some(result) = workers.join_next().await {
            let (attempted_task, outcome) = match result {
                Ok(pair) => pair,
                Err(error) => {
                    workers.shutdown().await;
                    return Err(DownloadError::Task(error));
                }
            };
            match outcome {
                Ok(task) => {
                    completed += 1;
                    if let Some(callback) = &progress {
                        let filename = task
                            .dest
                            .file_name()
                            .and_then(|name| name.to_str())
                            .unwrap_or("file");
                        callback(completed, total, filename);
                    }
                }
                Err(error)
                    if can_retry_wave
                        && (allow_loopback_retries || is_retryable_url(&attempted_task.url))
                        && is_retryable_download_error(&error) =>
                {
                    last_transient_error = Some(error);
                    retry_later.push(attempted_task);
                }
                Err(error) => {
                    workers.shutdown().await;
                    return Err(error);
                }
            }
            if let Some(task) = pending.pop() {
                let task_for_retry = task.clone();
                let client = client.clone();
                workers.spawn(async move {
                    let result = download_one(client, task).await;
                    (task_for_retry, result)
                });
            }
        }

        pending = retry_later;
        if !pending.is_empty() && !can_retry_wave {
            return Err(last_transient_error
                .unwrap_or(DownloadError::Integrity("download attempts exhausted")));
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use tokio::io::{AsyncReadExt, AsyncWriteExt};
    use tokio::net::TcpListener;

    async fn response_server(body: &'static [u8]) -> (String, ingot_test_support::LoopbackServer) {
        let server = ingot_test_support::LoopbackServer::exact_script(vec![
            ingot_test_support::ScriptedExchange::expect_path(
                "/file",
                ingot_test_support::ResponseSpec::bytes(200, body.to_vec()),
            ),
        ])
        .await;
        (server.url("/file"), server)
    }

    #[tokio::test]
    async fn cancelled_worker_cannot_publish_after_blocking_preparation_finishes() {
        let temp = tempfile::tempdir().unwrap();
        let destination = temp.path().join("library.jar");
        std::fs::write(&destination, b"previous").unwrap();
        let (url, server) = response_server(b"new").await;
        let task = DownloadTask {
            url,
            dest: destination.clone(),
            size: Some(3),
            sha1: Some(sha1_hex(b"new")),
        };
        let (started_tx, started_rx) = tokio::sync::oneshot::channel();
        let (release_tx, release_rx) = std::sync::mpsc::channel();
        let worker = tokio::spawn(download_one_with_preparer(
            reqwest::Client::new(),
            task,
            move |bytes, path| {
                let staged = prepare_download(bytes, path)?;
                started_tx.send(()).unwrap();
                release_rx.recv().unwrap();
                Ok(staged)
            },
        ));
        tokio::time::timeout(std::time::Duration::from_secs(5), started_rx)
            .await
            .unwrap()
            .unwrap();
        server.finish().await;
        assert_eq!(std::fs::read_dir(temp.path()).unwrap().count(), 2);
        worker.abort();
        match worker.await {
            Err(error) => assert!(error.is_cancelled()),
            Ok(_) => panic!("worker completed before cancellation"),
        }
        assert_eq!(std::fs::read(&destination).unwrap(), b"previous");
        release_tx.send(()).unwrap();
        tokio::time::timeout(std::time::Duration::from_secs(5), async {
            while std::fs::read_dir(temp.path()).unwrap().count() != 1 {
                tokio::task::yield_now().await;
            }
        })
        .await
        .unwrap();
        assert_eq!(std::fs::read(destination).unwrap(), b"previous");
    }

    #[test]
    fn existing_directory_is_not_a_completed_cached_file() {
        let temp = tempfile::tempdir().unwrap();
        let destination = temp.path().join("library.jar");
        std::fs::create_dir(&destination).unwrap();
        std::fs::write(destination.join("data"), b"directory is not a library").unwrap();
        let task = DownloadTask {
            url: "invalid://unused".into(),
            dest: destination,
            size: None,
            sha1: None,
        };
        assert!(!is_download_task_cached(&task));
    }

    #[tokio::test]
    async fn integrity_failure_preserves_working_destination() {
        let temp = tempfile::tempdir().unwrap();
        let dest = temp.path().join("library.jar");
        std::fs::write(&dest, b"previous").unwrap();
        let (url, server) = response_server(b"bad").await;
        let task = DownloadTask {
            url,
            dest: dest.clone(),
            size: Some(4),
            sha1: None,
        };
        let result = run_batch(&reqwest::Client::new(), vec![task], 2, None).await;
        assert!(matches!(result, Err(DownloadError::Integrity("size"))));
        server.finish().await;
        assert_eq!(std::fs::read(&dest).unwrap(), b"previous");
        assert_eq!(std::fs::read_dir(temp.path()).unwrap().count(), 1);
    }

    #[tokio::test]
    async fn verified_file_replaces_destination_without_leaking_staging() {
        let temp = tempfile::tempdir().unwrap();
        let dest = temp.path().join("library.jar");
        std::fs::write(&dest, b"previous").unwrap();
        let (url, server) = response_server(b"new").await;
        let task = DownloadTask {
            url,
            dest: dest.clone(),
            size: Some(3),
            sha1: Some(sha1_hex(b"new")),
        };
        run_batch(&reqwest::Client::new(), vec![task], 1, None)
            .await
            .unwrap();
        server.finish().await;
        assert_eq!(std::fs::read(&dest).unwrap(), b"new");
        assert_eq!(std::fs::read_dir(temp.path()).unwrap().count(), 1);
    }

    #[tokio::test]
    async fn rejects_duplicate_destinations_before_network_or_publication() {
        let temp = tempfile::tempdir().unwrap();
        let task = DownloadTask {
            url: "invalid://not-requested".into(),
            dest: temp.path().join("library.jar"),
            size: None,
            sha1: None,
        };
        let result = run_batch(&reqwest::Client::new(), vec![task.clone(), task], 2, None).await;
        assert!(matches!(result, Err(DownloadError::Duplicate(_))));
        assert_eq!(std::fs::read_dir(temp.path()).unwrap().count(), 0);
    }

    #[tokio::test]
    async fn dropping_batch_cancels_in_progress_worker_and_preserves_destination() {
        let temp = tempfile::tempdir().unwrap();
        let dest = temp.path().join("library.jar");
        std::fs::write(&dest, b"previous").unwrap();
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let url = format!("http://{}/file", listener.local_addr().unwrap());
        let (started_tx, started_rx) = tokio::sync::oneshot::channel();
        let server = tokio::spawn(async move {
            let (mut socket, _) = listener.accept().await.unwrap();
            let mut request = [0; 2048];
            assert!(socket.read(&mut request).await.unwrap() > 0);
            socket
                .write_all(b"HTTP/1.1 200 OK\r\nContent-Length: 100\r\n\r\na")
                .await
                .unwrap();
            started_tx.send(()).unwrap();
            let mut remaining = [0; 32];
            let result = socket.read(&mut remaining).await;
            assert!(
                matches!(result, Ok(0) | Err(_)),
                "Cancelled worker left HTTP response alive"
            );
        });
        let task = DownloadTask {
            url,
            dest: dest.clone(),
            size: Some(100),
            sha1: None,
        };
        let batch =
            tokio::spawn(
                async move { run_batch(&reqwest::Client::new(), vec![task], 1, None).await },
            );
        tokio::time::timeout(std::time::Duration::from_secs(5), started_rx)
            .await
            .unwrap()
            .unwrap();
        batch.abort();
        assert!(batch.await.unwrap_err().is_cancelled());
        tokio::time::timeout(std::time::Duration::from_secs(5), server)
            .await
            .unwrap()
            .unwrap();
        assert_eq!(std::fs::read(dest).unwrap(), b"previous");
        assert_eq!(std::fs::read_dir(temp.path()).unwrap().count(), 1);
    }

    #[tokio::test]
    async fn batch_presets_bound_the_first_wave_of_requests() {
        use std::sync::{
            atomic::{AtomicUsize, Ordering},
            Arc,
        };
        use tokio::sync::{mpsc, Semaphore};

        let deadline = std::time::Duration::from_secs(10);
        for limit in [4, 8, 12] {
            let total = limit + 2;
            let temp = tempfile::tempdir().unwrap();
            let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
            let url = format!("http://{}/asset", listener.local_addr().unwrap());
            let release = Arc::new(Semaphore::new(0));
            let active = Arc::new(AtomicUsize::new(0));
            let peak = Arc::new(AtomicUsize::new(0));
            let (arrived_tx, mut arrived_rx) = mpsc::channel(total);
            let server_release = release.clone();
            let server_peak = peak.clone();
            let server = tokio::spawn(async move {
                let mut requests = tokio::task::JoinSet::new();
                for _ in 0..total {
                    let (mut socket, _) = listener.accept().await.unwrap();
                    let release = server_release.clone();
                    let active = active.clone();
                    let peak = server_peak.clone();
                    let arrived = arrived_tx.clone();
                    requests.spawn(async move {
                        let mut reader = tokio::io::BufReader::new(&mut socket);
                        let mut line = String::new();
                        loop {
                            line.clear();
                            let bytes = tokio::io::AsyncBufReadExt::read_line(&mut reader, &mut line)
                                .await
                                .unwrap();
                            if bytes == 0 || line == "\r\n" {
                                break;
                            }
                        }
                        let count = active.fetch_add(1, Ordering::SeqCst) + 1;
                        peak.fetch_max(count, Ordering::SeqCst);
                        arrived.send(()).await.unwrap();
                        release.acquire().await.unwrap().forget();
                        active.fetch_sub(1, Ordering::SeqCst);
                        socket
                            .write_all(b"HTTP/1.1 200 OK\r\nContent-Length: 1\r\nConnection: close\r\n\r\nx")
                            .await
                            .unwrap();
                    });
                }
                while let Some(request) = requests.join_next().await {
                    request.unwrap();
                }
            });
            let tasks = (0..total)
                .map(|index| DownloadTask {
                    url: url.clone(),
                    dest: temp.path().join(format!("{index}.asset")),
                    size: Some(1),
                    sha1: None,
                })
                .collect();
            let batch = tokio::spawn(async move {
                run_batch(&reqwest::Client::new(), tasks, limit, None).await
            });
            tokio::time::timeout(deadline, async {
                for _ in 0..limit {
                    arrived_rx.recv().await.unwrap();
                }
            })
            .await
            .unwrap();
            release.add_permits(total);
            tokio::time::timeout(deadline, batch)
                .await
                .unwrap()
                .unwrap()
                .unwrap();
            tokio::time::timeout(deadline, server)
                .await
                .unwrap()
                .unwrap();
            assert_eq!(peak.load(Ordering::SeqCst), limit);
            assert_eq!(std::fs::read_dir(temp.path()).unwrap().count(), total);
        }
    }

    #[test]
    fn retry_after_parser_caps_delay_and_classifies_statuses() {
        let mut headers = reqwest::header::HeaderMap::new();
        headers.insert(reqwest::header::RETRY_AFTER, "2".parse().unwrap());
        assert_eq!(parse_retry_after_ms(&headers), Some(2000));
        headers.insert(reqwest::header::RETRY_AFTER, "999".parse().unwrap());
        assert_eq!(parse_retry_after_ms(&headers), Some(10_000));

        assert!(is_retryable_download_error(&DownloadError::HttpStatus {
            status: reqwest::StatusCode::SERVICE_UNAVAILABLE
        }));
        assert!(is_retryable_download_error(&DownloadError::HttpStatus {
            status: reqwest::StatusCode::TOO_MANY_REQUESTS
        }));
        assert!(!is_retryable_download_error(&DownloadError::HttpStatus {
            status: reqwest::StatusCode::NOT_FOUND
        }));
        assert!(!is_retryable_download_error(&DownloadError::HttpStatus {
            status: reqwest::StatusCode::FORBIDDEN
        }));
    }

    #[tokio::test]
    async fn transient_failure_does_not_abort_batch_and_recovers_in_retry_wave() {
        use std::sync::atomic::{AtomicUsize, Ordering};

        let temp = tempfile::tempdir().unwrap();
        let flaky_hits = Arc::new(AtomicUsize::new(0));
        let flaky_hits_server = flaky_hits.clone();
        let server = ingot_test_support::LoopbackServer::with_handler(move |req| {
            if req.path == "/flaky" {
                let hit = flaky_hits_server.fetch_add(1, Ordering::SeqCst);
                if hit == 0 {
                    return ingot_test_support::ResponseSpec::status(503);
                }
                return ingot_test_support::ResponseSpec::bytes(200, b"recovered".to_vec());
            }
            ingot_test_support::ResponseSpec::bytes(200, b"healthy".to_vec())
        })
        .await;

        let tasks = vec![
            DownloadTask {
                url: server.url("/flaky"),
                dest: temp.path().join("flaky.asset"),
                size: Some(9),
                sha1: None,
            },
            DownloadTask {
                url: server.url("/ok"),
                dest: temp.path().join("ok.asset"),
                size: Some(7),
                sha1: None,
            },
        ];

        run_batch_with_policy(&reqwest::Client::new(), tasks, 2, None, true)
            .await
            .unwrap();

        assert_eq!(flaky_hits.load(Ordering::SeqCst), 2);
        assert_eq!(
            std::fs::read(temp.path().join("flaky.asset")).unwrap(),
            b"recovered"
        );
        assert_eq!(
            std::fs::read(temp.path().join("ok.asset")).unwrap(),
            b"healthy"
        );
    }
}
