use super::models::{HorizonChannel, HorizonError, HorizonRelease};
use serde::Deserialize;
use std::collections::HashMap;
use std::io::Read;
use std::path::{Path, PathBuf};
use std::sync::{Mutex, OnceLock};
use std::time::{Duration, Instant};
use tokio::io::AsyncWriteExt;

const RELEASES_URL: &str = "https://api.github.com/repos/0deans/ingot/releases?per_page=100";
const RUNTIME_ASSET: &str = "horizon-android-mc-26.3-arm64-v8a.so";
const GAME_VERSION: &str = "26.3";
const MAX_RUNTIME_SIZE: u64 = 512 * 1024 * 1024;
const CACHE_TTL: Duration = Duration::from_secs(15 * 60);
const MAX_CATALOG_PAGE_BYTES: usize = 12 * 1024 * 1024;
const MAX_CATALOG_BYTES: usize = 32 * 1024 * 1024;
const MAX_TAG_LENGTH: usize = 128;
const SHA256_HEX_LENGTH: usize = 64;
const DEV_RUNTIME_TAG: &str = "android-local-development";
pub const DEV_RUNTIME_SENTINEL: &str = "ingot-bundled-horizon-development-runtime";

mod install;

use install::{install_directory, run_locked, write_record, LIBRARY};

#[derive(Debug, Deserialize)]
struct GithubRelease {
    tag_name: String,
    name: Option<String>,
    published_at: Option<String>,
    #[serde(default)]
    draft: bool,
    #[serde(default)]
    prerelease: bool,
    #[serde(default)]
    assets: Vec<GithubReleaseAsset>,
}

#[derive(Debug, Deserialize)]
struct GithubReleaseAsset {
    name: String,
    browser_download_url: String,
    size: u64,
    digest: Option<String>,
}

#[derive(Debug, Clone)]
struct AndroidRuntimeRelease {
    release: HorizonRelease,
    sha256: String,
}

type ReleaseCache = HashMap<PathBuf, (Instant, Vec<AndroidRuntimeRelease>)>;

fn release_cache() -> &'static Mutex<ReleaseCache> {
    static CACHE: OnceLock<Mutex<ReleaseCache>> = OnceLock::new();
    CACHE.get_or_init(|| Mutex::new(HashMap::new()))
}

pub async fn available_releases(
    client: &reqwest::Client,
    cache_dir: &Path,
) -> Result<Vec<HorizonRelease>, HorizonError> {
    let runtime_releases = match load_runtime_releases(client, cache_dir).await {
        Ok(releases) => releases,
        Err(error) if cfg!(debug_assertions) => {
            eprintln!(
                "[Horizon Android] Could not fetch published versions; the local development runtime remains available: {error}"
            );
            return Ok(vec![development_release()]);
        }
        Err(error) => return Err(error),
    };
    let mut releases = deduplicate_available_releases(runtime_releases);
    if cfg!(debug_assertions) {
        releases.insert(0, development_release());
    }
    Ok(releases)
}

fn sort_runtime_releases(releases: &mut [AndroidRuntimeRelease]) {
    releases.sort_by(|left, right| {
        right
            .release
            .published_at
            .cmp(&left.release.published_at)
            .then_with(|| right.release.tag.cmp(&left.release.tag))
    });
}

fn deduplicate_available_releases(
    mut runtime_releases: Vec<AndroidRuntimeRelease>,
) -> Vec<HorizonRelease> {
    sort_runtime_releases(&mut runtime_releases);
    let mut seen_buckets = std::collections::HashSet::new();
    let mut releases = Vec::new();
    for runtime in runtime_releases {
        let bucket = (
            runtime.release.target_game_version.clone(),
            runtime.release.channel,
        );
        if seen_buckets.insert(bucket) {
            releases.push(runtime.release);
        }
    }
    releases
}

fn development_release() -> HorizonRelease {
    HorizonRelease {
        tag: DEV_RUNTIME_TAG.to_owned(),
        name: format!("Horizon Android {GAME_VERSION} (local development)"),
        published_at: None,
        channel: HorizonChannel::Stable,
        target_game_version: GAME_VERSION.to_owned(),
        asset_url: None,
        asset_name: Some(RUNTIME_ASSET.to_owned()),
        asset_size: None,
    }
}

async fn load_runtime_releases(
    client: &reqwest::Client,
    cache_dir: &Path,
) -> Result<Vec<AndroidRuntimeRelease>, HorizonError> {
    let cache_key = cache_dir.to_path_buf();
    if let Ok(cache) = release_cache().lock() {
        if let Some((cached_at, releases)) = cache.get(&cache_key) {
            if cached_at.elapsed() < CACHE_TTL {
                return Ok(releases.clone());
            }
        }
    }

    let mut page = 1_u32;
    let mut catalog_size = 0_usize;
    let mut seen_tags = std::collections::HashSet::new();
    let mut runtime_releases = Vec::new();
    loop {
        let page_url = format!("{RELEASES_URL}&page={page}");
        let mut response = client
            .get(page_url)
            .header("User-Agent", "Ingot-Launcher")
            .send()
            .await?
            .error_for_status()?;
        let mut bytes = Vec::new();
        while let Some(chunk) = response.chunk().await? {
            if chunk.len() > MAX_CATALOG_PAGE_BYTES.saturating_sub(bytes.len())
                || chunk.len() > MAX_CATALOG_BYTES.saturating_sub(catalog_size)
            {
                return Err(runtime_error(
                    "Ingot release catalog exceeds its size limit.",
                ));
            }
            catalog_size += chunk.len();
            bytes.extend_from_slice(&chunk);
        }
        let raw_releases: Vec<GithubRelease> = serde_json::from_slice(&bytes)?;
        let page_count = raw_releases.len();
        for raw_release in raw_releases {
            let Some(runtime_release) = parse_release(raw_release) else {
                continue;
            };
            if seen_tags.insert(runtime_release.release.tag.clone()) {
                runtime_releases.push(runtime_release);
            }
        }
        if page_count < 100 {
            break;
        }
        page = page
            .checked_add(1)
            .ok_or_else(|| runtime_error("Ingot release catalog page count overflowed."))?;
    }

    sort_runtime_releases(&mut runtime_releases);

    if let Ok(mut cache) = release_cache().lock() {
        cache.insert(cache_key, (Instant::now(), runtime_releases.clone()));
    }

    Ok(runtime_releases)
}

fn parse_release(release: GithubRelease) -> Option<AndroidRuntimeRelease> {
    if release.draft || !valid_published_tag(&release.tag_name) {
        return None;
    }

    let asset = release.assets.into_iter().find(|asset| {
        asset.name == RUNTIME_ASSET
            && asset.size > 0
            && asset.size <= MAX_RUNTIME_SIZE
            && valid_download_url(&release.tag_name, &asset.browser_download_url)
            && asset
                .digest
                .as_deref()
                .and_then(parse_github_digest)
                .is_some()
    })?;
    let sha256 = parse_github_digest(asset.digest.as_deref()?)?;
    let channel = if release.prerelease {
        HorizonChannel::Nightly
    } else {
        HorizonChannel::Stable
    };
    let release_name = release
        .name
        .filter(|name| !name.trim().is_empty())
        .unwrap_or_else(|| format!("Horizon Android {GAME_VERSION} ({})", release.tag_name));

    Some(AndroidRuntimeRelease {
        release: HorizonRelease {
            tag: release.tag_name,
            name: release_name,
            published_at: release.published_at,
            channel,
            target_game_version: GAME_VERSION.to_owned(),
            asset_url: Some(asset.browser_download_url),
            asset_name: Some(asset.name),
            asset_size: Some(asset.size),
        },
        sha256,
    })
}

fn parse_github_digest(digest: &str) -> Option<String> {
    let hash = digest.strip_prefix("sha256:")?;
    if hash.len() != SHA256_HEX_LENGTH || !hash.bytes().all(|byte| byte.is_ascii_hexdigit()) {
        return None;
    }
    Some(hash.to_ascii_lowercase())
}

fn valid_published_tag(tag: &str) -> bool {
    let Some(version) = tag.strip_prefix("android-") else {
        return false;
    };
    !version.is_empty()
        && tag != super::manifest::ANDROID_EMBEDDED_HORIZON_TAG
        && tag != DEV_RUNTIME_TAG
        && tag.len() <= MAX_TAG_LENGTH
        && tag
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || b"-._".contains(&byte))
}

fn valid_download_url(tag: &str, url: &str) -> bool {
    let expected =
        format!("https://github.com/0deans/ingot/releases/download/{tag}/{RUNTIME_ASSET}");
    url == expected
}

pub async fn installed_runtime_path(
    runtime_root: &Path,
    tag: &str,
) -> Result<Option<PathBuf>, HorizonError> {
    if tag != super::manifest::ANDROID_EMBEDDED_HORIZON_TAG && !valid_published_tag(tag) {
        return Ok(None);
    }
    let root = runtime_root.to_owned();
    let tag = tag.to_owned();
    run_locked(move || {
        let resolved = if tag == super::manifest::ANDROID_EMBEDDED_HORIZON_TAG {
            let Some(mapped) = read_legacy_runtime_tag(&root)? else {
                return Ok(None);
            };
            mapped
        } else {
            tag
        };
        let path = install_directory(&root, &resolved)?.join(LIBRARY);
        Ok(installed_runtime_matches_marker(&path)?.then_some(path))
    })
    .await
}

pub async fn cache_legacy_runtime_tag(
    runtime_root: &Path,
    runtime_tag: &str,
) -> Result<(), HorizonError> {
    validate_mapping(runtime_tag)?;
    let root = runtime_root.to_owned();
    let tag = runtime_tag.to_owned();
    run_locked(move || {
        let library = install_directory(&root, &tag)?.join(LIBRARY);
        if !installed_runtime_matches_marker(&library)? {
            return Err(runtime_error(
                "Could not cache an unavailable Horizon Android runtime.",
            ));
        }
        let directory = install_directory(&root, super::manifest::ANDROID_EMBEDDED_HORIZON_TAG)?;
        std::fs::create_dir_all(&directory)?;
        write_record(&directory, "runtime.tag", &tag)
    })
    .await
}

fn validate_mapping(tag: &str) -> Result<(), HorizonError> {
    if !valid_published_tag(tag) {
        return Err(runtime_error(
            "Legacy Horizon Android runtime mapping has an invalid tag.",
        ));
    }
    Ok(())
}

fn read_legacy_runtime_tag(root: &Path) -> Result<Option<String>, HorizonError> {
    let directory = install_directory(root, super::manifest::ANDROID_EMBEDDED_HORIZON_TAG)?;
    let alias_path = directory.join("runtime.tag");
    let metadata = match std::fs::symlink_metadata(&alias_path) {
        Ok(metadata) => metadata,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(None),
        Err(error) => return Err(error.into()),
    };
    if ingot_core::is_link_or_reparse_point(&metadata)
        || !metadata.is_file()
        || metadata.len() > (MAX_TAG_LENGTH + 1) as u64
        || !is_read_only(&metadata)
    {
        return Err(runtime_error(
            "Legacy Horizon Android runtime mapping is invalid.",
        ));
    }
    let contents = std::fs::read_to_string(alias_path)?;
    let tag = contents.trim();
    validate_mapping(tag)?;
    Ok(Some(tag.to_owned()))
}

pub async fn ensure_runtime<FProg>(
    client: &reqwest::Client,
    cache_dir: &Path,
    runtime_root: &Path,
    release: &HorizonRelease,
    report_progress: FProg,
) -> Result<PathBuf, HorizonError>
where
    FProg: Fn(&str, usize, usize, &str) + Send + Sync,
{
    let tag = &release.tag;
    if release.target_game_version != GAME_VERSION {
        return Err(runtime_error(
            "Selected Horizon Android release is invalid.",
        ));
    }
    if release.asset_name.as_deref() != Some(RUNTIME_ASSET) {
        return Err(runtime_error("Selected Horizon Android asset is invalid."));
    }
    if cfg!(debug_assertions) && tag == DEV_RUNTIME_TAG {
        return Ok(PathBuf::from(DEV_RUNTIME_SENTINEL));
    }
    if !valid_published_tag(tag) {
        return Err(runtime_error(
            "Selected Horizon Android runtime tag is invalid.",
        ));
    }
    let runtime_releases = load_runtime_releases(client, cache_dir).await?;
    let published_release = runtime_releases
        .into_iter()
        .find(|runtime| runtime.release.tag == *tag)
        .ok_or_else(|| HorizonError::AssetNotFound(tag.clone()))?;
    if published_release.release.asset_url != release.asset_url
        || published_release.release.asset_size != release.asset_size
        || published_release.release.asset_name != release.asset_name
        || published_release.release.target_game_version != release.target_game_version
    {
        return Err(runtime_error(
            "Selected Horizon Android metadata no longer matches its published release.",
        ));
    }
    let Some(download_url) = release.asset_url.as_deref() else {
        return Err(HorizonError::AssetNotFound(tag.clone()));
    };
    if !valid_download_url(tag, download_url) {
        return Err(runtime_error(
            "Unexpected Horizon Android download address.",
        ));
    }
    let Some(expected_size) = release.asset_size else {
        return Err(runtime_error("Horizon Android release has no asset size."));
    };
    if expected_size == 0 || expected_size > MAX_RUNTIME_SIZE {
        return Err(runtime_error("Horizon Android asset size is invalid."));
    }
    let expected_sha256 = published_release.sha256;

    // Coalesce concurrent requests for the same runtime without blocking offline lookups.
    static DOWNLOAD: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());
    let _download = DOWNLOAD.lock().await;

    report_progress(
        "Verifying Horizon",
        0,
        1,
        "Checking the installed Horizon Android runtime...",
    );
    let root = runtime_root.to_owned();
    let selected = tag.clone();
    let digest = expected_sha256.clone();
    let preparation =
        run_locked(move || install::prepare(&root, &selected, expected_size, &digest)).await?;
    let (stage, output) = match preparation {
        install::Preparation::Ready(path) => {
            report_progress(
                "Horizon ready",
                1,
                1,
                "Using the installed Horizon Android runtime.",
            );
            return Ok(path);
        }
        install::Preparation::Staged { stage, output } => (stage, output),
    };

    report_progress(
        "Downloading Horizon",
        0,
        expected_size as usize,
        &format!("Downloading Horizon Android {}...", release.name),
    );
    download_runtime(
        client,
        download_url,
        tokio::fs::File::from_std(output),
        expected_size,
        &expected_sha256,
        &report_progress,
    )
    .await?;

    let root = runtime_root.to_owned();
    let selected = tag.clone();
    let runtime_path =
        run_locked(move || install::publish(&root, &selected, stage, &expected_sha256)).await?;
    report_progress(
        "Horizon ready",
        expected_size as usize,
        expected_size as usize,
        "Horizon Android runtime installed.",
    );
    Ok(runtime_path)
}

fn installed_runtime_matches_marker(path: &Path) -> Result<bool, HorizonError> {
    let runtime_metadata = match std::fs::symlink_metadata(path) {
        Ok(metadata) => metadata,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(false),
        Err(error) => return Err(error.into()),
    };
    if ingot_core::is_link_or_reparse_point(&runtime_metadata)
        || !runtime_metadata.is_file()
        || runtime_metadata.len() == 0
        || runtime_metadata.len() > MAX_RUNTIME_SIZE
        || !is_read_only(&runtime_metadata)
    {
        return Ok(false);
    }

    let marker_path = install_digest_path(path);
    let marker_metadata = match std::fs::symlink_metadata(&marker_path) {
        Ok(metadata) => metadata,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(false),
        Err(error) => return Err(error.into()),
    };
    if ingot_core::is_link_or_reparse_point(&marker_metadata)
        || !marker_metadata.is_file()
        || marker_metadata.len() > (SHA256_HEX_LENGTH + 2) as u64
        || !is_read_only(&marker_metadata)
    {
        return Ok(false);
    }
    let marker = std::fs::read_to_string(marker_path)?;
    let Some(expected_sha256) = parse_github_digest(&format!("sha256:{}", marker.trim())) else {
        return Ok(false);
    };
    installed_runtime_matches(path, runtime_metadata.len(), &expected_sha256)
}

fn is_read_only(metadata: &std::fs::Metadata) -> bool {
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        metadata.permissions().mode() & 0o222 == 0
    }
    #[cfg(not(unix))]
    {
        metadata.permissions().readonly()
    }
}

fn install_digest_path(runtime_path: &Path) -> PathBuf {
    runtime_path.with_file_name("libhorizon_runtime.so.sha256")
}

fn installed_runtime_matches(
    path: &Path,
    expected_size: u64,
    expected_sha256: &str,
) -> Result<bool, HorizonError> {
    let metadata = match std::fs::symlink_metadata(path) {
        Ok(metadata) => metadata,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(false),
        Err(error) => return Err(error.into()),
    };
    if ingot_core::is_link_or_reparse_point(&metadata)
        || !metadata.is_file()
        || metadata.len() != expected_size
    {
        return Ok(false);
    }

    if !is_read_only(&metadata) {
        return Ok(false);
    }

    let mut file = std::fs::File::open(path)?;
    let mut hasher = ring::digest::Context::new(&ring::digest::SHA256);
    let mut buffer = [0_u8; 64 * 1024];
    loop {
        let count = file.read(&mut buffer)?;
        if count == 0 {
            break;
        }
        hasher.update(&buffer[..count]);
    }
    let actual_sha256 = hasher
        .finish()
        .as_ref()
        .iter()
        .map(|byte| format!("{byte:02x}"))
        .collect::<String>();
    Ok(actual_sha256 == expected_sha256)
}

async fn download_runtime<FProg>(
    client: &reqwest::Client,
    download_url: &str,
    mut output: tokio::fs::File,
    expected_size: u64,
    expected_sha256: &str,
    report_progress: &FProg,
) -> Result<(), HorizonError>
where
    FProg: Fn(&str, usize, usize, &str) + Send + Sync,
{
    let mut response = client
        .get(download_url)
        .header("User-Agent", "Ingot-Launcher")
        .send()
        .await?
        .error_for_status()?;
    if response
        .content_length()
        .is_some_and(|size| size != expected_size)
    {
        return Err(runtime_error(
            "Horizon Android download size does not match.",
        ));
    }

    let mut hasher = ring::digest::Context::new(&ring::digest::SHA256);
    let mut downloaded = 0_u64;
    while let Some(chunk) = response.chunk().await? {
        downloaded = downloaded.saturating_add(chunk.len() as u64);
        if downloaded > expected_size || downloaded > MAX_RUNTIME_SIZE {
            return Err(runtime_error(
                "Horizon Android download exceeded its declared size.",
            ));
        }
        hasher.update(&chunk);
        output.write_all(&chunk).await?;
        report_progress(
            "Downloading Horizon",
            downloaded as usize,
            expected_size as usize,
            "Downloading verified Horizon Android runtime...",
        );
    }
    output.flush().await?;
    output.sync_all().await?;
    drop(output);

    if downloaded != expected_size {
        return Err(runtime_error("Horizon Android download was incomplete."));
    }
    let actual_sha256 = hasher
        .finish()
        .as_ref()
        .iter()
        .map(|byte| format!("{byte:02x}"))
        .collect::<String>();
    if actual_sha256 != expected_sha256 {
        return Err(runtime_error(
            "Horizon Android checksum verification failed.",
        ));
    }

    Ok(())
}

fn runtime_error(message: impl Into<String>) -> HorizonError {
    HorizonError::Preparation(message.into())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;

    const TAG: &str = "android-test";
    const HELLO_DIGEST: &str = "2cf24dba5fb0a30e26e83b2ac5b9e29e1b161e5c1fa7425e73043362938b9824";

    async fn download_fixture(output: fs::File) -> Result<(), HorizonError> {
        let server =
            ingot_test_support::LoopbackServer::scripted(vec![(200, "hello".to_owned())]).await;
        let result = download_runtime(
            &reqwest::Client::new(),
            &server.url("/library"),
            tokio::fs::File::from_std(output),
            5,
            HELLO_DIGEST,
            &|_, _, _, _| {},
        )
        .await;
        server.finish().await;
        result
    }

    #[tokio::test]
    async fn final_write_failure_is_reported_even_when_the_response_hash_matches() {
        let target = tempfile::NamedTempFile::new().unwrap();
        let read_only = fs::File::open(target.path()).unwrap();
        let result = download_fixture(read_only).await;
        assert!(matches!(result, Err(HorizonError::Io(_))));
        assert_eq!(target.as_file().metadata().unwrap().len(), 0);
    }

    fn installed_fixture(directory: &Path) -> PathBuf {
        fs::create_dir(directory).unwrap();
        let library = directory.join("libhorizon_runtime.so");
        let marker = install_digest_path(&library);
        fs::write(&library, b"abc").unwrap();
        fs::write(
            &marker,
            b"ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad\n",
        )
        .unwrap();
        for path in [&library, &marker] {
            let mut permissions = fs::metadata(path).unwrap().permissions();
            permissions.set_readonly(true);
            fs::set_permissions(path, permissions).unwrap();
        }
        library
    }

    #[tokio::test]
    async fn interrupted_swap_restores_previous_runtime_before_offline_lookup() {
        let root = tempfile::tempdir().unwrap();
        installed_fixture(&root.path().join(format!(".previous-{TAG}")));
        let expected = root.path().join(TAG).join("libhorizon_runtime.so");
        let result = installed_runtime_path(root.path(), TAG).await.unwrap();
        assert_eq!(result, Some(expected));
    }

    #[test]
    fn failed_marker_publication_preserves_installed_pair() {
        let root = tempfile::tempdir().unwrap();
        let library = installed_fixture(&root.path().join(TAG));
        let stage = tempfile::tempdir_in(root.path()).unwrap();
        fs::write(stage.path().join(LIBRARY), b"new runtime").unwrap();
        fs::create_dir(stage.path().join("libhorizon_runtime.so.sha256")).unwrap();
        let result = install::publish(root.path(), TAG, stage, "invalid");
        assert!(result.is_err());
        assert_eq!(fs::read(&library).unwrap(), b"abc");
        assert!(installed_runtime_matches_marker(&library).unwrap());
    }

    #[tokio::test]
    async fn replacement_is_available_through_legacy_mapping() {
        let root = tempfile::tempdir().unwrap();
        let library = installed_fixture(&root.path().join(TAG));
        cache_legacy_runtime_tag(root.path(), TAG).await.unwrap();
        let install::Preparation::Staged { stage, output } =
            install::prepare(root.path(), TAG, 5, HELLO_DIGEST).unwrap()
        else {
            panic!("a different digest should require a download");
        };
        download_fixture(output).await.unwrap();
        install::publish(root.path(), TAG, stage, HELLO_DIGEST).unwrap();
        let legacy = super::super::manifest::ANDROID_EMBEDDED_HORIZON_TAG;
        assert_eq!(
            installed_runtime_path(root.path(), legacy).await.unwrap(),
            Some(library.clone())
        );
        assert_eq!(fs::read(library).unwrap(), b"hello");
        assert!(!root.path().join(format!(".previous-{TAG}")).exists());
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn refuses_linked_installation_and_alias_directories() {
        let root = tempfile::tempdir().unwrap();
        let outside = tempfile::tempdir().unwrap();
        let target = outside.path().join("runtime");
        installed_fixture(&target);
        let legacy = super::super::manifest::ANDROID_EMBEDDED_HORIZON_TAG;
        for tag in [TAG, legacy] {
            std::os::unix::fs::symlink(&target, root.path().join(tag)).unwrap();
            assert!(installed_runtime_path(root.path(), tag).await.is_err());
        }
    }

    #[test]
    fn published_tags_cannot_escape_the_runtime_directory_or_shadow_the_dev_release() {
        for tag in [
            ".",
            "..",
            "android-",
            "android-../other",
            DEV_RUNTIME_TAG,
            super::super::manifest::ANDROID_EMBEDDED_HORIZON_TAG,
        ] {
            assert!(!valid_published_tag(tag), "accepted {tag}");
        }
        assert!(valid_published_tag("android-cb2cd02e374f-0123456789ab"));
    }

    fn runtime_release_fixture(
        tag: &str,
        published_at: Option<&str>,
        channel: HorizonChannel,
    ) -> AndroidRuntimeRelease {
        AndroidRuntimeRelease {
            release: HorizonRelease {
                tag: tag.to_owned(),
                name: format!("Horizon Android {GAME_VERSION} ({tag})"),
                published_at: published_at.map(str::to_owned),
                channel,
                target_game_version: GAME_VERSION.to_owned(),
                asset_url: Some(format!(
                    "https://github.com/0deans/ingot/releases/download/{tag}/{RUNTIME_ASSET}"
                )),
                asset_name: Some(RUNTIME_ASSET.to_owned()),
                asset_size: Some(1234),
            },
            sha256: HELLO_DIGEST.to_owned(),
        }
    }

    #[test]
    fn available_releases_sort_newest_first_and_deduplicate_integration_patches() {
        let releases = vec![
            runtime_release_fixture(
                "android-cb2cd02e374f-cbff76922762",
                Some("2026-12-17T19:33:41Z"),
                HorizonChannel::Stable,
            ),
            runtime_release_fixture(
                "android-cb2cd02e374f-8a8fea7596cf",
                Some("2026-12-17T20:36:04Z"),
                HorizonChannel::Stable,
            ),
            runtime_release_fixture(
                "android-cb2cd02e374f-0fe613a9a64d",
                Some("2026-12-13T20:44:21Z"),
                HorizonChannel::Stable,
            ),
            runtime_release_fixture(
                "android-cb2cd02e374f-nightly12345",
                Some("2026-12-17T21:00:00Z"),
                HorizonChannel::Nightly,
            ),
        ];

        let deduplicated = deduplicate_available_releases(releases);
        let tags = deduplicated
            .iter()
            .map(|release| release.tag.as_str())
            .collect::<Vec<_>>();
        assert_eq!(
            tags,
            vec![
                "android-cb2cd02e374f-nightly12345",
                "android-cb2cd02e374f-8a8fea7596cf",
            ]
        );
    }
}
