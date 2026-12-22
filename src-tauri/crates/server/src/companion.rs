//! Ingot's companion: feeds the live map from server memory so it never has to save the
//! world. Built and released separately at `0deans/ingot-companion`; downloaded on demand,
//! verified via SHA-256 and archive metadata, cached under `<app_data_dir>/cache/companion`,
//! and installed as a removable system entry.

use std::io::Read;
use std::path::{Path, PathBuf};
use std::time::Duration;

use ingot_artifacts::models::sha256_hex;
use serde::{Deserialize, Serialize};
use tempfile::NamedTempFile;

use super::config::ServerCoreType;
use super::plugins;

/// Base URL for published companion releases (overridable in tests).
pub const RELEASE_BASE_URL: &str = "https://github.com/0deans/ingot-companion/releases";
/// Target companion release compatible with this build's live chunk format.
pub const BUNDLED_VERSION: &str = "1.2.0";
/// `name` in plugin.yml / fabric.mod.json; identifies it however the jar is named.
pub const PLUGIN_NAME: &str = "Ingot";

const FILE_NAME: &str = "ingot-companion.jar";
const PAPER_ASSET: &str = "ingot-companion-paper.jar";
const FABRIC_ASSET: &str = "ingot-companion-fabric.jar";
const CHECKSUMS_ASSET: &str = "SHA256SUMS.txt";
const REQUEST_TIMEOUT: Duration = Duration::from_secs(20);
const MAX_CHECKSUMS_BYTES: usize = 64 * 1024;
const MAX_JAR_BYTES: usize = 16 * 1024 * 1024;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum CompanionArtifact {
    Paper,
    Fabric,
}

impl CompanionArtifact {
    fn asset_name(self) -> &'static str {
        match self {
            Self::Paper => PAPER_ASSET,
            Self::Fabric => FABRIC_ASSET,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct CompanionStatus {
    /// Paper, Purpur or Folia 1.20.1+, or Fabric or Quilt on Minecraft 26.1+
    pub supported: bool,
    /// Jar file name when installed (may be disabled)
    pub file_name: Option<String>,
    pub enabled: bool,
    pub installed_version: Option<String>,
    /// Target companion release version installed by this app build.
    pub bundled_version: String,
}

/// (major, minor, patch) of versions like "1.21.4" or "26.1"
fn version_parts(game_version: &str) -> (u32, u32, u32) {
    let parts: Vec<u32> = game_version
        .split('.')
        .map(|p| p.parse().unwrap_or(0))
        .collect();
    let part = |i: usize| parts.get(i).copied().unwrap_or(0);
    (part(0), part(1), part(2))
}

/// The companion artifact for this server, if it can run one:
/// - Paper family from 1.20.1 (needs the region schedulers Folia introduced)
/// - Fabric (and Quilt, which runs Fabric mods) from Minecraft 26.1, the first version without
///   obfuscation, which the mod relies on to use Mojang's names without remapping
fn artifact_for(core: &ServerCoreType, game_version: &str) -> Option<CompanionArtifact> {
    let v = version_parts(game_version);
    match core {
        // Year-based versions (26.1+) come after 1.x
        ServerCoreType::Paper | ServerCoreType::Purpur | ServerCoreType::Folia => (v.0 > 1
            || (v.0 == 1 && (v.1 > 20 || (v.1 == 20 && v.2 >= 1))))
            .then_some(CompanionArtifact::Paper),
        // Quilt runs Fabric mods
        ServerCoreType::Fabric | ServerCoreType::Quilt => {
            (v.0 > 26 || (v.0 == 26 && v.1 >= 1)).then_some(CompanionArtifact::Fabric)
        }
        ServerCoreType::Vanilla
        | ServerCoreType::Pumpkin
        | ServerCoreType::NeoForge
        | ServerCoreType::Forge
        | ServerCoreType::Bedrock => None,
    }
}

pub fn supported(core: &ServerCoreType, game_version: &str) -> bool {
    artifact_for(core, game_version).is_some()
}

pub fn status(server_dir: &Path, core: &ServerCoreType, game_version: &str) -> CompanionStatus {
    let installed = plugins::list_installed(server_dir, core)
        .unwrap_or_default()
        .into_iter()
        .find(|p| p.system);
    CompanionStatus {
        supported: supported(core, game_version),
        file_name: installed.as_ref().map(|p| p.file_name.clone()),
        enabled: installed.as_ref().is_some_and(|p| p.enabled),
        installed_version: installed.and_then(|p| p.version),
        bundled_version: BUNDLED_VERSION.to_string(),
    }
}

#[derive(Debug, thiserror::Error)]
pub enum CompanionError {
    #[error(
        "Ingot's live map needs Paper, Purpur or Folia 1.20.1+, or Fabric or Quilt on Minecraft 26.1+"
    )]
    UnsupportedPlatform,

    #[error("Failed to download companion asset: {0}")]
    Http(#[from] reqwest::Error),

    #[error("Companion download for {asset} failed with HTTP {status}")]
    HttpStatus { asset: &'static str, status: u16 },

    #[error("Companion asset {asset} exceeded the allowed download size")]
    ResponseTooLarge { asset: &'static str },

    #[error("Companion checksums file is invalid UTF-8")]
    InvalidChecksums,

    #[error("Missing SHA-256 checksum for {asset}")]
    MissingChecksum { asset: &'static str },

    #[error("SHA-256 verification failed for {asset}")]
    ChecksumMismatch { asset: &'static str },

    #[error("Invalid companion archive {asset}: {detail}")]
    InvalidArchive { asset: &'static str, detail: String },

    #[error("Companion installation task failed: {0}")]
    TaskJoin(String),

    #[error("Plugin error during companion installation: {0}")]
    Plugin(#[from] crate::plugins::PluginError),

    #[error("I/O error during companion installation: {0}")]
    Io(#[from] std::io::Error),
}

fn cache_path(cache_root: &Path, version: &str, asset_name: &str) -> PathBuf {
    cache_root
        .join("companion")
        .join(format!("v{version}"))
        .join(asset_name)
}

fn parse_sha256_entry(text: &str, asset_name: &str) -> Option<String> {
    for line in text.lines() {
        let trimmed = line.trim();
        if trimmed.is_empty() || trimmed.starts_with('#') {
            continue;
        }
        let mut parts = trimmed.split_whitespace();
        let Some(digest) = parts.next() else {
            continue;
        };
        let Some(raw_name) = parts.next() else {
            continue;
        };
        if parts.next().is_some() {
            continue;
        }
        let file_name = raw_name.strip_prefix('*').unwrap_or(raw_name);
        if file_name != asset_name {
            continue;
        }
        if digest.len() == 64 && digest.bytes().all(|b| b.is_ascii_hexdigit()) {
            return Some(digest.to_ascii_lowercase());
        }
    }
    None
}

fn read_zip_entry(jar: &[u8], name: &str, asset: &'static str) -> Result<String, CompanionError> {
    let mut zip = zip::ZipArchive::new(std::io::Cursor::new(jar)).map_err(|e| {
        CompanionError::InvalidArchive {
            asset,
            detail: e.to_string(),
        }
    })?;
    let mut entry = zip
        .by_name(name)
        .map_err(|e| CompanionError::InvalidArchive {
            asset,
            detail: format!("missing {name}: {e}"),
        })?;
    let mut text = String::new();
    entry
        .read_to_string(&mut text)
        .map_err(|e| CompanionError::InvalidArchive {
            asset,
            detail: format!("unreadable {name}: {e}"),
        })?;
    Ok(text)
}

fn validate_jar_bytes(
    jar: &[u8],
    artifact: CompanionArtifact,
    expected_version: &str,
) -> Result<(), CompanionError> {
    let asset = artifact.asset_name();
    match artifact {
        CompanionArtifact::Paper => {
            let yml = read_zip_entry(jar, "plugin.yml", asset)?;
            if !yml
                .lines()
                .any(|line| line.trim() == format!("name: {PLUGIN_NAME}"))
            {
                return Err(CompanionError::InvalidArchive {
                    asset,
                    detail: "plugin.yml name does not match Ingot".to_string(),
                });
            }
            let expected_quoted = format!("version: \"{expected_version}\"");
            let expected_unquoted = format!("version: {expected_version}");
            if !yml.lines().any(
                |line| matches!(line.trim(), v if v == expected_quoted || v == expected_unquoted),
            ) {
                return Err(CompanionError::InvalidArchive {
                    asset,
                    detail: format!("plugin.yml version does not match {expected_version}"),
                });
            }
        }
        CompanionArtifact::Fabric => {
            let raw = read_zip_entry(jar, "fabric.mod.json", asset)?;
            let json: serde_json::Value =
                serde_json::from_str(&raw).map_err(|e| CompanionError::InvalidArchive {
                    asset,
                    detail: format!("invalid fabric.mod.json: {e}"),
                })?;
            if json["name"] != PLUGIN_NAME {
                return Err(CompanionError::InvalidArchive {
                    asset,
                    detail: "fabric.mod.json name does not match Ingot".to_string(),
                });
            }
            if json["version"] != expected_version {
                return Err(CompanionError::InvalidArchive {
                    asset,
                    detail: format!("fabric.mod.json version does not match {expected_version}"),
                });
            }
            if json["environment"] != "server" {
                return Err(CompanionError::InvalidArchive {
                    asset,
                    detail: "fabric.mod.json environment must be server".to_string(),
                });
            }
            let mixins = read_zip_entry(jar, "ingot.mixins.json", asset)?;
            if !mixins.contains("LevelChunkMixin") {
                return Err(CompanionError::InvalidArchive {
                    asset,
                    detail: "ingot.mixins.json is missing LevelChunkMixin".to_string(),
                });
            }
        }
    }
    Ok(())
}

fn write_file_atomic(dest: &Path, bytes: &[u8]) -> Result<(), std::io::Error> {
    let parent = dest.parent().ok_or_else(|| {
        std::io::Error::new(
            std::io::ErrorKind::InvalidInput,
            "destination has no parent",
        )
    })?;
    std::fs::create_dir_all(parent)?;
    let mut temp = NamedTempFile::new_in(parent)?;
    std::io::Write::write_all(&mut temp, bytes)?;
    temp.as_file().sync_all()?;
    temp.persist(dest).map_err(|e| e.error)?;
    Ok(())
}

fn read_valid_cached_jar(
    path: &Path,
    artifact: CompanionArtifact,
    expected_version: &str,
) -> Result<Option<Vec<u8>>, CompanionError> {
    let bytes = match std::fs::read(path) {
        Ok(bytes) => bytes,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(None),
        Err(error) => return Err(CompanionError::Io(error)),
    };
    if validate_jar_bytes(&bytes, artifact, expected_version).is_err() {
        return Ok(None);
    }
    Ok(Some(bytes))
}

fn install_verified_bytes(
    server_dir: &Path,
    core: &ServerCoreType,
    jar: &[u8],
) -> Result<(), CompanionError> {
    let Some(platform) = plugins::platform(core) else {
        return Err(CompanionError::UnsupportedPlatform);
    };
    let dir = server_dir.join(platform.folder);
    std::fs::create_dir_all(&dir)?;
    for existing in plugins::list_installed(server_dir, core)?
        .into_iter()
        .filter(|p| p.system)
    {
        let _ = std::fs::remove_file(dir.join(&existing.file_name));
    }
    write_file_atomic(&dir.join(FILE_NAME), jar)?;
    Ok(())
}

async fn fetch_bytes(
    client: &reqwest::Client,
    url: &str,
    asset: &'static str,
    max_bytes: usize,
) -> Result<Vec<u8>, CompanionError> {
    let mut response = client
        .get(url)
        .header("User-Agent", ingot_core::USER_AGENT)
        .timeout(REQUEST_TIMEOUT)
        .send()
        .await?;
    if !response.status().is_success() {
        return Err(CompanionError::HttpStatus {
            asset,
            status: response.status().as_u16(),
        });
    }
    if let Some(len) = response.content_length() {
        if len > max_bytes as u64 {
            return Err(CompanionError::ResponseTooLarge { asset });
        }
    }
    let mut buf = Vec::new();
    while let Some(chunk) = response.chunk().await? {
        if buf.len().saturating_add(chunk.len()) > max_bytes {
            return Err(CompanionError::ResponseTooLarge { asset });
        }
        buf.extend_from_slice(&chunk);
    }
    Ok(buf)
}

/// Downloads (or loads from local cache), verifies SHA-256 + JAR metadata, caches, and
/// installs the companion JAR for `core` / `game_version`.
pub async fn install_from_base_url(
    client: &reqwest::Client,
    cache_root: &Path,
    server_dir: &Path,
    core: &ServerCoreType,
    game_version: &str,
    release_base_url: &str,
    version: &str,
) -> Result<(), CompanionError> {
    let Some(artifact) = artifact_for(core, game_version) else {
        return Err(CompanionError::UnsupportedPlatform);
    };
    let asset = artifact.asset_name();
    let cached_file = cache_path(cache_root, version, asset);

    let cached_lookup = {
        let path = cached_file.clone();
        let expected_version = version.to_string();
        tokio::task::spawn_blocking(move || {
            read_valid_cached_jar(&path, artifact, &expected_version)
        })
        .await
        .map_err(|e| CompanionError::TaskJoin(e.to_string()))??
    };

    let jar_bytes = if let Some(bytes) = cached_lookup {
        bytes
    } else {
        let base = release_base_url.trim_end_matches('/');
        let checksums_url = format!("{base}/download/v{version}/{CHECKSUMS_ASSET}");
        let jar_url = format!("{base}/download/v{version}/{asset}");

        let checksums_bytes =
            fetch_bytes(client, &checksums_url, CHECKSUMS_ASSET, MAX_CHECKSUMS_BYTES).await?;
        let checksums_text =
            String::from_utf8(checksums_bytes).map_err(|_| CompanionError::InvalidChecksums)?;
        let expected_sha256 = parse_sha256_entry(&checksums_text, asset)
            .ok_or(CompanionError::MissingChecksum { asset })?;

        let downloaded = fetch_bytes(client, &jar_url, asset, MAX_JAR_BYTES).await?;
        let expected_version = version.to_string();
        let verified_path = cached_file.clone();

        tokio::task::spawn_blocking(move || -> Result<Vec<u8>, CompanionError> {
            let actual_sha256 = sha256_hex(&downloaded);
            if actual_sha256 != expected_sha256 {
                return Err(CompanionError::ChecksumMismatch { asset });
            }
            validate_jar_bytes(&downloaded, artifact, &expected_version)?;
            write_file_atomic(&verified_path, &downloaded)?;
            Ok(downloaded)
        })
        .await
        .map_err(|e| CompanionError::TaskJoin(e.to_string()))??
    };

    let target_dir = server_dir.to_path_buf();
    let target_core = core.clone();
    tokio::task::spawn_blocking(move || {
        install_verified_bytes(&target_dir, &target_core, &jar_bytes)
    })
    .await
    .map_err(|e| CompanionError::TaskJoin(e.to_string()))??;
    Ok(())
}

/// Installs or updates the companion from the official `0deans/ingot-companion` release.
/// Replaces an existing copy (enabled or not) so there's only ever one.
pub async fn install(
    client: &reqwest::Client,
    cache_root: &Path,
    server_dir: &Path,
    core: &ServerCoreType,
    game_version: &str,
) -> Result<(), CompanionError> {
    install_from_base_url(
        client,
        cache_root,
        server_dir,
        core,
        game_version,
        RELEASE_BASE_URL,
        BUNDLED_VERSION,
    )
    .await
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::collections::HashMap;
    use std::io::Write;
    use std::sync::Arc;
    use tokio::io::{AsyncReadExt, AsyncWriteExt};
    use tokio::net::TcpListener;

    fn make_zip(entries: &[(&str, &str)]) -> Vec<u8> {
        let mut cursor = std::io::Cursor::new(Vec::new());
        {
            let mut zip = zip::ZipWriter::new(&mut cursor);
            let options = zip::write::SimpleFileOptions::default();
            for (name, content) in entries {
                zip.start_file(*name, options).unwrap();
                zip.write_all(content.as_bytes()).unwrap();
            }
            zip.finish().unwrap();
        }
        cursor.into_inner()
    }

    fn paper_jar(version: &str) -> Vec<u8> {
        let yml = format!(
            "name: {PLUGIN_NAME}\nversion: \"{version}\"\nmain: org.ingot.companion.IngotCompanion\n"
        );
        make_zip(&[("plugin.yml", &yml)])
    }

    fn fabric_jar(version: &str) -> Vec<u8> {
        let mod_json = format!(
            r#"{{"schemaVersion":1,"id":"ingot","version":"{version}","name":"{PLUGIN_NAME}","environment":"server"}}"#
        );
        let mixins = r#"{"server":["LevelChunkMixin","ServerLevelMixin"]}"#;
        make_zip(&[
            ("fabric.mod.json", &mod_json),
            ("ingot.mixins.json", mixins),
        ])
    }

    async fn spawn_release_server(
        routes: HashMap<String, Vec<u8>>,
    ) -> (String, tokio::task::JoinHandle<()>) {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        let routes = Arc::new(routes);
        let handle = tokio::spawn(async move {
            loop {
                let Ok((mut socket, _)) = listener.accept().await else {
                    break;
                };
                let routes = Arc::clone(&routes);
                tokio::spawn(async move {
                    let mut buf = [0u8; 4096];
                    let Ok(n) = socket.read(&mut buf).await else {
                        return;
                    };
                    let req = String::from_utf8_lossy(&buf[..n]);
                    let path = req
                        .lines()
                        .next()
                        .and_then(|line| line.split_whitespace().nth(1))
                        .unwrap_or("/");
                    if let Some(body) = routes.get(path) {
                        let header = format!(
                            "HTTP/1.1 200 OK\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
                            body.len()
                        );
                        let _ = socket.write_all(header.as_bytes()).await;
                        let _ = socket.write_all(body).await;
                    } else {
                        let _ = socket
                            .write_all(
                                b"HTTP/1.1 404 Not Found\r\nContent-Length: 0\r\nConnection: close\r\n\r\n",
                            )
                            .await;
                    }
                });
            }
        });
        (format!("http://{addr}"), handle)
    }

    #[test]
    fn supported_versions() {
        assert!(supported(&ServerCoreType::Paper, "26.2"));
        assert!(supported(&ServerCoreType::Folia, "1.21.4"));
        assert!(supported(&ServerCoreType::Purpur, "1.20.1"));
        assert!(!supported(&ServerCoreType::Paper, "1.20"));
        assert!(!supported(&ServerCoreType::Paper, "1.19.4"));
        assert!(supported(&ServerCoreType::Fabric, "26.1"));
        assert!(supported(&ServerCoreType::Fabric, "26.3"));
        assert!(supported(&ServerCoreType::Quilt, "26.1.2"));
        assert!(!supported(&ServerCoreType::NeoForge, "26.2"));
        assert!(
            !supported(&ServerCoreType::Fabric, "1.21.11"),
            "obfuscated versions need remapping"
        );
        assert!(!supported(&ServerCoreType::Vanilla, "26.2"));
        assert!(!supported(&ServerCoreType::Pumpkin, "26.2"));
    }

    #[test]
    fn parses_strict_sha256sums() {
        let valid = "a".repeat(64);
        let text = format!("# comment\n{valid}  ingot-companion-paper.jar\n");
        assert_eq!(parse_sha256_entry(&text, PAPER_ASSET), Some(valid.clone()));
        assert_eq!(parse_sha256_entry(&text, FABRIC_ASSET), None);
        assert_eq!(
            parse_sha256_entry(
                &format!("{} *{PAPER_ASSET}\n", valid.to_uppercase()),
                PAPER_ASSET
            ),
            Some(valid)
        );
        assert_eq!(
            parse_sha256_entry(&format!("tooshort  {PAPER_ASSET}\n"), PAPER_ASSET),
            None
        );
    }

    #[tokio::test]
    async fn downloads_verifies_caches_and_installs_for_both_platforms() {
        let paper = paper_jar(BUNDLED_VERSION);
        let fabric = fabric_jar(BUNDLED_VERSION);
        let checksums = format!(
            "{}  {PAPER_ASSET}\n{}  {FABRIC_ASSET}\n",
            sha256_hex(&paper),
            sha256_hex(&fabric)
        );
        let mut routes = HashMap::new();
        routes.insert(
            format!("/download/v{BUNDLED_VERSION}/{CHECKSUMS_ASSET}"),
            checksums.into_bytes(),
        );
        routes.insert(format!("/download/v{BUNDLED_VERSION}/{PAPER_ASSET}"), paper);
        routes.insert(
            format!("/download/v{BUNDLED_VERSION}/{FABRIC_ASSET}"),
            fabric,
        );
        let (base_url, server_task) = spawn_release_server(routes).await;

        let temp = tempfile::tempdir().unwrap();
        let cache = temp.path().join("cache");
        let server_dir = temp.path().join("server");
        let client = reqwest::Client::new();

        install_from_base_url(
            &client,
            &cache,
            &server_dir,
            &ServerCoreType::Fabric,
            "26.2",
            &base_url,
            BUNDLED_VERSION,
        )
        .await
        .unwrap();
        assert!(server_dir.join("mods").join(FILE_NAME).is_file());
        assert_eq!(
            status(&server_dir, &ServerCoreType::Fabric, "26.2")
                .installed_version
                .as_deref(),
            Some(BUNDLED_VERSION)
        );

        install_from_base_url(
            &client,
            &cache,
            &server_dir,
            &ServerCoreType::Paper,
            "26.2",
            &base_url,
            BUNDLED_VERSION,
        )
        .await
        .unwrap();
        assert!(server_dir.join("plugins").join(FILE_NAME).is_file());

        // Stop the loopback server and confirm cached installs work offline.
        server_task.abort();
        let offline_server_dir = temp.path().join("offline-server");
        install_from_base_url(
            &client,
            &cache,
            &offline_server_dir,
            &ServerCoreType::Paper,
            "26.2",
            &base_url,
            BUNDLED_VERSION,
        )
        .await
        .unwrap();
        assert!(offline_server_dir.join("plugins").join(FILE_NAME).is_file());
    }

    #[tokio::test]
    async fn rejects_checksum_mismatch_and_preserves_existing_install() {
        let bad_jar = paper_jar(BUNDLED_VERSION);
        let wrong_hash = "0".repeat(64);
        let mut routes = HashMap::new();
        routes.insert(
            format!("/download/v{BUNDLED_VERSION}/{CHECKSUMS_ASSET}"),
            format!("{wrong_hash}  {PAPER_ASSET}\n").into_bytes(),
        );
        routes.insert(
            format!("/download/v{BUNDLED_VERSION}/{PAPER_ASSET}"),
            bad_jar,
        );
        let (base_url, server_task) = spawn_release_server(routes).await;

        let temp = tempfile::tempdir().unwrap();
        let cache = temp.path().join("cache");
        let server_dir = temp.path().join("server");
        let plugins_dir = server_dir.join("plugins");
        std::fs::create_dir_all(&plugins_dir).unwrap();
        let sentinel = b"existing-working-jar";
        std::fs::write(plugins_dir.join(FILE_NAME), sentinel).unwrap();

        let err = install_from_base_url(
            &reqwest::Client::new(),
            &cache,
            &server_dir,
            &ServerCoreType::Paper,
            "26.2",
            &base_url,
            BUNDLED_VERSION,
        )
        .await
        .unwrap_err();
        server_task.abort();

        assert!(matches!(err, CompanionError::ChecksumMismatch { .. }));
        assert_eq!(
            std::fs::read(plugins_dir.join(FILE_NAME)).unwrap(),
            sentinel
        );
        assert!(!cache_path(&cache, BUNDLED_VERSION, PAPER_ASSET).exists());
    }

    #[tokio::test]
    async fn rejects_missing_checksum_and_version_mismatch() {
        let wrong_version_jar = paper_jar("9.9.9");
        let mut routes = HashMap::new();
        routes.insert(
            format!("/download/v{BUNDLED_VERSION}/{CHECKSUMS_ASSET}"),
            format!("{}  {PAPER_ASSET}\n", sha256_hex(&wrong_version_jar)).into_bytes(),
        );
        routes.insert(
            format!("/download/v{BUNDLED_VERSION}/{PAPER_ASSET}"),
            wrong_version_jar,
        );
        let (base_url, server_task) = spawn_release_server(routes).await;

        let temp = tempfile::tempdir().unwrap();
        let err = install_from_base_url(
            &reqwest::Client::new(),
            &temp.path().join("cache"),
            &temp.path().join("server"),
            &ServerCoreType::Paper,
            "26.2",
            &base_url,
            BUNDLED_VERSION,
        )
        .await
        .unwrap_err();
        server_task.abort();
        assert!(matches!(err, CompanionError::InvalidArchive { .. }));

        let mut missing_routes = HashMap::new();
        missing_routes.insert(
            format!("/download/v{BUNDLED_VERSION}/{CHECKSUMS_ASSET}"),
            format!("{}  other.jar\n", "a".repeat(64)).into_bytes(),
        );
        let (missing_url, missing_task) = spawn_release_server(missing_routes).await;
        let err = install_from_base_url(
            &reqwest::Client::new(),
            &temp.path().join("cache-missing"),
            &temp.path().join("server-missing"),
            &ServerCoreType::Paper,
            "26.2",
            &missing_url,
            BUNDLED_VERSION,
        )
        .await
        .unwrap_err();
        missing_task.abort();
        assert!(matches!(err, CompanionError::MissingChecksum { .. }));
    }
}
