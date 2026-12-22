use std::fmt;
use std::time::Duration;

use thiserror::Error;
use tokio::io::{AsyncRead, AsyncReadExt, AsyncWrite, AsyncWriteExt};

/// ALPN identifier for interactive device pairing (`ingot/pair/1`).
pub const PAIRING_ALPN: &[u8] = b"ingot/pair/1";

/// ALPN identifier for authenticated paired remote server control (`ingot/remote/1`).
pub const CONTROL_ALPN: &[u8] = b"ingot/remote/1";

/// Maximum encoded frame payload size on remote streams (64 KiB).
pub const MAX_FRAME_BYTES: usize = 64 * 1024;

/// Maximum encoded command payload size (4 KiB).
pub const MAX_COMMAND_BYTES: usize = 4 * 1024;

/// Maximum single log line length in bytes (8 KiB).
pub const MAX_LOG_LINE_BYTES: usize = 8 * 1024;

/// Maximum queued log lines per live stream subscription.
pub const MAX_LOG_QUEUE_LINES: usize = 128;

/// Maximum concurrent live subscriptions per connected peer.
pub const MAX_SUBSCRIPTIONS_PER_PEER: usize = 8;

/// Maximum concurrent connected control peers per host.
pub const MAX_CONNECTED_PEERS: usize = 4;

/// Maximum concurrent incoming handshakes accepted simultaneously.
pub const MAX_PENDING_HANDSHAKES: usize = 16;

/// Default timeout for completing an incoming TLS/QUIC handshake.
pub const DEFAULT_HANDSHAKE_TIMEOUT: Duration = Duration::from_secs(10);

/// Default timeout for establishing an outbound peer connection.
pub const DEFAULT_CONNECT_TIMEOUT: Duration = Duration::from_secs(15);

/// Default bounded timeout for closing endpoints and retiring active sessions.
pub const DEFAULT_SHUTDOWN_TIMEOUT: Duration = Duration::from_secs(5);

/// Supported ALPN application protocols routed by the remote endpoint owner.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum RemoteProtocol {
    Pairing,
    Control,
}

impl RemoteProtocol {
    pub const fn alpn(self) -> &'static [u8] {
        match self {
            Self::Pairing => PAIRING_ALPN,
            Self::Control => CONTROL_ALPN,
        }
    }

    pub fn from_alpn(alpn: &[u8]) -> Result<Self, UnsupportedAlpnError> {
        if alpn == PAIRING_ALPN {
            return Ok(Self::Pairing);
        }
        if alpn == CONTROL_ALPN {
            return Ok(Self::Control);
        }
        Err(UnsupportedAlpnError)
    }
}

impl fmt::Display for RemoteProtocol {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        let label = match self {
            Self::Pairing => "ingot/pair/1",
            Self::Control => "ingot/remote/1",
        };
        formatter.write_str(label)
    }
}

/// Error returned when an incoming connection negotiates an unrecognized ALPN.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Error)]
#[error("unsupported remote ALPN protocol")]
pub struct UnsupportedAlpnError;

/// Errors returned when reading or writing length-prefixed bounded frames.
#[derive(Debug, Error)]
pub enum FrameError {
    #[error("unexpected end of stream while reading frame")]
    UnexpectedEof,
    #[error("stream closed with partial frame length header ({bytes_read} of 4 bytes)")]
    TruncatedHeader { bytes_read: usize },
    #[error("empty remote frame (length 0) is invalid")]
    EmptyFrame,
    #[error("remote frame length {len} bytes exceeds limit of {max} bytes")]
    FrameTooLarge { len: usize, max: usize },
    #[error("stream closed before full frame payload arrived")]
    TruncatedPayload,
    #[error("remote stream I/O failed: {0}")]
    Io(#[from] std::io::Error),
}

/// Reads one length-prefixed frame (`u32` big-endian length + payload), rejecting
/// empty or oversized frames before allocating the payload buffer.
///
/// Returns `Ok(None)` only on a clean EOF before any header byte is read.
pub async fn read_bounded_frame_opt<R: AsyncRead + Unpin>(
    reader: &mut R,
    max_bytes: usize,
) -> Result<Option<Vec<u8>>, FrameError> {
    let mut header = [0u8; 4];
    let mut read = 0usize;
    while read < header.len() {
        let count = reader.read(&mut header[read..]).await?;
        if count == 0 {
            if read == 0 {
                return Ok(None);
            }
            return Err(FrameError::TruncatedHeader { bytes_read: read });
        }
        read += count;
    }

    let declared_len = u32::from_be_bytes(header) as usize;
    if declared_len == 0 {
        return Err(FrameError::EmptyFrame);
    }
    if declared_len > max_bytes {
        return Err(FrameError::FrameTooLarge {
            len: declared_len,
            max: max_bytes,
        });
    }

    let mut payload = vec![0u8; declared_len];
    match reader.read_exact(&mut payload).await {
        Ok(_) => Ok(Some(payload)),
        Err(err) if err.kind() == std::io::ErrorKind::UnexpectedEof => {
            Err(FrameError::TruncatedPayload)
        }
        Err(err) => Err(FrameError::Io(err)),
    }
}

/// Reads one required length-prefixed frame, treating clean EOF as [`FrameError::UnexpectedEof`].
pub async fn read_bounded_frame<R: AsyncRead + Unpin>(
    reader: &mut R,
    max_bytes: usize,
) -> Result<Vec<u8>, FrameError> {
    read_bounded_frame_opt(reader, max_bytes)
        .await?
        .ok_or(FrameError::UnexpectedEof)
}

/// Writes one length-prefixed frame (`u32` big-endian length + payload) after
/// validating `0 < payload.len() <= max_bytes`.
pub async fn write_bounded_frame<W: AsyncWrite + Unpin>(
    writer: &mut W,
    payload: &[u8],
    max_bytes: usize,
) -> Result<(), FrameError> {
    if payload.is_empty() {
        return Err(FrameError::EmptyFrame);
    }
    if payload.len() > max_bytes {
        return Err(FrameError::FrameTooLarge {
            len: payload.len(),
            max: max_bytes,
        });
    }
    let len_u32 = u32::try_from(payload.len()).map_err(|_| FrameError::FrameTooLarge {
        len: payload.len(),
        max: max_bytes,
    })?;
    writer.write_all(&len_u32.to_be_bytes()).await?;
    writer.write_all(payload).await?;
    writer.flush().await?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use tokio::io::AsyncWriteExt;

    #[test]
    fn parses_supported_alpns_and_rejects_unknown_ones() {
        assert_eq!(
            RemoteProtocol::from_alpn(PAIRING_ALPN),
            Ok(RemoteProtocol::Pairing)
        );
        assert_eq!(
            RemoteProtocol::from_alpn(CONTROL_ALPN),
            Ok(RemoteProtocol::Control)
        );
        assert_eq!(
            RemoteProtocol::from_alpn(b"ingot/remote-spike/1"),
            Err(UnsupportedAlpnError)
        );
        assert_eq!(RemoteProtocol::from_alpn(b""), Err(UnsupportedAlpnError));
    }

    #[tokio::test]
    async fn bounded_frame_roundtrip_and_eof_cases() {
        let (mut writer, mut reader) = tokio::io::duplex(256);
        write_bounded_frame(&mut writer, b"hello", MAX_FRAME_BYTES)
            .await
            .expect("write frame");
        drop(writer);

        let first = read_bounded_frame(&mut reader, MAX_FRAME_BYTES)
            .await
            .expect("read frame");
        assert_eq!(first, b"hello");

        let eof = read_bounded_frame_opt(&mut reader, MAX_FRAME_BYTES)
            .await
            .expect("clean eof");
        assert_eq!(eof, None);
    }

    #[tokio::test]
    async fn oversized_frame_prefix_is_rejected_without_allocation() {
        let (mut writer, mut reader) = tokio::io::duplex(64);
        let huge_len = u32::MAX;
        writer
            .write_all(&huge_len.to_be_bytes())
            .await
            .expect("write huge length prefix");
        drop(writer);

        let err = read_bounded_frame(&mut reader, MAX_FRAME_BYTES)
            .await
            .expect_err("oversized prefix must fail before allocating");
        assert!(matches!(
            err,
            FrameError::FrameTooLarge {
                len,
                max: MAX_FRAME_BYTES
            } if len == huge_len as usize
        ));
    }

    #[tokio::test]
    async fn rejects_zero_length_truncated_header_and_truncated_payload() {
        let (mut writer, mut reader) = tokio::io::duplex(64);
        writer.write_all(&0u32.to_be_bytes()).await.unwrap();
        drop(writer);
        assert!(matches!(
            read_bounded_frame(&mut reader, MAX_FRAME_BYTES).await,
            Err(FrameError::EmptyFrame)
        ));

        let (mut writer, mut reader) = tokio::io::duplex(64);
        writer.write_all(&[0u8, 1u8]).await.unwrap();
        drop(writer);
        assert!(matches!(
            read_bounded_frame(&mut reader, MAX_FRAME_BYTES).await,
            Err(FrameError::TruncatedHeader { bytes_read: 2 })
        ));

        let (mut writer, mut reader) = tokio::io::duplex(64);
        writer.write_all(&10u32.to_be_bytes()).await.unwrap();
        writer.write_all(b"abc").await.unwrap();
        drop(writer);
        assert!(matches!(
            read_bounded_frame(&mut reader, MAX_FRAME_BYTES).await,
            Err(FrameError::TruncatedPayload)
        ));
    }
}
