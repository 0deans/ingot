//! Android Bionic OpenJDK runtime catalog, download verification, and storage helpers.
//!
//! MojoLauncher distributes each Android JRE as a `.zip` containing `universal.tar.xz`
//! and `bin-<arch>.tar.xz`. Rust downloads and verifies the archive into app-private
//! staging so we do not add an XZ decoder crate to the workspace; the `:java` Android
//! process performs one-time binpack extraction before invoking `JavaRunner.startJvm`.

use ring::digest::{Context as Sha256Context, SHA256};
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;
use std::fs;
use std::io;
use std::path::{Path, PathBuf};
use tokio::io::AsyncWriteExt;

const JAVA_ANDROID_MANIFEST_BYTES: &[u8] = include_bytes!("../../../android/java-android.json");

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct JavaAndroidManifest {
    pub abi: String,
    pub target: String,
    pub min_api: u32,
    pub page_size: u64,
    pub runtimes: BTreeMap<String, JavaRuntimeAsset>,
}

#[derive(Debug, Clone, Deserialize)]
pub struct JavaRuntimeAsset {
    pub url: String,
    #[serde(default)]
    pub size: Option<u64>,
    #[serde(default)]
    pub sha256: Option<String>,
    pub archive: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct InstalledJavaRuntime {
    pub major_version: u32,
    pub archive_path: PathBuf,
    pub extracted_dir: Option<PathBuf>,
}

#[derive(Debug, thiserror::Error)]
pub enum JavaAndroidRuntimeError {
    #[error("Invalid Android Java manifest: {0}")]
    Manifest(#[source] serde_json::Error),

    #[error("No Android Java runtime is configured for major version {0}")]
    UnsupportedMajorVersion(u32),

    #[error("Network error downloading Android Java runtime: {0}")]
    Network(#[from] reqwest::Error),

    #[error("Android Java runtime download failed with HTTP {status}")]
    HttpStatus { status: reqwest::StatusCode },

    #[error("Android Java runtime size mismatch: expected {expected} bytes, got {actual} bytes")]
    SizeMismatch { expected: u64, actual: u64 },

    #[error("Android Java runtime checksum mismatch")]
    ChecksumMismatch,

    #[error("Invalid runtime path component")]
    InvalidPath,

    #[error("I/O error managing Android Java runtime: {0}")]
    Io(#[from] io::Error),
}

pub fn load_manifest() -> Result<JavaAndroidManifest, JavaAndroidRuntimeError> {
    serde_json::from_slice(JAVA_ANDROID_MANIFEST_BYTES).map_err(JavaAndroidRuntimeError::Manifest)
}

/// Maps any Minecraft-requested Java major version to the nearest configured Bionic JRE.
pub fn normalize_runtime_major(requested: u32) -> u32 {
    match requested {
        0..=8 => 8,
        9..=17 => 17,
        18..=21 => 21,
        _ => 25,
    }
}

pub fn runtime_root_dir(data_dir: &Path) -> PathBuf {
    data_dir.join("engines").join("java-android")
}

pub fn runtime_archive_path(runtime_root: &Path, major: u32) -> PathBuf {
    runtime_root
        .join("archives")
        .join(format!("jre{major}-pojav.zip"))
}

pub fn runtime_extracted_dir(runtime_root: &Path, major: u32) -> PathBuf {
    runtime_root.join(format!("jre{major}"))
}

/// Returns the staged archive path if a verified runtime zip or extracted JRE is already present.
pub fn installed_runtime_archive(runtime_root: &Path, requested_major: u32) -> Option<PathBuf> {
    let major = normalize_runtime_major(requested_major);
    let archive = runtime_archive_path(runtime_root, major);
    if archive.is_file() {
        return Some(archive);
    }
    let extracted = runtime_extracted_dir(runtime_root, major);
    if find_libjvm_path(&extracted, Some("aarch64")).is_some() {
        return Some(extracted);
    }
    None
}

pub fn find_libjvm_path(runtime_dir: &Path, arch: Option<&str>) -> Option<PathBuf> {
    let candidates = match arch {
        Some(arch) => vec![
            runtime_dir.join("lib/server/libjvm.so"),
            runtime_dir.join("lib/client/libjvm.so"),
            runtime_dir.join(format!("lib/{arch}/server/libjvm.so")),
            runtime_dir.join(format!("lib/{arch}/client/libjvm.so")),
        ],
        None => vec![
            runtime_dir.join("lib/server/libjvm.so"),
            runtime_dir.join("lib/client/libjvm.so"),
        ],
    };
    candidates.into_iter().find(|path| path.is_file())
}

pub fn parse_release_file(content: &str) -> Option<(u32, String)> {
    let java_version = extract_quoted_field(content, "JAVA_VERSION=\"")?;
    let os_arch = extract_quoted_field(content, "OS_ARCH=\"")?;
    let trimmed = java_version.strip_prefix("1.").unwrap_or(java_version);
    let major = trimmed.split(['.', '-', '_']).next()?.parse::<u32>().ok()?;
    if major == 0 {
        return None;
    }
    Some((major, os_arch.to_string()))
}

fn extract_quoted_field<'a>(content: &'a str, key: &str) -> Option<&'a str> {
    let (_, rest) = content.split_once(key)?;
    let (value, _) = rest.split_once('"')?;
    Some(value)
}

pub fn list_installed_runtimes(
    runtime_root: &Path,
) -> Result<Vec<InstalledJavaRuntime>, JavaAndroidRuntimeError> {
    let manifest = load_manifest()?;
    let mut installed = Vec::new();
    for key in manifest.runtimes.keys() {
        let Ok(major) = key.parse::<u32>() else {
            continue;
        };
        let archive_path = runtime_archive_path(runtime_root, major);
        let extracted = runtime_extracted_dir(runtime_root, major);
        let extracted_dir = find_libjvm_path(&extracted, Some("aarch64")).map(|_| extracted);
        if archive_path.is_file() || extracted_dir.is_some() {
            installed.push(InstalledJavaRuntime {
                major_version: major,
                archive_path,
                extracted_dir,
            });
        }
    }
    Ok(installed)
}

pub fn remove_runtime(
    runtime_root: &Path,
    requested_major: u32,
) -> Result<bool, JavaAndroidRuntimeError> {
    let major = normalize_runtime_major(requested_major);
    let mut removed = false;
    let archive = runtime_archive_path(runtime_root, major);
    if archive.exists() {
        fs::remove_file(&archive)?;
        removed = true;
    }
    let extracted = runtime_extracted_dir(runtime_root, major);
    if extracted.exists() {
        let safe = ingot_core::safe_enclosed_filename(runtime_root, &format!("jre{major}"))
            .ok_or(JavaAndroidRuntimeError::InvalidPath)?;
        fs::remove_dir_all(safe)?;
        removed = true;
    }
    Ok(removed)
}

pub async fn ensure_runtime_archive<F>(
    client: &reqwest::Client,
    runtime_root: &Path,
    requested_major: u32,
    progress: F,
) -> Result<PathBuf, JavaAndroidRuntimeError>
where
    F: Fn(&str, u64, u64, &str) + Send + Sync + 'static,
{
    let major = normalize_runtime_major(requested_major);
    let manifest = load_manifest()?;
    let asset = manifest
        .runtimes
        .get(&major.to_string())
        .ok_or(JavaAndroidRuntimeError::UnsupportedMajorVersion(major))?;
    ensure_runtime_archive_from_asset(client, runtime_root, major, asset, progress).await
}

pub async fn ensure_runtime_archive_from_asset<F>(
    client: &reqwest::Client,
    runtime_root: &Path,
    major: u32,
    asset: &JavaRuntimeAsset,
    progress: F,
) -> Result<PathBuf, JavaAndroidRuntimeError>
where
    F: Fn(&str, u64, u64, &str) + Send + Sync + 'static,
{
    if let Some(existing) = installed_runtime_archive(runtime_root, major) {
        progress(
            "Java Ready",
            1,
            1,
            &format!("Using installed Android Java {major} runtime."),
        );
        return Ok(existing);
    }

    let archive_dest = runtime_archive_path(runtime_root, major);
    let archives_dir = archive_dest
        .parent()
        .ok_or(JavaAndroidRuntimeError::InvalidPath)?;
    fs::create_dir_all(archives_dir)?;

    let partial_path = archives_dir.join(format!("jre{major}-pojav.zip.partial"));
    let can_retry = {
        let lower = asset.url.to_ascii_lowercase();
        let is_http = lower.starts_with("http://") || lower.starts_with("https://");
        let is_loopback = lower.starts_with("http://127.0.0.1")
            || lower.starts_with("http://localhost")
            || lower.starts_with("http://[::1]");
        is_http && !is_loopback
    };
    const MAX_ATTEMPTS: usize = 3;
    let mut last_error: Option<JavaAndroidRuntimeError> = None;

    for attempt in 0..MAX_ATTEMPTS {
        let attempt_result = download_runtime_attempt(
            client,
            major,
            asset,
            &partial_path,
            &archive_dest,
            &progress,
        )
        .await;
        match attempt_result {
            Ok(()) => return Ok(archive_dest),
            Err(err) => {
                let _ = fs::remove_file(&partial_path);
                let retryable = match &err {
                    JavaAndroidRuntimeError::Network(_) => true,
                    JavaAndroidRuntimeError::HttpStatus { status } => {
                        status.is_server_error()
                            || *status == reqwest::StatusCode::TOO_MANY_REQUESTS
                            || *status == reqwest::StatusCode::REQUEST_TIMEOUT
                    }
                    JavaAndroidRuntimeError::SizeMismatch { .. }
                    | JavaAndroidRuntimeError::ChecksumMismatch => true,
                    _ => false,
                };
                if retryable && can_retry && attempt + 1 < MAX_ATTEMPTS {
                    let delay_ms = if attempt == 0 { 500 } else { 1500 };
                    tokio::time::sleep(std::time::Duration::from_millis(delay_ms)).await;
                    last_error = Some(err);
                    continue;
                }
                return Err(err);
            }
        }
    }

    Err(last_error.unwrap_or(JavaAndroidRuntimeError::ChecksumMismatch))
}

async fn download_runtime_attempt<F>(
    client: &reqwest::Client,
    major: u32,
    asset: &JavaRuntimeAsset,
    partial_path: &Path,
    archive_dest: &Path,
    progress: &F,
) -> Result<(), JavaAndroidRuntimeError>
where
    F: Fn(&str, u64, u64, &str) + Send + Sync + 'static,
{
    let response = client.get(&asset.url).send().await?;
    let status = response.status();
    if !status.is_success() {
        return Err(JavaAndroidRuntimeError::HttpStatus { status });
    }

    let total = response.content_length().or(asset.size).unwrap_or(0);
    let mut file = tokio::fs::File::create(partial_path).await?;
    let mut hasher = Sha256Context::new(&SHA256);
    let mut downloaded: u64 = 0;

    let mut response = response;
    while let Some(chunk) = response.chunk().await? {
        file.write_all(&chunk).await?;
        hasher.update(&chunk);
        downloaded = downloaded.saturating_add(chunk.len() as u64);
        let detail = if total > 0 {
            format!(
                "Android Java {major} ({:.1}MB / {:.1}MB)",
                downloaded as f64 / 1_048_576.0,
                total as f64 / 1_048_576.0
            )
        } else {
            format!(
                "Android Java {major} ({:.1}MB)",
                downloaded as f64 / 1_048_576.0
            )
        };
        progress(
            "Downloading Java",
            downloaded,
            total.max(downloaded),
            &detail,
        );
    }
    file.sync_all().await?;
    drop(file);

    if let Some(expected_size) = asset.size {
        if downloaded != expected_size {
            return Err(JavaAndroidRuntimeError::SizeMismatch {
                expected: expected_size,
                actual: downloaded,
            });
        }
    }

    if let Some(expected_sha256) = asset.sha256.as_deref() {
        let actual_hex = encode_hex(hasher.finish().as_ref());
        if !actual_hex.eq_ignore_ascii_case(expected_sha256.trim()) {
            return Err(JavaAndroidRuntimeError::ChecksumMismatch);
        }
    }

    fs::rename(partial_path, archive_dest)?;
    progress(
        "Java Ready",
        1,
        1,
        &format!("Android Java {major} runtime downloaded."),
    );
    Ok(())
}

fn encode_hex(bytes: &[u8]) -> String {
    let mut output = String::with_capacity(bytes.len() * 2);
    for byte in bytes {
        use std::fmt::Write;
        let _ = write!(output, "{byte:02x}");
    }
    output
}

#[cfg(test)]
mod tests {
    use super::*;
    use tokio::io::{AsyncReadExt, AsyncWriteExt};

    #[test]
    fn embedded_manifest_parses_and_maps_major_versions() {
        let manifest = load_manifest().unwrap();
        assert_eq!(manifest.abi, "arm64-v8a");
        assert_eq!(manifest.page_size, 16384);
        assert!(manifest.runtimes.contains_key("8"));
        assert!(manifest.runtimes.contains_key("17"));
        assert!(manifest.runtimes.contains_key("21"));
        assert!(manifest.runtimes.contains_key("25"));

        assert_eq!(normalize_runtime_major(8), 8);
        assert_eq!(normalize_runtime_major(16), 17);
        assert_eq!(normalize_runtime_major(17), 17);
        assert_eq!(normalize_runtime_major(20), 21);
        assert_eq!(normalize_runtime_major(21), 21);
        assert_eq!(normalize_runtime_major(25), 25);
        assert_eq!(normalize_runtime_major(26), 25);
    }

    #[test]
    fn parses_java_release_file_formats() {
        let java8 = "JAVA_VERSION=\"1.8.0_432\"\nOS_ARCH=\"aarch64\"\n";
        assert_eq!(parse_release_file(java8), Some((8, "aarch64".to_string())));

        let java21 = "JAVA_VERSION=\"21.0.5\"\nOS_ARCH=\"aarch64\"\n";
        assert_eq!(
            parse_release_file(java21),
            Some((21, "aarch64".to_string()))
        );

        assert_eq!(parse_release_file("INVALID=1"), None);
    }

    #[tokio::test]
    async fn downloads_verifies_sha256_lists_and_removes_runtime_archive() {
        let payload = b"fixture-jre-zip-bytes".to_vec();
        let expected_sha = encode_hex(ring::digest::digest(&SHA256, &payload).as_ref());

        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        let body = payload.clone();
        let server = tokio::spawn(async move {
            let (mut socket, _) = listener.accept().await.unwrap();
            let mut req_buf = [0u8; 512];
            let _ = socket.read(&mut req_buf).await.unwrap();
            let header = format!(
                "HTTP/1.1 200 OK\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
                body.len()
            );
            socket.write_all(header.as_bytes()).await.unwrap();
            socket.write_all(&body).await.unwrap();
        });

        let temp = tempfile::tempdir().unwrap();
        let root = temp.path().join("engines/java-android");
        let asset = JavaRuntimeAsset {
            url: format!("http://{addr}/jre21-pojav.zip"),
            size: Some(payload.len() as u64),
            sha256: Some(expected_sha),
            archive: "zip".to_string(),
        };

        let path = ensure_runtime_archive_from_asset(
            &reqwest::Client::new(),
            &root,
            21,
            &asset,
            |_, _, _, _| {},
        )
        .await
        .unwrap();
        server.await.unwrap();

        assert_eq!(fs::read(&path).unwrap(), payload);
        let listed = list_installed_runtimes(&root).unwrap();
        assert_eq!(listed.len(), 1);
        assert_eq!(listed[0].major_version, 21);

        assert!(remove_runtime(&root, 21).unwrap());
        assert!(list_installed_runtimes(&root).unwrap().is_empty());
    }

    #[tokio::test]
    async fn rejects_checksum_mismatch_and_cleans_partial_file() {
        let payload = b"corrupt-bytes".to_vec();
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        let body = payload.clone();
        let server = tokio::spawn(async move {
            let (mut socket, _) = listener.accept().await.unwrap();
            let mut req_buf = [0u8; 512];
            let _ = socket.read(&mut req_buf).await.unwrap();
            let header = format!(
                "HTTP/1.1 200 OK\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
                body.len()
            );
            socket.write_all(header.as_bytes()).await.unwrap();
            socket.write_all(&body).await.unwrap();
        });

        let temp = tempfile::tempdir().unwrap();
        let root = temp.path().join("engines/java-android");
        let asset = JavaRuntimeAsset {
            url: format!("http://{addr}/jre25-pojav.zip"),
            size: Some(payload.len() as u64),
            sha256: Some("0".repeat(64)),
            archive: "zip".to_string(),
        };

        let result = ensure_runtime_archive_from_asset(
            &reqwest::Client::new(),
            &root,
            25,
            &asset,
            |_, _, _, _| {},
        )
        .await;
        server.await.unwrap();

        assert!(matches!(
            result,
            Err(JavaAndroidRuntimeError::ChecksumMismatch)
        ));
        assert!(!runtime_archive_path(&root, 25).exists());
        assert!(!root.join("archives/jre25-pojav.zip.partial").exists());
    }
}
