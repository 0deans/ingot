use std::fmt;
use std::net::{Ipv4Addr, Ipv6Addr};
use std::str::FromStr;
use std::time::Duration;

use iroh::{RelayMap, RelayUrl};
use serde::{Deserialize, Deserializer, Serialize, Serializer};
use thiserror::Error;

/// Maximum accepted byte length for a custom HTTPS relay URL.
pub const MAX_CUSTOM_RELAY_URL_LEN: usize = 512;

/// Default HTTPS relay server used in Internet mode when no custom relay override is configured.
pub const DEFAULT_RELAY_URL: &str = "https://relay.0dean.me/";

/// Default maximum bounded connection attempts before giving up.
pub const DEFAULT_MAX_RECONNECT_ATTEMPTS: u32 = 5;

/// Default initial backoff delay before retrying a failed relay or peer connection.
pub const DEFAULT_RECONNECT_INITIAL_DELAY: Duration = Duration::from_millis(250);

/// Default upper cap for exponential reconnect backoff.
pub const DEFAULT_RECONNECT_MAX_DELAY: Duration = Duration::from_secs(30);

/// Default symmetric jitter ratio in basis points (2000 bps = +/-20%).
pub const DEFAULT_RECONNECT_JITTER_BPS: u16 = 2_000;

/// Errors returned when validating a custom relay URL.
///
/// Variants intentionally never store or echo the rejected input URL, hostname, or
/// userinfo so embedded credentials can never leak into logs, `Display`, `Debug`, or IPC.
#[derive(Debug, Clone, PartialEq, Eq, Error)]
pub enum CustomRelayError {
    #[error("custom relay URL is empty")]
    Empty,
    #[error("custom relay URL exceeds maximum length of {max} bytes")]
    TooLong { max: usize },
    #[error("custom relay URL contains whitespace or control characters")]
    DisallowedCharacters,
    #[error("custom relay URL must use the https:// scheme")]
    InvalidScheme,
    #[error("custom relay URL must not contain embedded credentials")]
    EmbeddedCredentialsNotAllowed,
    #[error("custom relay URL must not contain a query string")]
    QueryNotAllowed,
    #[error("custom relay URL must not contain a fragment")]
    FragmentNotAllowed,
    #[error(
        "custom relay URL must contain a valid hostname, IPv4 address, or bracketed IPv6 address"
    )]
    InvalidHost,
    #[error("custom relay URL contains an invalid port (expected 1..=65535)")]
    InvalidPort,
    #[error("custom relay URL is malformed")]
    Malformed,
}

/// Validated custom HTTPS relay URL owned by the local user.
///
/// Guarantees:
/// - Strictly `https://` scheme
/// - Non-empty validated hostname, IPv4 address, or bracketed IPv6 address
/// - Optional port in `1..=65535`
/// - No embedded userinfo/credentials, query strings, fragments, whitespace, or control chars
/// - Bounded to [`MAX_CUSTOM_RELAY_URL_LEN`] bytes
#[derive(Clone, PartialEq, Eq, PartialOrd, Ord, Hash)]
pub struct CustomRelayUrl {
    canonical: String,
    iroh_url: RelayUrl,
}

impl CustomRelayUrl {
    /// Parses and strictly validates an untrusted custom relay URL string.
    pub fn parse(raw: &str) -> Result<Self, CustomRelayError> {
        if raw.is_empty() {
            return Err(CustomRelayError::Empty);
        }
        if raw.len() > MAX_CUSTOM_RELAY_URL_LEN {
            return Err(CustomRelayError::TooLong {
                max: MAX_CUSTOM_RELAY_URL_LEN,
            });
        }
        if raw.chars().any(|ch| ch.is_control() || ch.is_whitespace()) {
            return Err(CustomRelayError::DisallowedCharacters);
        }
        if raw.contains('\\') {
            return Err(CustomRelayError::Malformed);
        }

        let (scheme, rest) = raw
            .split_once("://")
            .ok_or(CustomRelayError::InvalidScheme)?;
        if !scheme.eq_ignore_ascii_case("https") {
            return Err(CustomRelayError::InvalidScheme);
        }

        let authority_end = rest.find(['/', '?', '#']).unwrap_or(rest.len());
        let authority = &rest[..authority_end];
        let tail = &rest[authority_end..];

        if authority.contains('@') {
            return Err(CustomRelayError::EmbeddedCredentialsNotAllowed);
        }
        if tail.contains('?') {
            return Err(CustomRelayError::QueryNotAllowed);
        }
        if tail.contains('#') {
            return Err(CustomRelayError::FragmentNotAllowed);
        }

        validate_authority(authority)?;

        let normalized = format!("https://{authority}{tail}");
        let iroh_url = RelayUrl::from_str(&normalized).map_err(|_| CustomRelayError::Malformed)?;

        if iroh_url.scheme() != "https" {
            return Err(CustomRelayError::InvalidScheme);
        }
        if !iroh_url.username().is_empty() || iroh_url.password().is_some() {
            return Err(CustomRelayError::EmbeddedCredentialsNotAllowed);
        }
        if iroh_url.query().is_some() {
            return Err(CustomRelayError::QueryNotAllowed);
        }
        if iroh_url.fragment().is_some() {
            return Err(CustomRelayError::FragmentNotAllowed);
        }
        if iroh_url.host().is_none() {
            return Err(CustomRelayError::InvalidHost);
        }

        let canonical = iroh_url.as_str().to_owned();
        if canonical.len() > MAX_CUSTOM_RELAY_URL_LEN {
            return Err(CustomRelayError::TooLong {
                max: MAX_CUSTOM_RELAY_URL_LEN,
            });
        }

        Ok(Self {
            canonical,
            iroh_url,
        })
    }

    pub fn as_str(&self) -> &str {
        &self.canonical
    }

    pub fn to_iroh_relay_url(&self) -> RelayUrl {
        self.iroh_url.clone()
    }

    pub fn to_iroh_relay_map(&self) -> RelayMap {
        RelayMap::from(self.iroh_url.clone())
    }
}

impl FromStr for CustomRelayUrl {
    type Err = CustomRelayError;

    fn from_str(value: &str) -> Result<Self, Self::Err> {
        Self::parse(value)
    }
}

impl fmt::Display for CustomRelayUrl {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        formatter.write_str(&self.canonical)
    }
}

impl fmt::Debug for CustomRelayUrl {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        formatter
            .debug_tuple("CustomRelayUrl")
            .field(&self.canonical)
            .finish()
    }
}

impl Serialize for CustomRelayUrl {
    fn serialize<S: Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
        serializer.serialize_str(&self.canonical)
    }
}

impl<'de> Deserialize<'de> for CustomRelayUrl {
    fn deserialize<D: Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
        let raw = String::deserialize(deserializer)?;
        Self::parse(&raw).map_err(serde::de::Error::custom)
    }
}

fn validate_authority(authority: &str) -> Result<(), CustomRelayError> {
    if authority.is_empty() {
        return Err(CustomRelayError::InvalidHost);
    }

    if let Some(after_open) = authority.strip_prefix('[') {
        let close_idx = after_open.find(']').ok_or(CustomRelayError::InvalidHost)?;
        let ipv6_str = &after_open[..close_idx];
        if ipv6_str.parse::<Ipv6Addr>().is_err() {
            return Err(CustomRelayError::InvalidHost);
        }
        let remainder = &after_open[close_idx + 1..];
        if remainder.is_empty() {
            return Ok(());
        }
        let port_str = remainder
            .strip_prefix(':')
            .ok_or(CustomRelayError::InvalidHost)?;
        return validate_port(port_str);
    }

    if authority.contains('[') || authority.contains(']') {
        return Err(CustomRelayError::InvalidHost);
    }

    match authority.split_once(':') {
        Some((host, port_str)) => {
            if port_str.contains(':') {
                return Err(CustomRelayError::InvalidHost);
            }
            validate_port(port_str)?;
            validate_host(host)
        }
        None => validate_host(authority),
    }
}

fn validate_port(port_str: &str) -> Result<(), CustomRelayError> {
    if port_str.is_empty() || !port_str.bytes().all(|byte| byte.is_ascii_digit()) {
        return Err(CustomRelayError::InvalidPort);
    }
    let parsed = port_str
        .parse::<u16>()
        .map_err(|_| CustomRelayError::InvalidPort)?;
    if parsed == 0 {
        return Err(CustomRelayError::InvalidPort);
    }
    Ok(())
}

fn validate_host(host: &str) -> Result<(), CustomRelayError> {
    if host.is_empty() {
        return Err(CustomRelayError::InvalidHost);
    }
    if host.parse::<Ipv4Addr>().is_ok() {
        return Ok(());
    }

    let trimmed = host.strip_suffix('.').unwrap_or(host);
    if trimmed.is_empty() || trimmed.len() > 253 {
        return Err(CustomRelayError::InvalidHost);
    }

    let labels: Vec<&str> = trimmed.split('.').collect();
    if labels.is_empty() {
        return Err(CustomRelayError::InvalidHost);
    }
    for label in &labels {
        if label.is_empty() || label.len() > 63 {
            return Err(CustomRelayError::InvalidHost);
        }
        let bytes = label.as_bytes();
        let valid_edges = bytes.first().is_some_and(u8::is_ascii_alphanumeric)
            && bytes.last().is_some_and(u8::is_ascii_alphanumeric);
        if !valid_edges {
            return Err(CustomRelayError::InvalidHost);
        }
        if !bytes
            .iter()
            .all(|byte| byte.is_ascii_alphanumeric() || *byte == b'-')
        {
            return Err(CustomRelayError::InvalidHost);
        }
    }

    // Reject malformed dotted-quad strings such as `999.999.999.999` or `1.2.3.4.5`
    // that did not parse as `Ipv4Addr` yet end with an all-numeric label.
    if labels
        .last()
        .is_some_and(|last| last.bytes().all(|byte| byte.is_ascii_digit()))
    {
        return Err(CustomRelayError::InvalidHost);
    }

    Ok(())
}

/// Effective relay policy derived from [`super::ConnectivityMode`], [`super::ConnectivityPolicy`],
/// and any locally configured [`CustomRelayUrl`].
#[derive(Debug, Clone, PartialEq, Eq, Default)]
pub enum RelayPolicy {
    /// Strict offline isolation: relays, public discovery, and portmapper disabled.
    #[default]
    Disabled,
    /// Uses only the user-provided HTTPS relay URL; never falls back to the default relay
    /// or public address lookup.
    CustomOnly(CustomRelayUrl),
    /// Default Internet relay (`DEFAULT_RELAY_URL`), used when no custom URL is configured.
    PublicInternet,
}

impl RelayPolicy {
    pub fn custom_relay_url(&self) -> Option<&CustomRelayUrl> {
        match self {
            Self::CustomOnly(url) => Some(url),
            Self::Disabled | Self::PublicInternet => None,
        }
    }
}

/// Configuration for bounded exponential reconnect backoff with capped symmetric jitter.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ReconnectBackoffConfig {
    pub initial_delay: Duration,
    pub max_delay: Duration,
    pub max_attempts: u32,
    pub jitter_ratio_bps: u16,
}

impl Default for ReconnectBackoffConfig {
    fn default() -> Self {
        Self {
            initial_delay: DEFAULT_RECONNECT_INITIAL_DELAY,
            max_delay: DEFAULT_RECONNECT_MAX_DELAY,
            max_attempts: DEFAULT_MAX_RECONNECT_ATTEMPTS,
            jitter_ratio_bps: DEFAULT_RECONNECT_JITTER_BPS,
        }
    }
}

impl ReconnectBackoffConfig {
    /// Computes the delay before retry `attempt_index` (`0`-based), or `None` once
    /// `attempt_index >= max_attempts`.
    pub fn delay_for_attempt(&self, attempt_index: u32, jitter_sample: u16) -> Option<Duration> {
        if self.max_attempts == 0 || attempt_index >= self.max_attempts {
            return None;
        }
        let shift = attempt_index.min(30);
        let factor = 1u32.checked_shl(shift).unwrap_or(u32::MAX);
        let base_ms = self
            .initial_delay
            .as_millis()
            .saturating_mul(u128::from(factor));
        let cap_ms = self.max_delay.as_millis();
        let capped_ms = base_ms.min(cap_ms);

        let bps = u128::from(self.jitter_ratio_bps.min(5_000));
        let max_delta = capped_ms.saturating_mul(bps) / 10_000;
        let span = max_delta.saturating_mul(2);
        let offset_from_min = if span == 0 {
            0
        } else {
            (u128::from(jitter_sample).saturating_mul(span)) / u128::from(u16::MAX)
        };
        let min_ms = capped_ms.saturating_sub(max_delta);
        let jittered_ms = min_ms.saturating_add(offset_from_min).min(cap_ms);
        Some(Duration::from_millis(
            u64::try_from(jittered_ms).unwrap_or(u64::MAX),
        ))
    }
}

/// Stateful tracker for bounded connection retry scheduling.
#[derive(Debug, Clone)]
pub struct ReconnectBackoff {
    config: ReconnectBackoffConfig,
    attempts_made: u32,
}

impl ReconnectBackoff {
    pub fn new(config: ReconnectBackoffConfig) -> Self {
        Self {
            config,
            attempts_made: 0,
        }
    }

    pub fn attempts_made(&self) -> u32 {
        self.attempts_made
    }

    pub fn max_attempts(&self) -> u32 {
        self.config.max_attempts
    }

    pub fn next_delay(&mut self, jitter_sample: u16) -> Option<Duration> {
        let delay = self
            .config
            .delay_for_attempt(self.attempts_made, jitter_sample)?;
        self.attempts_made = self.attempts_made.saturating_add(1);
        Some(delay)
    }

    pub fn reset(&mut self) {
        self.attempts_made = 0;
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn custom_relay_url_accepts_valid_https_hosts_ipv4_ipv6_and_ports() {
        let domain = CustomRelayUrl::parse("https://relay.example.com").expect("valid domain");
        assert_eq!(domain.as_str(), "https://relay.example.com/");

        let fqdn = CustomRelayUrl::parse("https://relay.example.com.:8443/relay")
            .expect("valid fqdn with port and path");
        assert_eq!(fqdn.as_str(), "https://relay.example.com.:8443/relay/");

        let ipv4 = CustomRelayUrl::parse("https://192.0.2.10:3340").expect("valid ipv4");
        assert_eq!(ipv4.as_str(), "https://192.0.2.10:3340/");

        let ipv6 = CustomRelayUrl::parse("https://[2001:db8::1]:8443").expect("valid ipv6");
        assert_eq!(ipv6.as_str(), "https://[2001:db8::1]:8443/");

        let loopback_v6 = CustomRelayUrl::parse("https://[::1]").expect("valid loopback v6");
        assert_eq!(loopback_v6.as_str(), "https://[::1]/");
    }

    #[test]
    fn custom_relay_url_rejects_invalid_schemes_queries_fragments_whitespace_and_oversized() {
        assert_eq!(CustomRelayUrl::parse(""), Err(CustomRelayError::Empty));
        assert_eq!(
            CustomRelayUrl::parse("   "),
            Err(CustomRelayError::DisallowedCharacters)
        );
        assert_eq!(
            CustomRelayUrl::parse("https://relay.example.com\n"),
            Err(CustomRelayError::DisallowedCharacters)
        );
        assert_eq!(
            CustomRelayUrl::parse("https://relay.example.com\0"),
            Err(CustomRelayError::DisallowedCharacters)
        );
        assert_eq!(
            CustomRelayUrl::parse("http://relay.example.com"),
            Err(CustomRelayError::InvalidScheme)
        );
        assert_eq!(
            CustomRelayUrl::parse("ws://relay.example.com"),
            Err(CustomRelayError::InvalidScheme)
        );
        assert_eq!(
            CustomRelayUrl::parse("wss://relay.example.com"),
            Err(CustomRelayError::InvalidScheme)
        );
        assert_eq!(
            CustomRelayUrl::parse("relay.example.com"),
            Err(CustomRelayError::InvalidScheme)
        );
        assert_eq!(
            CustomRelayUrl::parse("https://"),
            Err(CustomRelayError::InvalidHost)
        );
        assert_eq!(
            CustomRelayUrl::parse("https:///path"),
            Err(CustomRelayError::InvalidHost)
        );
        assert_eq!(
            CustomRelayUrl::parse("https://999.999.999.999"),
            Err(CustomRelayError::InvalidHost)
        );
        assert_eq!(
            CustomRelayUrl::parse("https://::1"),
            Err(CustomRelayError::InvalidHost)
        );
        assert_eq!(
            CustomRelayUrl::parse("https://relay.example.com:0"),
            Err(CustomRelayError::InvalidPort)
        );
        assert_eq!(
            CustomRelayUrl::parse("https://relay.example.com:65536"),
            Err(CustomRelayError::InvalidPort)
        );
        assert_eq!(
            CustomRelayUrl::parse("https://relay.example.com:abc"),
            Err(CustomRelayError::InvalidPort)
        );
        assert_eq!(
            CustomRelayUrl::parse("https://relay.example.com/?token=abc"),
            Err(CustomRelayError::QueryNotAllowed)
        );
        assert_eq!(
            CustomRelayUrl::parse("https://relay.example.com/#frag"),
            Err(CustomRelayError::FragmentNotAllowed)
        );

        let oversized = format!(
            "https://relay.example.com/{}",
            "a".repeat(MAX_CUSTOM_RELAY_URL_LEN)
        );
        assert_eq!(
            CustomRelayUrl::parse(&oversized),
            Err(CustomRelayError::TooLong {
                max: MAX_CUSTOM_RELAY_URL_LEN
            })
        );
    }

    #[test]
    fn custom_relay_url_rejects_embedded_credentials_without_leaking_them() {
        for bad in [
            "https://user:secret@relay.example.com",
            "https://secret@relay.example.com:8443/path",
            "https://user:secret@relay.example.com?q=1#f",
        ] {
            let err = CustomRelayUrl::parse(bad).expect_err("credentials must be rejected");
            assert_eq!(err, CustomRelayError::EmbeddedCredentialsNotAllowed);
            let display = err.to_string();
            let debug = format!("{err:?}");
            assert!(!display.contains("user"), "Display leaked user: {display}");
            assert!(
                !display.contains("secret"),
                "Display leaked secret: {display}"
            );
            assert!(!debug.contains("user"), "Debug leaked user: {debug}");
            assert!(!debug.contains("secret"), "Debug leaked secret: {debug}");
        }
    }

    #[test]
    fn default_relay_url_is_valid_custom_relay_url() {
        let parsed = CustomRelayUrl::parse(DEFAULT_RELAY_URL).expect("valid default relay URL");
        assert_eq!(parsed.as_str(), DEFAULT_RELAY_URL);
    }

    #[test]
    fn reconnect_backoff_is_bounded_capped_and_jittered() {
        let cfg = ReconnectBackoffConfig {
            initial_delay: Duration::from_millis(100),
            max_delay: Duration::from_millis(500),
            max_attempts: 4,
            jitter_ratio_bps: 2_000,
        };
        let mut backoff = ReconnectBackoff::new(cfg.clone());

        let d0_min = backoff.next_delay(0).expect("attempt 0");
        assert_eq!(d0_min, Duration::from_millis(80));
        let d1_mid = backoff.next_delay(u16::MAX / 2).expect("attempt 1");
        assert!(d1_mid >= Duration::from_millis(160) && d1_mid <= Duration::from_millis(240));
        let d2_max = backoff.next_delay(u16::MAX).expect("attempt 2");
        assert_eq!(d2_max, Duration::from_millis(480));
        let d3_capped = backoff.next_delay(u16::MAX).expect("attempt 3");
        assert_eq!(d3_capped, Duration::from_millis(500));

        // Exhausted after max_attempts (4).
        assert_eq!(backoff.next_delay(0), None);
        assert_eq!(backoff.attempts_made(), 4);

        backoff.reset();
        assert_eq!(backoff.attempts_made(), 0);
        assert!(backoff.next_delay(0).is_some());
    }
}
