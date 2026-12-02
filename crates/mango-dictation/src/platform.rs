use std::ffi::c_void;
use std::sync::Arc;

use crate::config::HotkeySpec;
use crate::{DictationError, PermissionKind, PermissionsStatus};

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum HotkeySignal {
    Down,
    Up,
    Escape,
}

pub type HotkeyCallback = Arc<dyn Fn(HotkeySignal) + Send + Sync>;

pub struct HotkeyMonitor {
    #[cfg(target_os = "macos")]
    _inner: crate::macos::MacHotkeyMonitor,
}

impl HotkeyMonitor {
    pub fn start(hotkey: HotkeySpec, callback: HotkeyCallback) -> Result<Self, DictationError> {
        #[cfg(target_os = "macos")]
        {
            Ok(Self {
                _inner: crate::macos::MacHotkeyMonitor::start(hotkey, callback)?,
            })
        }
        #[cfg(not(target_os = "macos"))]
        {
            let _ = (hotkey, callback);
            Ok(Self {})
        }
    }
}

pub fn copy_and_paste(text: &str, auto_paste: bool) -> Result<bool, DictationError> {
    let mut clipboard = arboard::Clipboard::new()
        .map_err(|e| DictationError::Clipboard(format!("Clipboard unavailable: {e}")))?;
    clipboard
        .set_text(text.to_owned())
        .map_err(|e| DictationError::Clipboard(format!("Failed to copy text: {e}")))?;

    if !auto_paste {
        return Ok(false);
    }

    #[cfg(target_os = "macos")]
    {
        crate::macos::post_cmd_v()
    }
    #[cfg(not(target_os = "macos"))]
    {
        Ok(false)
    }
}

pub fn check_permissions() -> PermissionsStatus {
    #[cfg(target_os = "macos")]
    {
        crate::macos::check_permissions()
    }
    #[cfg(not(target_os = "macos"))]
    {
        PermissionsStatus::unsupported()
    }
}

pub fn open_permission_settings(kind: PermissionKind) -> Result<(), DictationError> {
    #[cfg(target_os = "macos")]
    {
        crate::macos::open_permission_settings(kind)
    }
    #[cfg(not(target_os = "macos"))]
    {
        let _ = kind;
        Ok(())
    }
}

pub fn configure_overlay_window(ns_window_ptr: *mut c_void) {
    #[cfg(target_os = "macos")]
    {
        crate::macos::configure_overlay_window(ns_window_ptr);
    }
    #[cfg(not(target_os = "macos"))]
    {
        let _ = ns_window_ptr;
    }
}

pub fn show_overlay_window(ns_window_ptr: *mut c_void) {
    #[cfg(target_os = "macos")]
    {
        crate::macos::show_overlay_window(ns_window_ptr);
    }
    #[cfg(not(target_os = "macos"))]
    {
        let _ = ns_window_ptr;
    }
}

pub fn hide_overlay_window(ns_window_ptr: *mut c_void) {
    #[cfg(target_os = "macos")]
    {
        crate::macos::hide_overlay_window(ns_window_ptr);
    }
    #[cfg(not(target_os = "macos"))]
    {
        let _ = ns_window_ptr;
    }
}
