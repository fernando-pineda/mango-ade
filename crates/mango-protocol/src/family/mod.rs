pub mod apps;
pub mod bots;
pub mod bus;
pub mod core;
pub mod push;
pub mod session;
pub mod update;
pub mod voice;
pub mod widgets;

use std::fmt;

use serde::de::DeserializeOwned;
use serde::{Deserialize, Serialize};

pub mod bytes_or_base64 {
    use base64::Engine;
    use base64::engine::general_purpose::STANDARD;
    use serde::{Deserializer, Serializer};

    pub fn serialize<S: Serializer>(bytes: &[u8], serializer: S) -> Result<S::Ok, S::Error> {
        if serializer.is_human_readable() {
            serializer.serialize_str(&STANDARD.encode(bytes))
        } else {
            serde_bytes::serialize(bytes, serializer)
        }
    }

    pub fn deserialize<'de, D: Deserializer<'de>>(deserializer: D) -> Result<Vec<u8>, D::Error> {
        if !deserializer.is_human_readable() {
            return serde_bytes::deserialize(deserializer);
        }
        struct BytesOrBase64;
        impl<'de> serde::de::Visitor<'de> for BytesOrBase64 {
            type Value = Vec<u8>;

            fn expecting(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
                formatter.write_str("a base64 string or byte sequence")
            }

            fn visit_str<E: serde::de::Error>(self, value: &str) -> Result<Self::Value, E> {
                STANDARD.decode(value).map_err(E::custom)
            }

            fn visit_bytes<E: serde::de::Error>(self, value: &[u8]) -> Result<Self::Value, E> {
                Ok(value.to_vec())
            }

            fn visit_seq<A: serde::de::SeqAccess<'de>>(
                self,
                mut seq: A,
            ) -> Result<Self::Value, A::Error> {
                let mut out = Vec::new();
                while let Some(byte) = seq.next_element::<u8>()? {
                    out.push(byte);
                }
                Ok(out)
            }
        }
        deserializer.deserialize_any(BytesOrBase64)
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
pub struct FamilyId(pub u16);

impl FamilyId {
    pub const CORE: Self = Self(0);
    pub const SESSION: Self = Self(1);
    pub const BUS: Self = Self(2);
    pub const DISPLAY: Self = Self(3);
    pub const FILES: Self = Self(4);
    pub const VAULT: Self = Self(5);
    pub const HOST: Self = Self(6);
    pub const BOTS: Self = Self(7);
    pub const PUSH: Self = Self(8);
    pub const UPDATE: Self = Self(9);
    pub const APPS: Self = Self(11);
    pub const DESIGN: Self = Self(12);
    pub const WIDGETS: Self = Self(13);
    pub const VOICE: Self = Self(14);
}

impl fmt::Display for FamilyId {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(f, "{}", self.0)
    }
}

pub trait Family: Send + Sync + 'static {
    const ID: FamilyId;
    const VERSION: u16;
    type Request: Serialize + DeserializeOwned + Send + 'static;
    type Response: Serialize + DeserializeOwned + Send + 'static;
    type Event: Serialize + DeserializeOwned + Send + 'static;
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub enum NoEvent {}
