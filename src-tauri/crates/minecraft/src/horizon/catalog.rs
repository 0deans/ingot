use base64::{Engine, engine::general_purpose::STANDARD};
use serde::Deserialize;
use std::path::Path;

use super::{HorizonError, HorizonRelease};

const RELEASE_CATALOG_URL: &str = "https://dl.playhorizon.dev/dist/releases.json";
const RELEASE_SIGNING_KEY: &str = "m++JJAsVOqwwVfOArWR4yvwctB7mxJbeapvFs2ZcUfw=";

#[derive(Deserialize)]
struct Envelope {
    payload: String,
    signatures: Vec<String>,
}

#[derive(Deserialize)]
struct Catalog {
    format: u32,
    role: String,
    epoch: u64,
    seq: u64,
    tags: Vec<Tag>,
}

#[derive(Deserialize)]
struct Tag {
    tag: String,
    #[cfg(not(target_os = "android"))]
    title: String,
    files: Vec<File>,
}

#[derive(Deserialize)]
struct File {
    name: String,
    sha256: String,
    size: u64,
}

#[cfg(not(target_os = "android"))]
fn release_display_name(tag: &str, title: &str) -> String {
    let Some(nightly) = tag.strip_prefix("nightly-") else {
        return title.to_owned();
    };

    let Some((date, revision)) = nightly.rsplit_once('-') else {
        return title.to_owned();
    };
    let valid_date = date.len() == 10
        && date.bytes().enumerate().all(|(index, byte)| match index {
            4 | 7 => byte == b'-',
            _ => byte.is_ascii_digit(),
        });
    if valid_date && !revision.is_empty() && revision.bytes().all(|byte| byte.is_ascii_hexdigit()) {
        return format!("Nightly {date}");
    }

    title.to_owned()
}

fn catalog_error(message: impl std::fmt::Display) -> HorizonError {
    HorizonError::Preparation(format!("Horizon catalog: {message}"))
}

fn verify_catalog(bytes: &[u8]) -> Result<Catalog, HorizonError> {
    let envelope: Envelope = serde_json::from_slice(bytes).map_err(catalog_error)?;
    let payload = STANDARD.decode(envelope.payload).map_err(catalog_error)?;
    let key = STANDARD
        .decode(RELEASE_SIGNING_KEY)
        .map_err(catalog_error)?;
    let mut message = b"horizon dist v2 releases\n".to_vec();
    message.extend_from_slice(&payload);
    let valid = envelope
        .signatures
        .iter()
        .filter_map(|signature| STANDARD.decode(signature).ok())
        .any(|signature| {
            ring::signature::UnparsedPublicKey::new(&ring::signature::ED25519, &key)
                .verify(&message, &signature)
                .is_ok()
        });
    if !valid {
        return Err(catalog_error("invalid signature"));
    }

    let catalog: Catalog = serde_json::from_slice(&payload).map_err(catalog_error)?;
    if catalog.format != 2
        || catalog.role != "releases"
        || catalog.epoch != 1
        || catalog.seq < 1796601600
    {
        return Err(catalog_error("unsupported catalog or signing epoch"));
    }

    Ok(catalog)
}

async fn fetch_catalog(client: &reqwest::Client) -> Result<Catalog, HorizonError> {
    const MAX_CATALOG_BYTES: usize = 4_000_000;

    let mut response = client
        .get(RELEASE_CATALOG_URL)
        .send()
        .await?
        .error_for_status()?;
    let mut bytes = Vec::new();
    while let Some(chunk) = response.chunk().await? {
        if chunk.len() > MAX_CATALOG_BYTES.saturating_sub(bytes.len()) {
            return Err(catalog_error("catalog exceeds size limit"));
        }
        bytes.extend_from_slice(&chunk);
    }

    verify_catalog(&bytes)
}

#[cfg(target_os = "android")]
pub async fn available_releases(
    _client: &reqwest::Client,
    _data: &Path,
) -> Result<Vec<HorizonRelease>, HorizonError> {
    Ok(vec![HorizonRelease {
        tag: super::manifest::ANDROID_EMBEDDED_HORIZON_TAG.to_owned(),
        name: "Horizon Android (Ingot)".to_owned(),
        published_at: None,
        channel: super::models::HorizonChannel::Stable,
        target_game_version: "26.3".to_owned(),
        asset_url: None,
        asset_name: Some("libhorizon_android.so".to_owned()),
        asset_size: None,
    }])
}

#[cfg(not(target_os = "android"))]
pub async fn available_releases(
    client: &reqwest::Client,
    _data: &Path,
) -> Result<Vec<HorizonRelease>, HorizonError> {
    let Some(expected_asset) = super::manifest::target_platform_asset_name() else {
        return Ok(Vec::new());
    };

    let catalog = fetch_catalog(client).await?;

    Ok(catalog
        .tags
        .into_iter()
        .filter_map(|tag| {
            let channel = super::manifest::parse_horizon_channel(&tag.tag)?;
            if !tag.tag.starts_with("nightly") && !tag.tag.starts_with('v') {
                return None;
            }
            if !tag
                .tag
                .bytes()
                .all(|byte| byte.is_ascii_alphanumeric() || b"-._".contains(&byte))
            {
                return None;
            }
            let file = tag
                .files
                .into_iter()
                .find(|file| file.name == expected_asset)?;
            let url = format!("https://dl.playhorizon.dev/{}/{}", tag.tag, file.name);
            let name = release_display_name(&tag.tag, &tag.title);
            Some(HorizonRelease {
                tag: tag.tag,
                name,
                published_at: None,
                channel,
                target_game_version: "26.3".into(),
                asset_url: Some(url),
                asset_name: Some(file.name),
                asset_size: Some(file.size),
            })
        })
        .collect())
}

pub async fn verify_archive(
    client: &reqwest::Client,
    release: &HorizonRelease,
    bytes: &[u8],
) -> Result<(), HorizonError> {
    let list = fetch_catalog(client).await?;
    let tag = list
        .tags
        .iter()
        .find(|tag| tag.tag == release.tag)
        .ok_or_else(|| catalog_error("build is no longer published"))?;
    let asset = tag
        .files
        .iter()
        .find(|file| Some(file.name.as_str()) == release.asset_name.as_deref())
        .ok_or_else(|| catalog_error("asset is not published"))?;
    let expected = format!("https://dl.playhorizon.dev/{}/{}", tag.tag, asset.name);
    if release.asset_url.as_deref() != Some(expected.as_str()) {
        return Err(catalog_error("unexpected download address"));
    }
    if bytes.len() as u64 != asset.size {
        return Err(catalog_error("download size mismatch"));
    }

    let digest = ring::digest::digest(&ring::digest::SHA256, bytes);
    let actual = digest
        .as_ref()
        .iter()
        .map(|byte| format!("{byte:02x}"))
        .collect::<String>();
    if actual != asset.sha256 {
        return Err(catalog_error("download checksum mismatch"));
    }

    Ok(())
}

#[cfg(test)]
mod catalog_tests {
    use super::*;

    #[test]
    fn nightly_display_names_keep_the_tag_separate() {
        assert_eq!(
            release_display_name("nightly-2026-12-06-11cd443", "Legacy build"),
            "Nightly 2026-12-06"
        );
        assert_eq!(release_display_name("v1.0", "Stable 1.0"), "Stable 1.0");
        assert_eq!(
            release_display_name("nightly-invalid", "Original"),
            "Original"
        );
    }

    #[test]
    fn rejects_unsigned_catalog() {
        let bytes = br#"{"payload":"e30=","signatures":[]}"#;
        assert!(verify_catalog(bytes).is_err());
    }

    #[tokio::test]
    #[ignore]
    async fn live_catalog_contains_downloadable_builds() {
        let releases = available_releases(&reqwest::Client::new(), Path::new("."))
            .await
            .unwrap();
        assert!(!releases.is_empty());
        assert!(releases.iter().all(|release| release.asset_url.is_some()));
    }
}
