use std::sync::{Mutex, PoisonError};
use std::time::{SystemTime, UNIX_EPOCH};

use base64::Engine;
use base64::engine::general_purpose::{STANDARD, URL_SAFE_NO_PAD};
use ring::rand::SystemRandom;
use ring::signature::{ECDSA_P256_SHA256_FIXED_SIGNING, EcdsaKeyPair};
use serde::Serialize;

pub const JWT_TTL_SECS: u64 = 50 * 60;

const PEM_HEADER: &str = "-----BEGIN PRIVATE KEY-----";
const PEM_FOOTER: &str = "-----END PRIVATE KEY-----";

#[derive(Debug, thiserror::Error)]
pub enum JwtError {
    #[error("APNs key file is not a valid PKCS#8 PEM private key")]
    InvalidPem,
    #[error("cannot decode APNs PKCS#8 base64 payload: {0}")]
    Base64(#[from] base64::DecodeError),
    #[error("cannot load APNs ES256 private key: {0}")]
    InvalidKey(String),
    #[error("cannot serialize APNs JWT: {0}")]
    Serialize(#[from] serde_json::Error),
    #[error("cannot sign APNs JWT")]
    Sign,
}

#[derive(Serialize)]
struct JwtHeader<'a> {
    alg: &'static str,
    kid: &'a str,
}

#[derive(Serialize)]
struct JwtClaims<'a> {
    iss: &'a str,
    iat: u64,
}

struct CachedJwt {
    token: String,
    issued_at_secs: u64,
}

pub struct JwtSigner {
    key_pair: EcdsaKeyPair,
    key_id: String,
    team_id: String,
    rng: SystemRandom,
    cache: Mutex<Option<CachedJwt>>,
}

impl JwtSigner {
    pub fn from_pem(pem: &str, key_id: String, team_id: String) -> Result<Self, JwtError> {
        let der = parse_pkcs8_pem(pem)?;
        Self::from_pkcs8_der(&der, key_id, team_id)
    }

    pub fn from_pkcs8_der(der: &[u8], key_id: String, team_id: String) -> Result<Self, JwtError> {
        let rng = SystemRandom::new();
        let key_pair = EcdsaKeyPair::from_pkcs8(&ECDSA_P256_SHA256_FIXED_SIGNING, der, &rng)
            .map_err(|error| JwtError::InvalidKey(error.to_string()))?;
        Ok(Self {
            key_pair,
            key_id,
            team_id,
            rng,
            cache: Mutex::new(None),
        })
    }

    pub fn token(&self) -> Result<String, JwtError> {
        self.token_at(unix_now_secs())
    }

    pub fn token_at(&self, now_secs: u64) -> Result<String, JwtError> {
        let mut cache = self.cache.lock().unwrap_or_else(PoisonError::into_inner);
        if let Some(cached) = cache.as_ref()
            && now_secs >= cached.issued_at_secs
            && now_secs - cached.issued_at_secs < JWT_TTL_SECS
        {
            return Ok(cached.token.clone());
        }

        let header = serde_json::to_vec(&JwtHeader {
            alg: "ES256",
            kid: &self.key_id,
        })?;
        let claims = serde_json::to_vec(&JwtClaims {
            iss: &self.team_id,
            iat: now_secs,
        })?;
        let signing_input = format!(
            "{}.{}",
            URL_SAFE_NO_PAD.encode(header),
            URL_SAFE_NO_PAD.encode(claims),
        );
        let signature = self
            .key_pair
            .sign(&self.rng, signing_input.as_bytes())
            .map_err(|_| JwtError::Sign)?;
        let token = format!(
            "{signing_input}.{}",
            URL_SAFE_NO_PAD.encode(signature.as_ref()),
        );
        *cache = Some(CachedJwt {
            token: token.clone(),
            issued_at_secs: now_secs,
        });
        Ok(token)
    }
}

pub fn parse_pkcs8_pem(pem: &str) -> Result<Vec<u8>, JwtError> {
    let start = pem.find(PEM_HEADER).ok_or(JwtError::InvalidPem)? + PEM_HEADER.len();
    let rest = &pem[start..];
    let end = rest.find(PEM_FOOTER).ok_or(JwtError::InvalidPem)?;
    let encoded: String = rest[..end]
        .chars()
        .filter(|c| !c.is_ascii_whitespace())
        .collect();
    if encoded.is_empty() {
        return Err(JwtError::InvalidPem);
    }
    Ok(STANDARD.decode(encoded)?)
}

fn unix_now_secs() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_secs()
}
#[cfg(test)]
mod tests {
    use base64::engine::general_purpose::{STANDARD, URL_SAFE_NO_PAD};
    use ring::signature::{ECDSA_P256_SHA256_FIXED, KeyPair, UnparsedPublicKey};
    use serde_json::Value;

    use super::*;

    fn generate_test_key() -> (String, Vec<u8>) {
        let rng = SystemRandom::new();
        let pkcs8 = EcdsaKeyPair::generate_pkcs8(&ECDSA_P256_SHA256_FIXED_SIGNING, &rng).unwrap();
        let key_pair =
            EcdsaKeyPair::from_pkcs8(&ECDSA_P256_SHA256_FIXED_SIGNING, pkcs8.as_ref(), &rng)
                .unwrap();
        let b64 = STANDARD.encode(pkcs8.as_ref());
        let wrapped = b64
            .as_bytes()
            .chunks(64)
            .map(|chunk| std::str::from_utf8(chunk).unwrap())
            .collect::<Vec<_>>()
            .join("\n");
        let pem = format!("{PEM_HEADER}\n{wrapped}\n{PEM_FOOTER}\n");
        (pem, key_pair.public_key().as_ref().to_vec())
    }

    #[test]
    fn signs_verifiable_es256_jwt_from_pkcs8_pem_and_caches_for_50_minutes() {
        let (pem, public_key_bytes) = generate_test_key();
        let signer = JwtSigner::from_pem(&pem, "KEY1234567".to_owned(), "TEAM765432".to_owned())
            .expect("signer should parse PKCS#8 PEM");

        let t0 = 1_750_000_000_u64;
        let jwt0 = signer.token_at(t0).unwrap();

        let parts: Vec<&str> = jwt0.split('.').collect();
        assert_eq!(parts.len(), 3);

        let header: Value =
            serde_json::from_slice(&URL_SAFE_NO_PAD.decode(parts[0]).unwrap()).unwrap();
        assert_eq!(header["alg"], "ES256");
        assert_eq!(header["kid"], "KEY1234567");

        let claims: Value =
            serde_json::from_slice(&URL_SAFE_NO_PAD.decode(parts[1]).unwrap()).unwrap();
        assert_eq!(claims["iss"], "TEAM765432");
        assert_eq!(claims["iat"], t0);

        let signing_input = format!("{}.{}", parts[0], parts[1]);
        let signature = URL_SAFE_NO_PAD.decode(parts[2]).unwrap();
        assert_eq!(signature.len(), 64);

        let verifier = UnparsedPublicKey::new(&ECDSA_P256_SHA256_FIXED, &public_key_bytes);
        verifier
            .verify(signing_input.as_bytes(), &signature)
            .expect("ES256 JWT signature must verify against P-256 public key");

        // Cached within the 50-minute window (up to 2999s after issue).
        assert_eq!(signer.token_at(t0 + JWT_TTL_SECS - 1).unwrap(), jwt0);

        // Rotates at 50 minutes (3000s).
        let t1 = t0 + JWT_TTL_SECS;
        let jwt1 = signer.token_at(t1).unwrap();
        assert_ne!(jwt1, jwt0);

        let parts1: Vec<&str> = jwt1.split('.').collect();
        let claims1: Value =
            serde_json::from_slice(&URL_SAFE_NO_PAD.decode(parts1[1]).unwrap()).unwrap();
        assert_eq!(claims1["iat"], t1);

        let signing_input1 = format!("{}.{}", parts1[0], parts1[1]);
        let signature1 = URL_SAFE_NO_PAD.decode(parts1[2]).unwrap();
        verifier
            .verify(signing_input1.as_bytes(), &signature1)
            .expect("rotated ES256 JWT signature must verify");
    }

    #[test]
    fn rejects_invalid_pem() {
        assert!(matches!(
            parse_pkcs8_pem("not a pem"),
            Err(JwtError::InvalidPem)
        ));
    }
}
