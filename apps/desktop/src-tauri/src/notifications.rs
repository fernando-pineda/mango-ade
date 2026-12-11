use std::path::PathBuf;

use base64::Engine;
use base64::engine::general_purpose::STANDARD;
use serde::Deserialize;
use serde_json::{Map, Value};
use tauri::{AppHandle, Manager};

const AVATAR_DIR: &str = "notification-avatars";

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct OsNotification {
    pub id: i32,
    pub title: String,
    pub body: String,
    pub thread: String,
    pub action_type_id: Option<String>,
    pub extra: Map<String, Value>,
    pub avatar_png: Option<String>,
}

pub fn install(app: &AppHandle) {
    #[cfg(target_os = "macos")]
    macos::install(app);
    #[cfg(not(target_os = "macos"))]
    let _ = app;
}

#[tauri::command]
pub async fn show_notification(app: AppHandle, notification: OsNotification) -> Result<(), String> {
    let avatar = notification.avatar_png.as_deref().and_then(|png| {
        match write_avatar(&app, &notification, png) {
            Ok(path) => Some(path),
            Err(error) => {
                eprintln!("notification avatar not written: {error}");
                None
            }
        }
    });
    #[cfg(target_os = "macos")]
    if crate::permissions::has_app_bundle() {
        return macos::show(&notification, avatar.as_deref());
    }
    show_with_plugin(&app, notification, avatar)
}

fn show_with_plugin(
    app: &AppHandle,
    notification: OsNotification,
    avatar: Option<PathBuf>,
) -> Result<(), String> {
    use tauri_plugin_notification::NotificationExt;

    let mut builder = app
        .notification()
        .builder()
        .id(notification.id)
        .title(notification.title)
        .body(notification.body)
        .group(notification.thread);
    if let Some(action_type_id) = notification.action_type_id {
        builder = builder.action_type_id(action_type_id);
    }
    for (key, value) in notification.extra {
        builder = builder.extra(key, value);
    }
    if let Some(path) = avatar {
        #[cfg(mobile)]
        {
            let url = tauri::Url::from_file_path(&path)
                .map_err(|()| format!("invalid avatar path {}", path.display()))?;
            builder = builder.attachment(tauri_plugin_notification::Attachment::new("avatar", url));
        }
        #[cfg(desktop)]
        {
            builder = builder.icon(path.to_string_lossy());
        }
    }
    builder.show().map_err(|error| error.to_string())
}

fn write_avatar(
    app: &AppHandle,
    notification: &OsNotification,
    png: &str,
) -> Result<PathBuf, String> {
    let bytes = STANDARD
        .decode(png)
        .map_err(|error| format!("invalid avatar image: {error}"))?;
    let dir = app
        .path()
        .app_cache_dir()
        .map_err(|error| error.to_string())?
        .join(AVATAR_DIR);
    std::fs::create_dir_all(&dir).map_err(|error| error.to_string())?;
    let path = dir.join(format!("{}.png", avatar_file_stem(notification)));
    std::fs::write(&path, bytes).map_err(|error| error.to_string())?;
    Ok(path)
}

fn file_stem(thread: &str) -> String {
    let stem: String = thread
        .chars()
        .map(|c| if c.is_ascii_alphanumeric() { c } else { '-' })
        .collect();
    if stem.is_empty() {
        "avatar".to_owned()
    } else {
        stem
    }
}

fn avatar_file_stem(notification: &OsNotification) -> String {
    let stem = file_stem(&notification.thread);
    if cfg!(any(target_os = "macos", mobile)) {
        format!("{stem}-{}", notification.id)
    } else {
        stem
    }
}

#[cfg(target_os = "macos")]
#[allow(unsafe_code)]
mod macos {
    use std::path::Path;
    use std::sync::Once;
    use std::time::{SystemTime, UNIX_EPOCH};

    use block2::DynBlock;
    use objc2::rc::Retained;
    use objc2::runtime::{NSObject, NSObjectProtocol, ProtocolObject};
    use objc2::{AllocAnyThread, DefinedClass, define_class, msg_send};
    use objc2_foundation::{NSArray, NSDictionary, NSError, NSSet, NSString, NSURL};
    use objc2_user_notifications::{
        UNMutableNotificationContent, UNNotification, UNNotificationAction,
        UNNotificationActionOptions, UNNotificationAttachment, UNNotificationCategory,
        UNNotificationCategoryOptions, UNNotificationDefaultActionIdentifier,
        UNNotificationPresentationOptions, UNNotificationRequest, UNNotificationResponse,
        UNNotificationSound, UNUserNotificationCenter, UNUserNotificationCenterDelegate,
    };
    use serde::Serialize;
    use serde_json::Value;
    use tauri::{AppHandle, Emitter};

    use super::OsNotification;

    const ACTION_EVENT: &str = "notification-action";
    const AGENT_CATEGORY: &str = "agent";
    const REPLY_ACTION: &str = "reply";
    const EXTRA_KEY: &str = "mango";

    #[derive(Debug, Clone, PartialEq, Serialize)]
    #[serde(rename_all = "camelCase")]
    struct NotificationAction {
        action_id: String,
        extra: Value,
    }

    type Emit = Box<dyn Fn(NotificationAction) + Send + Sync>;

    struct Ivars {
        emit: Emit,
    }

    define_class!(
        #[unsafe(super(NSObject))]
        #[name = "MangoNotificationDelegate"]
        #[ivars = Ivars]
        struct Delegate;

        unsafe impl NSObjectProtocol for Delegate {}

        unsafe impl UNUserNotificationCenterDelegate for Delegate {
            #[unsafe(method(userNotificationCenter:willPresentNotification:withCompletionHandler:))]
            fn will_present(
                &self,
                _center: &UNUserNotificationCenter,
                _notification: &UNNotification,
                completion_handler: &DynBlock<dyn Fn(UNNotificationPresentationOptions)>,
            ) {
                completion_handler.call((UNNotificationPresentationOptions::Banner
                    | UNNotificationPresentationOptions::List
                    | UNNotificationPresentationOptions::Sound,));
            }

            #[unsafe(method(userNotificationCenter:didReceiveNotificationResponse:withCompletionHandler:))]
            fn did_receive(
                &self,
                _center: &UNUserNotificationCenter,
                response: &UNNotificationResponse,
                completion_handler: &DynBlock<dyn Fn()>,
            ) {
                if let Some(action) = action_of(response) {
                    (self.ivars().emit)(action);
                }
                completion_handler.call(());
            }
        }
    );

    impl Delegate {
        fn new(emit: Emit) -> Retained<Self> {
            let this = Self::alloc().set_ivars(Ivars { emit });
            unsafe { msg_send![super(this), init] }
        }
    }

    static INSTALL: Once = Once::new();

    pub(super) fn install(app: &AppHandle) {
        if crate::permissions::has_app_bundle() {
            INSTALL.call_once(|| set_delegate(app.clone()));
        }
    }

    fn set_delegate(handle: AppHandle) {
        let delegate = Delegate::new(Box::new(move |action| {
            if let Err(error) = handle.emit(ACTION_EVENT, action) {
                eprintln!("notification action not delivered: {error}");
            }
        }));
        let center = UNUserNotificationCenter::currentNotificationCenter();
        center.setDelegate(Some(ProtocolObject::from_ref(&*delegate)));
        center.setNotificationCategories(&NSSet::from_retained_slice(&[agent_category()]));
        std::mem::forget(delegate);
    }

    pub(super) fn show(notification: &OsNotification, avatar: Option<&Path>) -> Result<(), String> {
        let content = UNMutableNotificationContent::new();
        content.setTitle(&NSString::from_str(&notification.title));
        content.setBody(&NSString::from_str(&notification.body));
        content.setThreadIdentifier(&NSString::from_str(&notification.thread));
        content.setSound(Some(&UNNotificationSound::defaultSound()));
        if notification.action_type_id.as_deref() == Some(AGENT_CATEGORY) {
            content.setCategoryIdentifier(&NSString::from_str(AGENT_CATEGORY));
        }
        if let Some(path) = avatar {
            match attachment(path) {
                Ok(attachment) => {
                    content.setAttachments(&NSArray::from_retained_slice(&[attachment]))
                }
                Err(error) => eprintln!("notification avatar not attached: {error}"),
            }
        }
        let extra =
            serde_json::to_string(&notification.extra).map_err(|error| error.to_string())?;
        let user_info: Retained<NSDictionary> = unsafe {
            Retained::cast_unchecked(NSDictionary::<NSString, NSString>::from_retained_objects(
                &[&*NSString::from_str(EXTRA_KEY)],
                &[NSString::from_str(&extra)],
            ))
        };
        unsafe { content.setUserInfo(&user_info) };
        let request = UNNotificationRequest::requestWithIdentifier_content_trigger(
            &NSString::from_str(&request_identifier(notification.id)),
            &content,
            None,
        );
        let completion = block2::RcBlock::new(|error: *mut NSError| {
            if let Some(error) = unsafe { error.as_ref() } {
                eprintln!(
                    "notification not delivered: {}",
                    error.localizedDescription()
                );
            }
        });
        UNUserNotificationCenter::currentNotificationCenter()
            .addNotificationRequest_withCompletionHandler(&request, Some(&completion));
        Ok(())
    }

    fn attachment(path: &Path) -> Result<Retained<UNNotificationAttachment>, String> {
        let url = NSURL::fileURLWithPath(&NSString::from_str(&path.to_string_lossy()));
        unsafe {
            UNNotificationAttachment::attachmentWithIdentifier_URL_options_error(
                &NSString::from_str("avatar"),
                &url,
                None,
            )
        }
        .map_err(|error| error.localizedDescription().to_string())
    }

    fn agent_category() -> Retained<UNNotificationCategory> {
        let reply = UNNotificationAction::actionWithIdentifier_title_options(
            &NSString::from_str(REPLY_ACTION),
            &NSString::from_str("Reply"),
            UNNotificationActionOptions::Foreground,
        );
        UNNotificationCategory::categoryWithIdentifier_actions_intentIdentifiers_options(
            &NSString::from_str(AGENT_CATEGORY),
            &NSArray::from_retained_slice(&[reply]),
            &NSArray::new(),
            UNNotificationCategoryOptions::empty(),
        )
    }

    fn action_of(response: &UNNotificationResponse) -> Option<NotificationAction> {
        let action = response.actionIdentifier();
        let action_id = if &*action == unsafe { UNNotificationDefaultActionIdentifier } {
            "tap".to_owned()
        } else if action.to_string() == REPLY_ACTION {
            REPLY_ACTION.to_owned()
        } else {
            return None;
        };
        let user_info = response.notification().request().content().userInfo();
        let extra = user_info.objectForKey(&NSString::from_str(EXTRA_KEY))?;
        let extra = extra.downcast_ref::<NSString>()?.to_string();
        let extra = serde_json::from_str(&extra).ok()?;
        Some(NotificationAction { action_id, extra })
    }

    fn request_identifier(id: i32) -> String {
        let nanos = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map(|elapsed| elapsed.as_nanos())
            .unwrap_or_default();
        format!("{nanos}-{id}")
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn avatar_file_stems_are_path_safe() {
        assert_eq!(file_stem("bot:host:7"), "bot-host-7");
        assert_eq!(file_stem("session:../../etc"), "session-------etc");
        assert_eq!(file_stem(""), "avatar");
    }

    #[test]
    fn avatar_files_are_unique_per_request_where_the_system_moves_them() {
        let notification = OsNotification {
            id: 9,
            title: String::new(),
            body: String::new(),
            thread: "bot:host:7".to_owned(),
            action_type_id: None,
            extra: Map::new(),
            avatar_png: None,
        };
        let expected = if cfg!(any(target_os = "macos", mobile)) {
            "bot-host-7-9"
        } else {
            "bot-host-7"
        };
        assert_eq!(avatar_file_stem(&notification), expected);
    }

    #[test]
    fn deserializes_the_javascript_notification() {
        let notification: OsNotification = serde_json::from_value(serde_json::json!({
            "id": 3,
            "title": "Ops Bot",
            "body": "Finished",
            "thread": "bot:host:7",
            "actionTypeId": null,
            "extra": { "kind": "bot", "place": "host", "bot": 7 },
            "avatarPng": "iVBORw0KGgo=",
        }))
        .unwrap();
        assert_eq!(notification.id, 3);
        assert_eq!(notification.extra["bot"], 7);
        assert_eq!(notification.avatar_png.as_deref(), Some("iVBORw0KGgo="));
    }
}
