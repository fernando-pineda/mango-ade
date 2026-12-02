use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PushTokenPayload {
    pub token: String,
    pub environment: String,
    pub device_name: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PushNotificationPayload {
    pub kind: String,
    pub place: String,
    pub session: Option<u64>,
    pub bot: Option<u64>,
    pub call_id: Option<String>,
    pub bot_name: Option<String>,
    pub reason: Option<String>,
}
