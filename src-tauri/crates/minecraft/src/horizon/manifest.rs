use super::models::{HorizonChannel, HorizonError, HorizonRelease};
use serde::{Deserialize, Serialize};
use std::fs;
use std::path::Path;
use std::time::{Duration, SystemTime, UNIX_EPOCH};

const GITHUB_RELEASES_URL: &str =
    "https://api.github.com/repos/horizon-rust/horizon/releases?per_page=100";
const CACHE_TTL: Duration = Duration::from_secs(15 * 60);
const DEFAULT_HORIZON_TARGET_MC_VERSION: &str = "26.3";
pub const ANDROID_EMBEDDED_HORIZON_TAG: &str = "android-cb2cd02e374f";

#[derive(Debug, Deserialize)]
struct GithubReleaseAsset {
    name: String,
    browser_download_url: String,
    size: u64,
}

#[derive(Debug, Deserialize)]
struct GithubRelease {
    tag_name: String,
    name: Option<String>,
    published_at: Option<String>,
    #[serde(default)]
    assets: Vec<GithubReleaseAsset>,
}

#[derive(Debug, Serialize, Deserialize)]
struct CacheMeta {
    etag: Option<String>,
    cached_at: u64,
}

pub fn parse_horizon_channel(tag: &str) -> Option<HorizonChannel> {
    if tag.starts_with("launcher@")
        || tag.starts_with("launcher-")
        || tag.starts_with("nightly-source/")
    {
        return None;
    }
    if tag.starts_with("nightly") {
        Some(HorizonChannel::Nightly)
    } else if tag.starts_with('v') {
        Some(HorizonChannel::Stable)
    } else {
        Some(HorizonChannel::Nightly)
    }
}

pub fn target_platform_asset_name() -> Option<&'static str> {
    #[cfg(all(target_os = "windows", target_arch = "x86_64"))]
    {
        Some("horizon-windows-x64.zip")
    }
    #[cfg(all(target_os = "linux", target_arch = "x86_64"))]
    {
        Some("horizon-linux-x86_64.tar.gz")
    }
    #[cfg(all(target_os = "macos", target_arch = "aarch64"))]
    {
        Some("horizon-macos-arm64.zip")
    }
    #[cfg(not(any(
        all(target_os = "windows", target_arch = "x86_64"),
        all(target_os = "linux", target_arch = "x86_64"),
        all(target_os = "macos", target_arch = "aarch64")
    )))]
    {
        None
    }
}

type HorizonReleaseCacheMap =
    std::collections::HashMap<std::path::PathBuf, (std::time::Instant, Vec<HorizonRelease>)>;

fn horizon_memory_cache() -> &'static std::sync::RwLock<HorizonReleaseCacheMap> {
    static CACHE: std::sync::OnceLock<std::sync::RwLock<HorizonReleaseCacheMap>> =
        std::sync::OnceLock::new();
    CACHE.get_or_init(|| std::sync::RwLock::new(std::collections::HashMap::new()))
}

pub async fn fetch_horizon_releases(
    client: &reqwest::Client,
    cache_dir: &Path,
) -> Result<Vec<HorizonRelease>, HorizonError> {
    let Some(expected_asset) = target_platform_asset_name() else {
        return Ok(Vec::new());
    };

    let cache_key = cache_dir.to_path_buf();
    if let Ok(guard) = horizon_memory_cache().read() {
        if let Some((cached_at, releases)) = guard.get(&cache_key) {
            if cached_at.elapsed() < CACHE_TTL {
                return Ok(releases.clone());
            }
        }
    }

    let cache_file = cache_dir.join("horizon_releases.json");
    let meta_file = cache_dir.join("horizon_releases_meta.json");

    let now_secs = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0);

    let meta_file_for_read = meta_file.clone();
    let cache_file_for_read = cache_file.clone();
    let (cached_meta, disk_releases): (Option<CacheMeta>, Option<Vec<HorizonRelease>>) =
        match tokio::task::spawn_blocking(move || {
            let meta: Option<CacheMeta> = fs::read_to_string(&meta_file_for_read)
                .ok()
                .and_then(|data| serde_json::from_str(&data).ok());
            let releases = fs::read_to_string(&cache_file_for_read)
                .ok()
                .and_then(|content| serde_json::from_str::<Vec<HorizonRelease>>(&content).ok());
            (meta, releases)
        })
        .await
        {
            Ok(pair) => pair,
            Err(join_err) => {
                eprintln!("[Horizon] Warning: cache read task failed: {join_err}");
                (None, None)
            }
        };

    if let (Some(ref meta), Some(releases)) = (&cached_meta, &disk_releases) {
        if now_secs.saturating_sub(meta.cached_at) < CACHE_TTL.as_secs() {
            if let Ok(mut guard) = horizon_memory_cache().write() {
                guard.insert(cache_key, (std::time::Instant::now(), releases.clone()));
            }
            return Ok(releases.clone());
        }
    }

    let mut request = client
        .get(GITHUB_RELEASES_URL)
        .header("User-Agent", "Ingot-Launcher");

    if let Some(etag) = cached_meta.as_ref().and_then(|m| m.etag.as_deref()) {
        request = request.header("If-None-Match", etag);
    }

    let response = match request.send().await {
        Ok(res) => res,
        Err(err) => {
            if let Some(releases) = disk_releases {
                if let Ok(mut guard) = horizon_memory_cache().write() {
                    guard.insert(cache_key, (std::time::Instant::now(), releases.clone()));
                }
                return Ok(releases);
            }
            return Err(HorizonError::Transport(err));
        }
    };

    if response.status() == reqwest::StatusCode::NOT_MODIFIED {
        if let Some(mut meta) = cached_meta {
            meta.cached_at = now_secs;
            if let Ok(meta_json) = serde_json::to_string(&meta) {
                let meta_file_write = meta_file.clone();
                let _ = tokio::task::spawn_blocking(move || {
                    let _ = fs::write(&meta_file_write, meta_json);
                })
                .await;
            }
        }
        if let Some(releases) = disk_releases {
            if let Ok(mut guard) = horizon_memory_cache().write() {
                guard.insert(cache_key, (std::time::Instant::now(), releases.clone()));
            }
            return Ok(releases);
        }
    }

    if response.status() == reqwest::StatusCode::FORBIDDEN {
        if let Some(releases) = disk_releases {
            eprintln!("[Horizon] Warning: GitHub API rate limited; serving cached releases.");
            if let Ok(mut guard) = horizon_memory_cache().write() {
                guard.insert(cache_key, (std::time::Instant::now(), releases.clone()));
            }
            return Ok(releases);
        }
    }

    let etag = response
        .headers()
        .get("ETag")
        .and_then(|val| val.to_str().ok())
        .map(|s| s.to_string());

    let raw_releases: Vec<GithubRelease> = response.error_for_status()?.json().await?;
    let mut parsed_releases = Vec::new();
    for release in raw_releases {
        let Some(channel) = parse_horizon_channel(&release.tag_name) else {
            continue;
        };

        let matched_asset = release
            .assets
            .into_iter()
            .find(|asset| asset.name.eq_ignore_ascii_case(expected_asset));

        let display_name = release
            .name
            .filter(|n| !n.trim().is_empty())
            .unwrap_or_else(|| release.tag_name.clone());

        parsed_releases.push(HorizonRelease {
            tag: release.tag_name,
            name: display_name,
            published_at: release.published_at,
            channel,
            target_game_version: DEFAULT_HORIZON_TARGET_MC_VERSION.to_string(),
            asset_url: matched_asset
                .as_ref()
                .map(|a| a.browser_download_url.clone()),
            asset_name: matched_asset.as_ref().map(|a| a.name.clone()),
            asset_size: matched_asset.as_ref().map(|a| a.size),
        });
    }

    if let Ok(mut guard) = horizon_memory_cache().write() {
        guard.insert(
            cache_key,
            (std::time::Instant::now(), parsed_releases.clone()),
        );
    }

    let cache_dir_owned = cache_dir.to_path_buf();
    let serialized = serde_json::to_string(&parsed_releases).ok();
    let meta_json = serde_json::to_string(&CacheMeta {
        etag,
        cached_at: now_secs,
    })
    .ok();
    if let (Some(serialized), Some(meta_json)) = (serialized, meta_json) {
        let _ = tokio::task::spawn_blocking(move || {
            let _ = fs::create_dir_all(&cache_dir_owned);
            let _ = fs::write(&cache_file, serialized);
            let _ = fs::write(&meta_file, meta_json);
        })
        .await;
    }

    Ok(parsed_releases)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_parse_horizon_channel() {
        assert_eq!(
            parse_horizon_channel("nightly-2026-10-31"),
            Some(HorizonChannel::Nightly)
        );
        assert_eq!(
            parse_horizon_channel("nightly"),
            Some(HorizonChannel::Nightly)
        );
        assert_eq!(
            parse_horizon_channel("v0.2.30"),
            Some(HorizonChannel::Stable)
        );
        assert_eq!(
            parse_horizon_channel("v2026.10.19"),
            Some(HorizonChannel::Stable)
        );
        assert_eq!(parse_horizon_channel("launcher@0.2.30"), None);
        assert_eq!(parse_horizon_channel("launcher-v0.1.1"), None);
        assert_eq!(parse_horizon_channel("nightly-source/2026-10-31"), None);
    }

    #[test]
    fn test_parse_release_json_filtering() {
        let json_data = r#"[
            {
                "tag_name": "launcher@0.2.30",
                "name": "Horizon launcher",
                "assets": []
            },
            {
                "tag_name": "nightly-2026-10-31",
                "name": "Nightly 2026-10-31",
                "published_at": "2026-10-31T08:00:00Z",
                "assets": [
                    {
                        "name": "horizon-windows-x64.zip",
                        "browser_download_url": "https://example.com/windows.zip",
                        "size": 12345
                    },
                    {
                        "name": "horizon-linux-x86_64.tar.gz",
                        "browser_download_url": "https://example.com/linux.tar.gz",
                        "size": 12345
                    }
                ]
            }
        ]"#;

        let raw: Vec<GithubRelease> = serde_json::from_str(json_data).unwrap();
        assert_eq!(raw.len(), 2);
        let channel_0 = parse_horizon_channel(&raw[0].tag_name);
        assert_eq!(channel_0, None);
        let channel_1 = parse_horizon_channel(&raw[1].tag_name);
        assert_eq!(channel_1, Some(HorizonChannel::Nightly));
    }
}
