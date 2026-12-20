//! Native skin cache and save dialog. Cache failures are nonfatal because the provider is authoritative.
use base64::Engine;
use std::{
    collections::HashMap,
    fs,
    io::Write,
    path::{Path, PathBuf},
    sync::{Arc, Mutex, OnceLock},
};
use tauri::Manager;
use tokio::sync::watch;

type InFlightSender = watch::Sender<Option<Arc<[u8]>>>;
type InFlightMap = Mutex<HashMap<String, InFlightSender>>;

fn skin_inflight() -> &'static InFlightMap {
    static INFLIGHT: OnceLock<InFlightMap> = OnceLock::new();
    INFLIGHT.get_or_init(|| Mutex::new(HashMap::new()))
}

struct InFlightGuard<'a> {
    map: &'a InFlightMap,
    key: String,
    sender: InFlightSender,
}

impl Drop for InFlightGuard<'_> {
    fn drop(&mut self) {
        let mut entries = self
            .map
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        if entries
            .get(&self.key)
            .is_some_and(|existing| existing.same_channel(&self.sender))
        {
            entries.remove(&self.key);
        }
    }
}

enum FlightClaim<'a> {
    Leader(InFlightGuard<'a>),
    Waiter(watch::Receiver<Option<Arc<[u8]>>>),
}

fn claim_flight<'a>(map: &'a InFlightMap, key: &str) -> FlightClaim<'a> {
    let mut entries = map.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
    if let Some(existing) = entries.get(key) {
        return FlightClaim::Waiter(existing.subscribe());
    }
    let (sender, _) = watch::channel(None);
    entries.insert(key.to_owned(), sender.clone());
    FlightClaim::Leader(InFlightGuard {
        map,
        key: key.to_owned(),
        sender,
    })
}

#[derive(thiserror::Error)]
pub(crate) enum DownloadError {
    #[error("Skin URL is empty")]
    EmptyUrl,
    #[error("Invalid skin data URL")]
    InvalidDataUrl,
    #[error("Invalid base64 skin data: {0}")]
    Decode(#[from] base64::DecodeError),
    #[error("Native path resolution failed: {0}")]
    Path(#[source] tauri::Error),
    #[error("Skin request failed")]
    Transport(#[source] reqwest::Error),
    #[error("Skin response failed")]
    Body(#[source] reqwest::Error),
    #[error("Skin provider returned HTTP {0}")]
    HttpStatus(reqwest::StatusCode),
    #[error("Skin file I/O failed: {0}")]
    Io(#[from] std::io::Error),
    #[cfg(not(target_os = "android"))]
    #[error("Invalid destination file path")]
    InvalidDestination,
    #[cfg(target_os = "android")]
    #[error("Skin sharing failed: {0}")]
    ShareFailed(String),
    #[error("Skin task failed: {0}")]
    Task(#[from] tokio::task::JoinError),
}

impl std::fmt::Debug for DownloadError {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        formatter
            .debug_struct("DownloadError")
            .field("message", &self.to_string())
            .finish_non_exhaustive()
    }
}

fn cache_dir<R: tauri::Runtime>(app: &tauri::AppHandle<R>) -> Result<PathBuf, DownloadError> {
    app.path()
        .app_cache_dir()
        .or_else(|_| app.path().app_data_dir())
        .map(|path| path.join("skins"))
        .map_err(DownloadError::Path)
}

async fn skin_bytes(
    client: &reqwest::Client,
    cache: &Path,
    url: &str,
) -> Result<Vec<u8>, DownloadError> {
    skin_bytes_with_inflight(client, cache, url, skin_inflight()).await
}

async fn read_cached_skin(path: PathBuf) -> Result<Option<Vec<u8>>, DownloadError> {
    match tokio::task::spawn_blocking(move || fs::read(path)).await? {
        Ok(bytes) => Ok(Some(bytes)),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(None),
        Err(error) => {
            eprintln!("Skin cache read failed; fetching from provider: {error}");
            Ok(None)
        }
    }
}

async fn skin_bytes_with_inflight(
    client: &reqwest::Client,
    cache: &Path,
    url: &str,
    inflight: &InFlightMap,
) -> Result<Vec<u8>, DownloadError> {
    if url.trim().is_empty() {
        return Err(DownloadError::EmptyUrl);
    }
    if url.starts_with("data:") {
        let (prefix, encoded) = url.split_once(',').ok_or(DownloadError::InvalidDataUrl)?;
        if prefix != "data:image/png;base64" {
            return Err(DownloadError::InvalidDataUrl);
        }
        return Ok(base64::engine::general_purpose::STANDARD.decode(encoded.trim())?);
    }
    let hash = uuid::Uuid::new_v3(&uuid::Uuid::NAMESPACE_URL, url.as_bytes());
    let cached = cache.join(format!("{hash:x}.png"));

    if let Some(bytes) = read_cached_skin(cached.clone()).await? {
        return Ok(bytes);
    }

    let mut waited_for_leader = false;
    let guard = loop {
        match claim_flight(inflight, url) {
            FlightClaim::Leader(guard) => break Some(guard),
            FlightClaim::Waiter(mut receiver) => {
                if let Ok(value) = receiver.wait_for(Option::is_some).await {
                    if let Some(bytes) = value.as_ref() {
                        return Ok(bytes.to_vec());
                    }
                }
                if let Some(bytes) = read_cached_skin(cached.clone()).await? {
                    return Ok(bytes);
                }
                if waited_for_leader {
                    break claim_direct_after_wait(inflight, url);
                }
                waited_for_leader = true;
            }
        }
    };

    let response = client
        .get(url)
        .send()
        .await
        .map_err(|error| DownloadError::Transport(error.without_url()))?;
    if !response.status().is_success() {
        return Err(DownloadError::HttpStatus(response.status()));
    }
    let bytes = response
        .bytes()
        .await
        .map_err(|error| DownloadError::Body(error.without_url()))?
        .to_vec();
    let shared: Arc<[u8]> = Arc::from(bytes.as_slice());
    let cache_bytes = Arc::clone(&shared);
    let cache_dir = cache.to_owned();
    let cache_path = cached;
    if let Err(error) = tokio::task::spawn_blocking(move || {
        fs::create_dir_all(cache_dir)?;
        // Preview cache entries are disposable; skip fsync and rely on atomic rename.
        write_staged_skin_file(&cache_path, &cache_bytes, false)
    })
    .await?
    {
        eprintln!("Skin fetched, but optional cache write failed: {error}");
    }
    if let Some(guard) = guard {
        let _ = guard.sender.send(Some(shared));
    }
    Ok(bytes)
}

fn claim_direct_after_wait<'a>(map: &'a InFlightMap, key: &str) -> Option<InFlightGuard<'a>> {
    match claim_flight(map, key) {
        FlightClaim::Leader(guard) => Some(guard),
        FlightClaim::Waiter(_) => None,
    }
}

pub(crate) async fn get_skin_data_url<R: tauri::Runtime>(
    app: tauri::AppHandle<R>,
    skin_url: String,
) -> Result<String, DownloadError> {
    let bytes = skin_bytes(&crate::app::state(&app).http, &cache_dir(&app)?, &skin_url).await?;
    let encoded = base64::engine::general_purpose::STANDARD.encode(bytes);
    Ok(format!("data:image/png;base64,{encoded}"))
}

pub(crate) async fn save_skin_to_downloads<R: tauri::Runtime>(
    app: tauri::AppHandle<R>,
    username: String,
    skin_url: String,
) -> Result<String, DownloadError> {
    let bytes = skin_bytes(&crate::app::state(&app).http, &cache_dir(&app)?, &skin_url).await?;
    let default_name = download_filename(&username);
    #[cfg(target_os = "android")]
    {
        let export_dir = app
            .path()
            .app_cache_dir()
            .map_err(DownloadError::Path)?
            .join("skin-exports");
        let destination = export_dir.join(&default_name);
        let write_dest = destination.clone();
        tokio::task::spawn_blocking(move || {
            std::fs::create_dir_all(&export_dir)?;
            prune_skin_exports(&export_dir, &write_dest);
            publish_skin_file(&write_dest, &bytes)
        })
        .await??;
        let window = app.get_webview_window("main").ok_or_else(|| {
            DownloadError::ShareFailed("Android share window is unavailable".to_owned())
        })?;
        let path_json = serde_json::to_string(&destination.to_string_lossy().into_owned())
            .map_err(|_| {
                DownloadError::ShareFailed("Could not encode skin export path".to_owned())
            })?;
        let title_json = serde_json::to_string(&default_name).map_err(|_| {
            DownloadError::ShareFailed("Could not encode skin export name".to_owned())
        })?;
        let script = format!(
            "(() => {{ const host = window.IngotHost; if (!host || !host.shareFile) {{ throw new Error('Share bridge unavailable'); }} host.shareFile({path_json}, 'image/png', {title_json}); }})()"
        );
        window
            .eval(&script)
            .map_err(|error| DownloadError::ShareFailed(error.to_string()))?;
        Ok(destination.to_string_lossy().into_owned())
    }
    #[cfg(not(target_os = "android"))]
    {
        let directory = app
            .path()
            .download_dir()
            .or_else(|_| app.path().app_data_dir())
            .map_err(DownloadError::Path)?;
        let file_path = tokio::task::spawn_blocking(move || {
            use tauri_plugin_dialog::DialogExt;
            app.dialog()
                .file()
                .set_title("Save Skin As")
                .set_directory(directory)
                .set_file_name(default_name)
                .add_filter("PNG Image (*.png)", &["png"])
                .blocking_save_file()
        })
        .await?;
        let target = match file_path {
            Some(path) => path
                .into_path()
                .map_err(|_| DownloadError::InvalidDestination)?,
            None => return Ok(String::new()),
        };
        let destination = target.clone();
        tokio::task::spawn_blocking(move || publish_skin_file(&destination, &bytes)).await??;
        Ok(target.to_string_lossy().into_owned())
    }
}

fn download_filename(username: &str) -> String {
    let clean = username
        .chars()
        .map(|character| {
            if character.is_alphanumeric() || character == '_' || character == '-' {
                character
            } else {
                '_'
            }
        })
        .collect::<String>();
    if clean.is_empty() {
        return "minecraft-skin.png".into();
    }
    format!("{clean}-skin.png")
}

#[cfg(any(target_os = "android", test))]
fn prune_skin_exports(export_dir: &Path, keep: &Path) {
    let entries = match fs::read_dir(export_dir) {
        Ok(entries) => entries,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return,
        Err(error) => {
            eprintln!(
                "Skin export cleanup skipped for {}: {error}",
                export_dir.display()
            );
            return;
        }
    };
    for entry in entries {
        let entry = match entry {
            Ok(entry) => entry,
            Err(error) => {
                eprintln!("Skin export cleanup skipped unreadable entry: {error}");
                continue;
            }
        };
        let path = entry.path();
        if path == keep {
            continue;
        }
        let file_type = match entry.file_type() {
            Ok(file_type) => file_type,
            Err(error) => {
                eprintln!("Skin export cleanup skipped {}: {error}", path.display());
                continue;
            }
        };
        if !file_type.is_file() {
            continue;
        }
        if let Err(error) = fs::remove_file(&path) {
            if error.kind() != std::io::ErrorKind::NotFound {
                eprintln!("Skin export cleanup failed for {}: {error}", path.display());
            }
        }
    }
}

fn publish_skin_file(destination: &Path, bytes: &[u8]) -> Result<(), std::io::Error> {
    write_staged_skin_file(destination, bytes, true)
}

fn write_staged_skin_file(
    destination: &Path,
    bytes: &[u8],
    sync_file: bool,
) -> Result<(), std::io::Error> {
    let parent = destination
        .parent()
        .ok_or_else(|| std::io::Error::other("missing skin destination parent"))?;
    let mut stage = tempfile::NamedTempFile::new_in(parent)?;
    stage.write_all(bytes)?;
    if sync_file {
        stage.as_file().sync_all()?;
    }
    stage.persist(destination).map_err(|error| error.error)?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[tokio::test]
    async fn failed_skin_transport_does_not_expose_signed_url() {
        let cache = tempfile::tempdir().unwrap();
        let client = reqwest::Client::builder().no_proxy().build().unwrap();
        let error = skin_bytes(
            &client,
            cache.path(),
            "http://127.0.0.1:0/skin?token=private-signature",
        )
        .await
        .unwrap_err();
        assert!(matches!(error, DownloadError::Transport(_)));
        assert!(!format!("{error:?} {error}").contains("private-signature"));
        let DownloadError::Transport(source) = error else {
            unreachable!()
        };
        assert!(source.url().is_none());
    }
    #[tokio::test]
    async fn invalid_or_missing_data_fails_without_cache_effects() {
        let cache = tempfile::tempdir().unwrap();
        let client = reqwest::Client::new();
        assert!(matches!(
            skin_bytes(&client, cache.path(), "").await,
            Err(DownloadError::EmptyUrl)
        ));
        assert!(matches!(
            skin_bytes(&client, cache.path(), "data:image/png;base64").await,
            Err(DownloadError::InvalidDataUrl)
        ));
        assert!(matches!(
            skin_bytes(&client, cache.path(), "data:text/plain;base64,YWJj").await,
            Err(DownloadError::InvalidDataUrl)
        ));
        assert_eq!(
            skin_bytes(&client, cache.path(), "data:image/png;base64,YWJj")
                .await
                .unwrap(),
            b"abc"
        );
        assert_eq!(fs::read_dir(cache.path()).unwrap().count(), 0);
    }
    #[test]
    fn save_failure_keeps_destination_and_removes_staging() {
        let root = tempfile::tempdir().unwrap();
        let destination = root.path().join("destination.png");
        fs::create_dir(&destination).unwrap();
        fs::write(destination.join("existing"), b"keep").unwrap();
        assert!(publish_skin_file(&destination, b"replacement").is_err());
        assert_eq!(fs::read(destination.join("existing")).unwrap(), b"keep");
        assert_eq!(fs::read_dir(root.path()).unwrap().count(), 1);
    }

    #[test]
    fn prune_skin_exports_removes_old_files_and_preserves_target_and_directories() {
        let root = tempfile::tempdir().unwrap();
        let old_a = root.path().join("alice-skin.png");
        let old_b = root.path().join("bob-skin.png");
        let keep = root.path().join("current-skin.png");
        let subdir = root.path().join("nested");
        fs::write(&old_a, b"old-a").unwrap();
        fs::write(&old_b, b"old-b").unwrap();
        fs::write(&keep, b"current").unwrap();
        fs::create_dir_all(&subdir).unwrap();

        prune_skin_exports(root.path(), &keep);

        assert!(!old_a.exists());
        assert!(!old_b.exists());
        assert!(keep.is_file());
        assert!(subdir.is_dir());
    }

    #[tokio::test]
    async fn concurrent_skin_requests_share_single_http_fetch() {
        use std::sync::atomic::{AtomicUsize, Ordering};
        use tokio::io::{AsyncReadExt, AsyncWriteExt};
        use tokio::net::TcpListener;

        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        let hits = Arc::new(AtomicUsize::new(0));
        let server_hits = Arc::clone(&hits);

        let server = tokio::spawn(async move {
            loop {
                let Ok((mut stream, _)) = listener.accept().await else {
                    break;
                };
                server_hits.fetch_add(1, Ordering::SeqCst);
                let mut buf = [0u8; 1024];
                let _ = stream.read(&mut buf).await;
                tokio::time::sleep(std::time::Duration::from_millis(50)).await;
                let body = b"png-bytes";
                let response = format!(
                    "HTTP/1.1 200 OK\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
                    body.len()
                );
                let _ = stream.write_all(response.as_bytes()).await;
                let _ = stream.write_all(body).await;
            }
        });

        let cache = tempfile::tempdir().unwrap();
        let client = reqwest::Client::builder().no_proxy().build().unwrap();
        let inflight = InFlightMap::default();
        let url = format!("http://{addr}/skin.png");

        let (r1, r2, r3) = tokio::join!(
            skin_bytes_with_inflight(&client, cache.path(), &url, &inflight),
            skin_bytes_with_inflight(&client, cache.path(), &url, &inflight),
            skin_bytes_with_inflight(&client, cache.path(), &url, &inflight),
        );

        server.abort();
        assert_eq!(r1.unwrap(), b"png-bytes");
        assert_eq!(r2.unwrap(), b"png-bytes");
        assert_eq!(r3.unwrap(), b"png-bytes");
        assert_eq!(hits.load(Ordering::SeqCst), 1);
        assert!(inflight.lock().unwrap().is_empty());
    }
}
