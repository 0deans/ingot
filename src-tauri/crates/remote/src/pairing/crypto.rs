use std::fmt;

use ring::{digest, hkdf, hmac};
use thiserror::Error;
use zeroize::{Zeroize, ZeroizeOnDrop, Zeroizing};

use crate::ids::PeerId;

/// Explicit participant role in a pairing session.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum PairingRole {
    Inviter,
    Joiner,
}

/// Cryptographic failures inside the pairing key schedule and MAC checks.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Error)]
pub enum PairingCryptoError {
    #[error("HKDF expand failed due to invalid output length")]
    HkdfExpandFailed,
    #[error("HMAC verification failed")]
    HmacVerifyFailed,
    #[error("peer ID hex decoding failed")]
    InvalidPeerIdHex,
    #[error("CSPRNG failure while generating pairing material")]
    RngFailed,
}

struct HkdfOutputLen(usize);

impl hkdf::KeyType for HkdfOutputLen {
    fn len(&self) -> usize {
        self.0
    }
}

/// Computes SHA-256 over the concatenation of `parts`.
pub fn sha256(parts: &[&[u8]]) -> [u8; 32] {
    let mut ctx = digest::Context::new(&digest::SHA256);
    for part in parts {
        ctx.update(part);
    }
    let digest = ctx.finish();
    let mut out = [0u8; 32];
    out.copy_from_slice(digest.as_ref());
    out
}

/// Computes RFC 2104 HMAC-SHA256 using `ring::hmac::HMAC_SHA256`.
pub fn hmac_sha256(key: &[u8], message: &[u8]) -> [u8; 32] {
    let hmac_key = hmac::Key::new(hmac::HMAC_SHA256, key);
    let tag = hmac::sign(&hmac_key, message);
    let mut out = [0u8; 32];
    out.copy_from_slice(tag.as_ref());
    out
}

/// Verifies an RFC 2104 HMAC-SHA256 tag in constant time via `ring::hmac::verify`.
pub fn hmac_sha256_verify(
    key: &[u8],
    message: &[u8],
    expected_tag: &[u8; 32],
) -> Result<(), PairingCryptoError> {
    let hmac_key = hmac::Key::new(hmac::HMAC_SHA256, key);
    hmac::verify(&hmac_key, message, expected_tag).map_err(|_| PairingCryptoError::HmacVerifyFailed)
}

/// Performs RFC 5869 HKDF-SHA256 Extract.
pub fn hkdf_sha256_extract(salt: &[u8], ikm: &[u8]) -> hkdf::Prk {
    let salt = hkdf::Salt::new(hkdf::HKDF_SHA256, salt);
    salt.extract(ikm)
}

/// Performs RFC 5869 HKDF-SHA256 Expand into `out`.
pub fn hkdf_sha256_expand(
    prk: &hkdf::Prk,
    info: &[&[u8]],
    out: &mut [u8],
) -> Result<(), PairingCryptoError> {
    let okm = prk
        .expand(info, HkdfOutputLen(out.len()))
        .map_err(|_| PairingCryptoError::HkdfExpandFailed)?;
    okm.fill(out)
        .map_err(|_| PairingCryptoError::HkdfExpandFailed)
}

/// Performs full RFC 5869 HKDF-SHA256 Extract-and-Expand into `out`.
pub fn hkdf_sha256(
    salt: &[u8],
    ikm: &[u8],
    info: &[&[u8]],
    out: &mut [u8],
) -> Result<(), PairingCryptoError> {
    let prk = hkdf_sha256_extract(salt, ikm);
    hkdf_sha256_expand(&prk, info, out)
}

/// Decodes a validated 64-char lowercase hex [`PeerId`] into its canonical 32 raw bytes.
pub fn decode_peer_id_bytes(peer_id: &PeerId) -> Result<[u8; 32], PairingCryptoError> {
    let raw = peer_id.as_str().as_bytes();
    if raw.len() != PeerId::HEX_LEN {
        return Err(PairingCryptoError::InvalidPeerIdHex);
    }
    let mut out = [0u8; 32];
    for (idx, slot) in out.iter_mut().enumerate() {
        let high =
            decode_lower_hex_nibble(raw[idx * 2]).ok_or(PairingCryptoError::InvalidPeerIdHex)?;
        let low = decode_lower_hex_nibble(raw[idx * 2 + 1])
            .ok_or(PairingCryptoError::InvalidPeerIdHex)?;
        *slot = (high << 4) | low;
    }
    Ok(out)
}

fn decode_lower_hex_nibble(byte: u8) -> Option<u8> {
    match byte {
        b'0'..=b'9' => Some(byte - b'0'),
        b'a'..=b'f' => Some(byte - b'a' + 10),
        _ => None,
    }
}

/// Canonical inputs bound into the `T_hello` transcript hash.
#[derive(Debug, Clone, Copy)]
pub struct HelloTranscriptInputs<'a> {
    pub version: u8,
    pub invitation_id: &'a [u8; 16],
    pub inviter_peer_id: &'a PeerId,
    pub joiner_peer_id: &'a PeerId,
    pub tls_binding: &'a [u8; 32],
    pub joiner_nonce: &'a [u8; 32],
}

/// Computes `T_hello`, binding domain tag, version, `invitation_id`, both authenticated
/// `PeerId`s (`inviter` then `joiner`), TLS channel binding, and `joiner_nonce`.
pub fn compute_hello_transcript(
    inputs: &HelloTranscriptInputs<'_>,
) -> Result<[u8; 32], PairingCryptoError> {
    let inviter_bytes = decode_peer_id_bytes(inputs.inviter_peer_id)?;
    let joiner_bytes = decode_peer_id_bytes(inputs.joiner_peer_id)?;
    Ok(sha256(&[
        b"ingot/pair/hello/v1",
        &[inputs.version],
        inputs.invitation_id,
        &inviter_bytes,
        &joiner_bytes,
        inputs.tls_binding,
        inputs.joiner_nonce,
    ]))
}

/// Derives `K_joiner_auth` from `invitation_secret`, `tls_binding`, `invitation_id`, and `T_hello`,
/// returning the `PairHello` MAC.
pub fn compute_joiner_hello_mac(
    invitation_secret: &[u8],
    invitation_id: &[u8; 16],
    tls_binding: &[u8; 32],
    hello_transcript: &[u8; 32],
) -> Result<[u8; 32], PairingCryptoError> {
    let k_joiner_auth = derive_joiner_auth_key(
        invitation_secret,
        invitation_id,
        tls_binding,
        hello_transcript,
    )?;
    let msg = role_tagged_transcript(hello_transcript, b"role:joiner-hello");
    Ok(hmac_sha256(k_joiner_auth.as_slice(), &msg))
}

/// Verifies `PairHello` `joiner_mac` in constant time.
pub fn verify_joiner_hello_mac(
    invitation_secret: &[u8],
    invitation_id: &[u8; 16],
    tls_binding: &[u8; 32],
    hello_transcript: &[u8; 32],
    joiner_mac: &[u8; 32],
) -> Result<(), PairingCryptoError> {
    let k_joiner_auth = derive_joiner_auth_key(
        invitation_secret,
        invitation_id,
        tls_binding,
        hello_transcript,
    )?;
    let msg = role_tagged_transcript(hello_transcript, b"role:joiner-hello");
    hmac_sha256_verify(k_joiner_auth.as_slice(), &msg, joiner_mac)
}

fn derive_joiner_auth_key(
    invitation_secret: &[u8],
    invitation_id: &[u8; 16],
    tls_binding: &[u8; 32],
    hello_transcript: &[u8; 32],
) -> Result<Zeroizing<[u8; 32]>, PairingCryptoError> {
    let hello_salt = sha256(&[b"ingot/pair/salt-hello/v1", tls_binding, invitation_id]);
    let mut key = Zeroizing::new([0u8; 32]);
    hkdf_sha256(
        &hello_salt,
        invitation_secret,
        &[b"ingot/pair/key/joiner-auth/v1", hello_transcript],
        &mut *key,
    )?;
    Ok(key)
}

/// Computes `T_session` from `T_hello` and `inviter_nonce`.
pub fn compute_session_transcript(
    hello_transcript: &[u8; 32],
    inviter_nonce: &[u8; 32],
) -> [u8; 32] {
    sha256(&[b"ingot/pair/session/v1", hello_transcript, inviter_nonce])
}

/// Role-separated session MAC keys and 6-digit SAS code derived from `T_session`.
///
/// Key material is redacted from `Debug` and zeroized on drop.
#[derive(Clone, Zeroize, ZeroizeOnDrop)]
pub struct DerivedPairingKeys {
    k_inviter_auth: [u8; 32],
    k_confirm_inviter: [u8; 32],
    k_confirm_joiner: [u8; 32],
    k_ack_inviter: [u8; 32],
    k_ack_joiner: [u8; 32],
    sas_code: String,
}

impl fmt::Debug for DerivedPairingKeys {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        formatter
            .debug_struct("DerivedPairingKeys")
            .field("keys", &"[REDACTED]")
            .field("sas_code", &self.sas_code)
            .finish()
    }
}

impl DerivedPairingKeys {
    pub fn sas_code(&self) -> &str {
        &self.sas_code
    }

    pub fn inviter_challenge_mac(&self, session_transcript: &[u8; 32]) -> [u8; 32] {
        let msg = role_tagged_transcript(session_transcript, b"role:inviter-challenge");
        hmac_sha256(&self.k_inviter_auth, &msg)
    }

    pub fn verify_inviter_challenge_mac(
        &self,
        session_transcript: &[u8; 32],
        tag: &[u8; 32],
    ) -> Result<(), PairingCryptoError> {
        let msg = role_tagged_transcript(session_transcript, b"role:inviter-challenge");
        hmac_sha256_verify(&self.k_inviter_auth, &msg, tag)
    }

    pub fn confirm_mac(&self, role: PairingRole, session_transcript: &[u8; 32]) -> [u8; 32] {
        let (key, label) = match role {
            PairingRole::Inviter => (&self.k_confirm_inviter, b"role:inviter-confirm".as_slice()),
            PairingRole::Joiner => (&self.k_confirm_joiner, b"role:joiner-confirm".as_slice()),
        };
        let msg = role_tagged_transcript(session_transcript, label);
        hmac_sha256(key, &msg)
    }

    pub fn verify_confirm_mac(
        &self,
        sender_role: PairingRole,
        session_transcript: &[u8; 32],
        tag: &[u8; 32],
    ) -> Result<(), PairingCryptoError> {
        let (key, label) = match sender_role {
            PairingRole::Inviter => (&self.k_confirm_inviter, b"role:inviter-confirm".as_slice()),
            PairingRole::Joiner => (&self.k_confirm_joiner, b"role:joiner-confirm".as_slice()),
        };
        let msg = role_tagged_transcript(session_transcript, label);
        hmac_sha256_verify(key, &msg, tag)
    }

    pub fn ack_mac(&self, role: PairingRole, session_transcript: &[u8; 32]) -> [u8; 32] {
        let (key, label) = match role {
            PairingRole::Inviter => (&self.k_ack_inviter, b"role:inviter-ack".as_slice()),
            PairingRole::Joiner => (&self.k_ack_joiner, b"role:joiner-ack".as_slice()),
        };
        let msg = role_tagged_transcript(session_transcript, label);
        hmac_sha256(key, &msg)
    }

    pub fn verify_ack_mac(
        &self,
        sender_role: PairingRole,
        session_transcript: &[u8; 32],
        tag: &[u8; 32],
    ) -> Result<(), PairingCryptoError> {
        let (key, label) = match sender_role {
            PairingRole::Inviter => (&self.k_ack_inviter, b"role:inviter-ack".as_slice()),
            PairingRole::Joiner => (&self.k_ack_joiner, b"role:joiner-ack".as_slice()),
        };
        let msg = role_tagged_transcript(session_transcript, label);
        hmac_sha256_verify(key, &msg, tag)
    }

    pub fn resume_binding_mac(
        &self,
        role: PairingRole,
        session_transcript: &[u8; 32],
        resume_tls_binding: &[u8; 32],
    ) -> [u8; 32] {
        let (key, label) = match role {
            PairingRole::Inviter => (&self.k_ack_inviter, b"role:inviter-resume".as_slice()),
            PairingRole::Joiner => (&self.k_ack_joiner, b"role:joiner-resume".as_slice()),
        };
        let mut msg = Vec::with_capacity(64 + label.len());
        msg.extend_from_slice(session_transcript);
        msg.extend_from_slice(resume_tls_binding);
        msg.extend_from_slice(label);
        hmac_sha256(key, &msg)
    }

    pub fn verify_resume_binding_mac(
        &self,
        sender_role: PairingRole,
        session_transcript: &[u8; 32],
        resume_tls_binding: &[u8; 32],
        tag: &[u8; 32],
    ) -> Result<(), PairingCryptoError> {
        let (key, label) = match sender_role {
            PairingRole::Inviter => (&self.k_ack_inviter, b"role:inviter-resume".as_slice()),
            PairingRole::Joiner => (&self.k_ack_joiner, b"role:joiner-resume".as_slice()),
        };
        let mut msg = Vec::with_capacity(64 + label.len());
        msg.extend_from_slice(session_transcript);
        msg.extend_from_slice(resume_tls_binding);
        msg.extend_from_slice(label);
        hmac_sha256_verify(key, &msg, tag)
    }
}

/// Derives all role-separated pairing session keys and the 6-digit SAS comparison code.
pub fn derive_session_keys(
    invitation_secret: &[u8],
    invitation_id: &[u8; 16],
    tls_binding: &[u8; 32],
    joiner_nonce: &[u8; 32],
    inviter_nonce: &[u8; 32],
    session_transcript: &[u8; 32],
) -> Result<DerivedPairingKeys, PairingCryptoError> {
    let session_salt = sha256(&[
        b"ingot/pair/salt-session/v1",
        tls_binding,
        invitation_id,
        joiner_nonce,
        inviter_nonce,
    ]);
    let prk = hkdf_sha256_extract(&session_salt, invitation_secret);

    let mut k_inviter_auth = [0u8; 32];
    let mut k_confirm_inviter = [0u8; 32];
    let mut k_confirm_joiner = [0u8; 32];
    let mut k_ack_inviter = [0u8; 32];
    let mut k_ack_joiner = [0u8; 32];
    let mut sas_bytes = [0u8; 8];

    hkdf_sha256_expand(
        &prk,
        &[b"ingot/pair/key/inviter-auth/v1", session_transcript],
        &mut k_inviter_auth,
    )?;
    hkdf_sha256_expand(
        &prk,
        &[b"ingot/pair/key/confirm-inviter/v1", session_transcript],
        &mut k_confirm_inviter,
    )?;
    hkdf_sha256_expand(
        &prk,
        &[b"ingot/pair/key/confirm-joiner/v1", session_transcript],
        &mut k_confirm_joiner,
    )?;
    hkdf_sha256_expand(
        &prk,
        &[b"ingot/pair/key/ack-inviter/v1", session_transcript],
        &mut k_ack_inviter,
    )?;
    hkdf_sha256_expand(
        &prk,
        &[b"ingot/pair/key/ack-joiner/v1", session_transcript],
        &mut k_ack_joiner,
    )?;
    hkdf_sha256_expand(
        &prk,
        &[b"ingot/pair/sas/v1", session_transcript],
        &mut sas_bytes,
    )?;

    let sas_num = u64::from_be_bytes(sas_bytes) % 1_000_000;
    let sas_code = format!("{sas_num:06}");

    Ok(DerivedPairingKeys {
        k_inviter_auth,
        k_confirm_inviter,
        k_confirm_joiner,
        k_ack_inviter,
        k_ack_joiner,
        sas_code,
    })
}

fn role_tagged_transcript(transcript: &[u8; 32], role_label: &[u8]) -> Vec<u8> {
    let mut msg = Vec::with_capacity(32 + role_label.len());
    msg.extend_from_slice(transcript);
    msg.extend_from_slice(role_label);
    msg
}

#[cfg(test)]
mod tests {
    use super::*;

    fn hex_decode(hex: &str) -> Vec<u8> {
        let bytes = hex.as_bytes();
        assert_eq!(bytes.len() % 2, 0);
        let mut out = Vec::with_capacity(bytes.len() / 2);
        let (pairs, _) = bytes.as_chunks::<2>();
        for chunk in pairs {
            let high = decode_lower_hex_nibble(chunk[0]).expect("valid hex");
            let low = decode_lower_hex_nibble(chunk[1]).expect("valid hex");
            out.push((high << 4) | low);
        }
        out
    }

    fn hex_encode(bytes: &[u8]) -> String {
        const DIGITS: &[u8; 16] = b"0123456789abcdef";
        let mut out = String::with_capacity(bytes.len() * 2);
        for &byte in bytes {
            out.push(char::from(DIGITS[usize::from(byte >> 4)]));
            out.push(char::from(DIGITS[usize::from(byte & 0x0f)]));
        }
        out
    }

    #[test]
    fn rfc_5869_appendix_a_test_case_1() {
        let ikm = hex_decode("0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b");
        let salt = hex_decode("000102030405060708090a0b0c");
        let info = hex_decode("f0f1f2f3f4f5f6f7f8f9");
        let expected_okm = concat!(
            "3cb25f25faacd57a90434f64d0362f2a",
            "2d2d0a90cf1a5a4c5db02d56ecc4c5bf",
            "34007208d5b887185865"
        );

        let mut okm = [0u8; 42];
        hkdf_sha256(&salt, &ikm, &[&info], &mut okm).expect("RFC 5869 TC1 expand");
        assert_eq!(hex_encode(&okm), expected_okm);
    }

    #[test]
    fn rfc_4231_test_case_2_what_do_ya_want_for_nothing() {
        let key = b"Jefe";
        let data = b"what do ya want for nothing?";
        let expected = "5bdcc146bf60754e6a042426089575c75a003f089d2739839dec58b964ec3843";

        let tag = hmac_sha256(key, data);
        assert_eq!(hex_encode(&tag), expected);
        hmac_sha256_verify(key, data, &tag).expect("RFC 4231 TC2 verifies");

        let mut tampered = tag;
        tampered[0] ^= 0x01;
        assert_eq!(
            hmac_sha256_verify(key, data, &tampered),
            Err(PairingCryptoError::HmacVerifyFailed)
        );
    }

    #[test]
    fn golden_pairing_transcript_mac_and_sas_vectors() {
        let invitation_id = [0x11u8; 16];
        let invitation_secret = [0x22u8; 32];
        let inviter_peer_id = PeerId::new("aa".repeat(32)).expect("valid inviter peer id");
        let joiner_peer_id = PeerId::new("bb".repeat(32)).expect("valid joiner peer id");
        let tls_binding = [0x33u8; 32];
        let joiner_nonce = [0x44u8; 32];
        let inviter_nonce = [0x55u8; 32];

        let t_hello = compute_hello_transcript(&HelloTranscriptInputs {
            version: 1,
            invitation_id: &invitation_id,
            inviter_peer_id: &inviter_peer_id,
            joiner_peer_id: &joiner_peer_id,
            tls_binding: &tls_binding,
            joiner_nonce: &joiner_nonce,
        })
        .expect("T_hello");

        let joiner_mac =
            compute_joiner_hello_mac(&invitation_secret, &invitation_id, &tls_binding, &t_hello)
                .expect("joiner_mac");
        verify_joiner_hello_mac(
            &invitation_secret,
            &invitation_id,
            &tls_binding,
            &t_hello,
            &joiner_mac,
        )
        .expect("joiner_mac verifies");

        let t_session = compute_session_transcript(&t_hello, &inviter_nonce);
        let keys = derive_session_keys(
            &invitation_secret,
            &invitation_id,
            &tls_binding,
            &joiner_nonce,
            &inviter_nonce,
            &t_session,
        )
        .expect("derive keys");

        let inviter_mac = keys.inviter_challenge_mac(&t_session);
        keys.verify_inviter_challenge_mac(&t_session, &inviter_mac)
            .expect("inviter_mac verifies");

        let confirm_inviter = keys.confirm_mac(PairingRole::Inviter, &t_session);
        let confirm_joiner = keys.confirm_mac(PairingRole::Joiner, &t_session);
        let ack_inviter = keys.ack_mac(PairingRole::Inviter, &t_session);
        let ack_joiner = keys.ack_mac(PairingRole::Joiner, &t_session);

        // Committed deterministic golden vectors (independently verified against RFC 5869/2104):
        assert_eq!(
            hex_encode(&t_hello),
            "8f37fa9fc15744f69b1169c702c7096b5094727d741271463c59343b2a0e7785"
        );
        assert_eq!(
            hex_encode(&joiner_mac),
            "d4063e7cbfc1cca2a0ce0aefae95a044334aaea252f2fa72c3b3ff713847ccd6"
        );
        assert_eq!(
            hex_encode(&t_session),
            "8ad0aef12418279198af10e38525878656da36e89e11095aa9f8875a24252a48"
        );
        assert_eq!(
            hex_encode(&inviter_mac),
            "8ef9dfd69499f4f14ad9508218dfecadc9a59e49395c4204c115cf174d8b306b"
        );
        assert_eq!(keys.sas_code(), "119195");
        assert_eq!(
            hex_encode(&confirm_inviter),
            "df56ec5a4f95b31c99d8892ce08b99d90cd892b9c2ee9115c4305f0436d8bbf1"
        );
        assert_eq!(
            hex_encode(&confirm_joiner),
            "59c6e34f1198f2a2610a62d2ce81898522e5188134d53a9426e3c7ccb269d2e0"
        );
        assert_eq!(
            hex_encode(&ack_inviter),
            "3f8152899e7e776ec965911e61b3ed2c71e7f064d1c69bc2eb66bc676173f066"
        );
        assert_eq!(
            hex_encode(&ack_joiner),
            "518a227ffd2e9a04519e6ce74e6db26ef8c27c0217f111008b3e9da407c8d670"
        );

        // Role separation: inviter confirm tag must fail joiner confirm verification and vice versa.
        assert_eq!(
            keys.verify_confirm_mac(PairingRole::Joiner, &t_session, &confirm_inviter),
            Err(PairingCryptoError::HmacVerifyFailed)
        );
        assert_eq!(
            keys.verify_ack_mac(PairingRole::Inviter, &t_session, &ack_joiner),
            Err(PairingCryptoError::HmacVerifyFailed)
        );
    }
}
