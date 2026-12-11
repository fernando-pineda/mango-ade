use serde::Serialize;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
pub enum NotificationPermission {
    Granted,
    Denied,
    Default,
}

pub async fn notification_permission_status() -> NotificationPermission {
    #[cfg(target_os = "macos")]
    {
        macos::notification_permission_status().await
    }
    #[cfg(not(target_os = "macos"))]
    {
        NotificationPermission::Granted
    }
}

#[cfg(target_os = "macos")]
pub fn has_app_bundle() -> bool {
    macos::has_app_bundle()
}

pub async fn request_notification_permission() -> NotificationPermission {
    #[cfg(target_os = "macos")]
    {
        macos::request_notification_permission().await
    }
    #[cfg(not(target_os = "macos"))]
    {
        NotificationPermission::Granted
    }
}

#[cfg(target_os = "macos")]
mod macos {
    use std::path::{Path, PathBuf};
    use std::ptr::NonNull;
    use std::sync::Mutex;

    use block2::RcBlock;
    use objc2::runtime::Bool;
    use objc2_foundation::{NSBundle, NSError};
    use objc2_user_notifications::{
        UNAuthorizationOptions, UNAuthorizationStatus, UNNotificationSettings,
        UNUserNotificationCenter,
    };
    use tokio::sync::oneshot;

    use super::NotificationPermission;

    pub(super) async fn notification_permission_status() -> NotificationPermission {
        if !has_app_bundle() {
            return NotificationPermission::Granted;
        }
        dispatch_status_query()
            .await
            .unwrap_or(NotificationPermission::Default)
    }

    pub(super) async fn request_notification_permission() -> NotificationPermission {
        if !has_app_bundle() {
            return NotificationPermission::Granted;
        }
        match dispatch_permission_request().await {
            Ok((true, _)) => NotificationPermission::Granted,
            Ok((false, error)) => {
                if let Some(message) = error {
                    eprintln!("notification permission request failed: {message}");
                }
                notification_permission_status().await
            }
            Err(_) => NotificationPermission::Default,
        }
    }

    fn dispatch_status_query() -> oneshot::Receiver<NotificationPermission> {
        let (tx, rx) = oneshot::channel();
        let sender = Mutex::new(Some(tx));
        let block = RcBlock::new(move |settings: NonNull<UNNotificationSettings>| {
            let status = map_authorization_status(read_authorization_status(settings));
            if let Ok(mut guard) = sender.lock()
                && let Some(tx) = guard.take()
            {
                let _ = tx.send(status);
            }
        });
        UNUserNotificationCenter::currentNotificationCenter()
            .getNotificationSettingsWithCompletionHandler(&block);
        rx
    }

    fn dispatch_permission_request() -> oneshot::Receiver<(bool, Option<String>)> {
        let (tx, rx) = oneshot::channel();
        let sender = Mutex::new(Some(tx));
        let block = RcBlock::new(move |granted: Bool, error: *mut NSError| {
            let outcome = (granted.as_bool(), read_error_description(error));
            if let Ok(mut guard) = sender.lock()
                && let Some(tx) = guard.take()
            {
                let _ = tx.send(outcome);
            }
        });
        let options = UNAuthorizationOptions::Alert
            | UNAuthorizationOptions::Sound
            | UNAuthorizationOptions::Badge;
        UNUserNotificationCenter::currentNotificationCenter()
            .requestAuthorizationWithOptions_completionHandler(options, &block);
        rx
    }

    pub(super) fn has_app_bundle() -> bool {
        let bundle = NSBundle::mainBundle();
        let bundle_id = bundle.bundleIdentifier().map(|id| id.to_string());
        let bundle_path = PathBuf::from(bundle.bundlePath().to_string());
        is_valid_app_bundle(bundle_id.as_deref(), &bundle_path)
    }

    fn is_valid_app_bundle(bundle_id: Option<&str>, bundle_path: &Path) -> bool {
        let has_id = bundle_id.is_some_and(|id| !id.trim().is_empty());
        let is_app = bundle_path
            .extension()
            .and_then(|ext| ext.to_str())
            .is_some_and(|ext| ext.eq_ignore_ascii_case("app"));
        has_id && is_app && bundle_path.join("Contents/Info.plist").is_file()
    }

    fn map_authorization_status(status: UNAuthorizationStatus) -> NotificationPermission {
        match status {
            UNAuthorizationStatus::Authorized
            | UNAuthorizationStatus::Provisional
            | UNAuthorizationStatus::Ephemeral => NotificationPermission::Granted,
            UNAuthorizationStatus::Denied => NotificationPermission::Denied,
            UNAuthorizationStatus::NotDetermined => NotificationPermission::Default,
            _ => NotificationPermission::Default,
        }
    }

    #[allow(unsafe_code)]
    fn read_authorization_status(
        settings: NonNull<UNNotificationSettings>,
    ) -> UNAuthorizationStatus {
        unsafe { settings.as_ref() }.authorizationStatus()
    }

    #[allow(unsafe_code)]
    fn read_error_description(error: *mut NSError) -> Option<String> {
        let ptr = NonNull::new(error)?;
        Some(unsafe { ptr.as_ref() }.localizedDescription().to_string())
    }

    #[cfg(test)]
    mod tests {
        use std::fs;

        use super::*;

        #[test]
        fn maps_unauthorization_status_variants() {
            assert_eq!(
                map_authorization_status(UNAuthorizationStatus::Authorized),
                NotificationPermission::Granted
            );
            assert_eq!(
                map_authorization_status(UNAuthorizationStatus::Provisional),
                NotificationPermission::Granted
            );
            assert_eq!(
                map_authorization_status(UNAuthorizationStatus::Ephemeral),
                NotificationPermission::Granted
            );
            assert_eq!(
                map_authorization_status(UNAuthorizationStatus::Denied),
                NotificationPermission::Denied
            );
            assert_eq!(
                map_authorization_status(UNAuthorizationStatus::NotDetermined),
                NotificationPermission::Default
            );
            assert_eq!(
                map_authorization_status(UNAuthorizationStatus(99)),
                NotificationPermission::Default
            );
        }

        #[test]
        fn bundle_guard_rejects_unbundled_and_accepts_app_bundle() {
            let root = std::env::temp_dir().join(format!(
                "mango-permissions-bundle-test-{}",
                std::process::id()
            ));
            let _ = fs::remove_dir_all(&root);
            let app_dir = root.join("Mango.app");
            let contents = app_dir.join("Contents");
            fs::create_dir_all(&contents).unwrap();

            assert!(!is_valid_app_bundle(Some("app.mango.desktop"), &app_dir));
            fs::write(contents.join("Info.plist"), "<plist/>").unwrap();

            assert!(is_valid_app_bundle(Some("app.mango.desktop"), &app_dir));
            assert!(!is_valid_app_bundle(None, &app_dir));
            assert!(!is_valid_app_bundle(Some("   "), &app_dir));
            assert!(!is_valid_app_bundle(Some("app.mango.desktop"), &root));

            let _ = fs::remove_dir_all(&root);
        }

        #[tokio::test]
        async fn unbundled_test_process_falls_back_without_crashing() {
            assert!(!has_app_bundle());
            assert_eq!(
                notification_permission_status().await,
                NotificationPermission::Granted
            );
            assert_eq!(
                request_notification_permission().await,
                NotificationPermission::Granted
            );
        }
    }
}

#[cfg(test)]
mod tests {
    use super::NotificationPermission;

    #[test]
    fn serializes_permission_states_as_lowercase_strings() {
        assert_eq!(
            serde_json::to_string(&NotificationPermission::Granted).unwrap(),
            "\"granted\""
        );
        assert_eq!(
            serde_json::to_string(&NotificationPermission::Denied).unwrap(),
            "\"denied\""
        );
        assert_eq!(
            serde_json::to_string(&NotificationPermission::Default).unwrap(),
            "\"default\""
        );
    }
}
