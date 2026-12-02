use serde::{Deserialize, Serialize};

use super::{Family, FamilyId, NoEvent};

pub enum Push {}

impl Family for Push {
    const ID: FamilyId = FamilyId::PUSH;
    const VERSION: u16 = 1;
    type Request = PushRequest;
    type Response = PushResponse;
    type Event = NoEvent;
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum PushEnvironment {
    Sandbox,
    Production,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub enum PushRequest {
    RegisterDevice {
        token: String,
        environment: PushEnvironment,
        device_name: Option<String>,
    },
    UnregisterDevice {
        token: String,
    },
    Status,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub enum PushResponse {
    Registered,
    Unregistered,
    Status { configured: bool, device_count: u64 },
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn push_request_and_response_round_trip_postcard() {
        let requests = [
            PushRequest::RegisterDevice {
                token: "deadbeef".repeat(8),
                environment: PushEnvironment::Sandbox,
                device_name: Some("Fernando's iPhone".to_owned()),
            },
            PushRequest::RegisterDevice {
                token: "01234567".repeat(8),
                environment: PushEnvironment::Production,
                device_name: None,
            },
            PushRequest::UnregisterDevice {
                token: "deadbeef".repeat(8),
            },
            PushRequest::Status,
        ];
        for request in requests {
            let bytes = postcard::to_allocvec(&request).unwrap();
            let decoded: PushRequest = postcard::from_bytes(&bytes).unwrap();
            assert_eq!(decoded, request);
        }

        let responses = [
            PushResponse::Registered,
            PushResponse::Unregistered,
            PushResponse::Status {
                configured: true,
                device_count: 3,
            },
        ];
        for response in responses {
            let bytes = postcard::to_allocvec(&response).unwrap();
            let decoded: PushResponse = postcard::from_bytes(&bytes).unwrap();
            assert_eq!(decoded, response);
        }
    }

    #[test]
    fn push_family_constants_match_contract() {
        assert_eq!(FamilyId::PUSH, FamilyId(8));
        assert_eq!(Push::ID, FamilyId::PUSH);
        assert_eq!(Push::VERSION, 1);
    }
}
