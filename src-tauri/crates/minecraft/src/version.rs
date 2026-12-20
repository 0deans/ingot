use crate::launcher::rules::RuleEntry;
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::{OnceLock, RwLock};
use std::time::{Duration, Instant};

const MOJANG_MANIFEST_URL: &str = "https://piston-meta.mojang.com/mc/game/version_manifest_v2.json";
const MANIFEST_MEMORY_TTL: Duration = Duration::from_secs(15 * 60);
const METADATA_MAX_ATTEMPTS: usize = 3;

fn is_retryable_metadata_url(url: &str) -> bool {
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

fn is_transient_metadata_status(status: reqwest::StatusCode) -> bool {
    status.is_server_error()
        || status == reqwest::StatusCode::TOO_MANY_REQUESTS
        || status == reqwest::StatusCode::REQUEST_TIMEOUT
}

async fn fetch_json_with_retry<T: serde::de::DeserializeOwned>(
    client: &reqwest::Client,
    url: &str,
) -> Result<T, VersionError> {
    let can_retry = is_retryable_metadata_url(url);
    let mut last_error: Option<reqwest::Error> = None;

    for attempt in 0..METADATA_MAX_ATTEMPTS {
        let resp = match client.get(url).send().await {
            Ok(resp) => resp,
            Err(err) => {
                if can_retry && attempt + 1 < METADATA_MAX_ATTEMPTS {
                    let delay_ms = if attempt == 0 { 300 } else { 900 };
                    tokio::time::sleep(Duration::from_millis(delay_ms)).await;
                    last_error = Some(err);
                    continue;
                }
                return Err(VersionError::Network(err));
            }
        };

        let status = resp.status();
        if is_transient_metadata_status(status) && can_retry && attempt + 1 < METADATA_MAX_ATTEMPTS
        {
            let delay_ms = if attempt == 0 { 300 } else { 900 };
            tokio::time::sleep(Duration::from_millis(delay_ms)).await;
            if let Err(err) = resp.error_for_status() {
                last_error = Some(err);
            }
            continue;
        }

        let resp = resp.error_for_status()?;
        match resp.json::<T>().await {
            Ok(parsed) => return Ok(parsed),
            Err(err) => {
                if err.is_decode() && !(err.is_timeout() || err.is_body()) {
                    return Err(VersionError::Network(err));
                }
                if can_retry && attempt + 1 < METADATA_MAX_ATTEMPTS {
                    let delay_ms = if attempt == 0 { 300 } else { 900 };
                    tokio::time::sleep(Duration::from_millis(delay_ms)).await;
                    last_error = Some(err);
                    continue;
                }
                return Err(VersionError::Network(err));
            }
        }
    }

    match last_error {
        Some(err) => Err(VersionError::Network(err)),
        None => Err(VersionError::NotFound(url.to_string())),
    }
}

fn manifest_memory_cache() -> &'static RwLock<HashMap<PathBuf, (Instant, VersionManifest)>> {
    static CACHE: OnceLock<RwLock<HashMap<PathBuf, (Instant, VersionManifest)>>> = OnceLock::new();
    CACHE.get_or_init(|| RwLock::new(HashMap::new()))
}

#[derive(Debug, Clone, Serialize, Deserialize, specta::Type)]
pub struct VersionManifestEntry {
    pub id: String,
    #[serde(rename = "type")]
    pub version_type: String,
    pub url: String,
    pub time: String,
    #[serde(rename = "releaseTime")]
    pub release_time: String,
    pub sha1: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, specta::Type)]
pub struct VersionManifestLatest {
    pub release: String,
    pub snapshot: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, specta::Type)]
pub struct VersionManifest {
    pub latest: VersionManifestLatest,
    pub versions: Vec<VersionManifestEntry>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DownloadArtifact {
    pub path: Option<String>,
    pub sha1: Option<String>,
    pub size: Option<u64>,
    pub url: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct VersionDownloads {
    pub client: Option<DownloadArtifact>,
    pub server: Option<DownloadArtifact>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct LibraryDownloads {
    pub artifact: Option<DownloadArtifact>,
    pub classifiers: Option<HashMap<String, DownloadArtifact>>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct LibraryEntry {
    pub name: String,
    pub downloads: Option<LibraryDownloads>,
    pub rules: Option<Vec<RuleEntry>>,
    pub natives: Option<HashMap<String, String>>,
    pub url: Option<String>, // Custom maven base url if downloads is not present
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AssetIndexRef {
    pub id: String,
    pub sha1: String,
    pub size: u64,
    #[serde(rename = "totalSize")]
    pub total_size: Option<u64>,
    pub url: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct JavaVersionInfo {
    pub component: Option<String>,
    #[serde(rename = "majorVersion")]
    pub major_version: u32,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(untagged)]
pub enum ArgumentValue {
    Simple(String),
    Structured {
        rules: Option<Vec<RuleEntry>>,
        value: serde_json::Value, // Can be string or array of strings
    },
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
pub struct VersionArguments {
    pub game: Option<Vec<ArgumentValue>>,
    pub jvm: Option<Vec<ArgumentValue>>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct VersionPackage {
    pub id: String,
    pub downloads: Option<VersionDownloads>,
    pub libraries: Vec<LibraryEntry>,
    #[serde(rename = "assetIndex")]
    pub asset_index: Option<AssetIndexRef>,
    #[serde(rename = "mainClass")]
    pub main_class: String,
    pub arguments: Option<VersionArguments>,
    #[serde(rename = "minecraftArguments")]
    pub minecraft_arguments: Option<String>,
    #[serde(rename = "javaVersion")]
    pub java_version: Option<JavaVersionInfo>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AssetObject {
    pub hash: String,
    pub size: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AssetIndex {
    pub objects: HashMap<String, AssetObject>,
}

pub fn should_include_library(lib: &LibraryEntry) -> bool {
    crate::launcher::rules::should_include_library_rules(lib.rules.as_deref())
}

#[derive(Debug, thiserror::Error)]
pub enum VersionError {
    #[error("Network request failed: {0}")]
    Network(#[from] reqwest::Error),

    #[error("JSON deserialization failed: {0}")]
    Json(#[from] serde_json::Error),

    #[error("Minecraft version '{0}' not found in manifest")]
    NotFound(String),

    #[error("I/O error: {0}")]
    Io(#[from] std::io::Error),
}

/// Fetches the Mojang version manifest, caching it locally for 1 hour
pub async fn fetch_version_manifest(
    client: &reqwest::Client,
    cache_dir: &Path,
) -> Result<VersionManifest, VersionError> {
    let cache_key = cache_dir.to_path_buf();
    if let Ok(guard) = manifest_memory_cache().read() {
        if let Some((cached_at, manifest)) = guard.get(&cache_key) {
            if cached_at.elapsed() < MANIFEST_MEMORY_TTL {
                return Ok(manifest.clone());
            }
        }
    }

    let manifest_file = cache_dir.join("version_manifest_v2.json");
    let manifest_file_for_read = manifest_file.clone();
    if let Ok(Some(manifest)) = tokio::task::spawn_blocking(move || {
        let metadata = fs::metadata(&manifest_file_for_read).ok()?;
        let modified = metadata.modified().ok()?;
        let elapsed = modified.elapsed().ok()?;
        if elapsed.as_secs() >= 3600 {
            return None;
        }
        let data = fs::read_to_string(&manifest_file_for_read).ok()?;
        serde_json::from_str::<VersionManifest>(&data).ok()
    })
    .await
    {
        if let Ok(mut guard) = manifest_memory_cache().write() {
            guard.insert(cache_key, (Instant::now(), manifest.clone()));
        }
        return Ok(manifest);
    }

    let manifest: VersionManifest = fetch_json_with_retry(client, MOJANG_MANIFEST_URL).await?;

    if let Ok(mut guard) = manifest_memory_cache().write() {
        guard.insert(cache_key, (Instant::now(), manifest.clone()));
    }

    let cache_dir_owned = cache_dir.to_path_buf();
    let serialized = serde_json::to_string(&manifest).ok();
    let _ = tokio::task::spawn_blocking(move || {
        let _ = fs::create_dir_all(&cache_dir_owned);
        if let Some(data) = serialized {
            let _ = fs::write(&manifest_file, data);
        }
    })
    .await;

    Ok(manifest)
}

/// Fetches the detailed VersionPackage for a specific game version
pub async fn fetch_version_package(
    client: &reqwest::Client,
    cache_dir: &Path,
    game_version: &str,
) -> Result<VersionPackage, VersionError> {
    let versions_dir = cache_dir.join("versions").join(game_version);
    let pkg_file = versions_dir.join(format!("{}.json", game_version));

    let pkg_file_for_read = pkg_file.clone();
    if let Ok(Some(pkg)) = tokio::task::spawn_blocking(move || {
        let data = fs::read_to_string(&pkg_file_for_read).ok()?;
        serde_json::from_str::<VersionPackage>(&data).ok()
    })
    .await
    {
        return Ok(pkg);
    }

    let manifest = fetch_version_manifest(client, cache_dir).await?;
    let entry = manifest
        .versions
        .iter()
        .find(|v| v.id == game_version)
        .ok_or_else(|| VersionError::NotFound(game_version.to_string()))?;

    let pkg: VersionPackage = fetch_json_with_retry(client, &entry.url).await?;

    let serialized = serde_json::to_string(&pkg).ok();
    let _ = tokio::task::spawn_blocking(move || {
        let _ = fs::create_dir_all(&versions_dir);
        if let Some(data) = serialized {
            let _ = fs::write(&pkg_file, data);
        }
    })
    .await;

    Ok(pkg)
}

/// Fetches the asset index for a version package
pub async fn fetch_asset_index(
    client: &reqwest::Client,
    assets_dir: &Path,
    asset_ref: &AssetIndexRef,
) -> Result<AssetIndex, VersionError> {
    let indexes_dir = assets_dir.join("indexes");
    let index_file = indexes_dir.join(format!("{}.json", asset_ref.id));

    let index_file_for_read = index_file.clone();
    if let Ok(Some(index)) = tokio::task::spawn_blocking(move || {
        let data = fs::read_to_string(&index_file_for_read).ok()?;
        serde_json::from_str::<AssetIndex>(&data).ok()
    })
    .await
    {
        return Ok(index);
    }

    let index: AssetIndex = fetch_json_with_retry(client, &asset_ref.url).await?;

    let serialized = serde_json::to_string(&index).ok();
    let _ = tokio::task::spawn_blocking(move || {
        let _ = fs::create_dir_all(&indexes_dir);
        if let Some(data) = serialized {
            let _ = fs::write(&index_file, data);
        }
    })
    .await;

    Ok(index)
}
