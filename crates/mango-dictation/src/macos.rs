#![allow(unsafe_code)]

use std::ffi::c_void;
use std::process::Command;
use std::ptr;
use std::sync::Arc;
use std::sync::atomic::{AtomicBool, Ordering};
use std::thread::{self, JoinHandle};
use std::time::Duration;

use objc2::rc::Retained;
use objc2::runtime::AnyClass;
use objc2::{MainThreadMarker, msg_send};
use objc2_app_kit::{
    NSColor, NSEvent, NSScreen, NSStatusWindowLevel, NSWindow, NSWindowCollectionBehavior,
    NSWindowStyleMask,
};
use objc2_foundation::{NSPoint, NSString};

use crate::config::{ComboModifier, HotkeySpec, ModifierKey};
use crate::platform::{HotkeyCallback, HotkeySignal};
use crate::{DictationError, PermissionKind, PermissionState, PermissionsStatus};

type CFMachPortRef = *mut c_void;
type CFRunLoopSourceRef = *mut c_void;
type CFRunLoopRef = *mut c_void;
type CFStringRef = *const c_void;
type CFTypeRef = *const c_void;
type CGEventRef = *mut c_void;
type CGEventTapProxy = *mut c_void;
type CGEventSourceRef = *mut c_void;

type CGEventTapCallBack = unsafe extern "C" fn(
    proxy: CGEventTapProxy,
    event_type: u32,
    event: CGEventRef,
    user_info: *mut c_void,
) -> CGEventRef;

const K_CG_HID_EVENT_TAP: u32 = 0;
const K_CG_HEAD_INSERT_EVENT_TAP: u32 = 0;
const K_CG_EVENT_TAP_OPTION_LISTEN_ONLY: u32 = 1;

const K_CG_EVENT_KEY_DOWN: u32 = 10;
const K_CG_EVENT_KEY_UP: u32 = 11;
const K_CG_EVENT_FLAGS_CHANGED: u32 = 12;
const K_CG_EVENT_TAP_DISABLED_BY_TIMEOUT: u32 = 0xFFFFFFFE;
const K_CG_EVENT_TAP_DISABLED_BY_USER_INPUT: u32 = 0xFFFFFFFF;

const K_CG_KEYBOARD_EVENT_KEYCODE: u32 = 9;
const K_CG_KEYBOARD_EVENT_AUTOREPEAT: u32 = 8;

const K_CG_EVENT_FLAG_MASK_SHIFT: u64 = 1 << 17;
const K_CG_EVENT_FLAG_MASK_CONTROL: u64 = 1 << 18;
const K_CG_EVENT_FLAG_MASK_ALTERNATE: u64 = 1 << 19;
const K_CG_EVENT_FLAG_MASK_COMMAND: u64 = 1 << 20;
const K_CG_EVENT_FLAG_MASK_SECONDARY_FN: u64 = 1 << 23;

const KEYCODE_ESCAPE: i64 = 53;
const KEYCODE_V: u16 = 9;

#[link(name = "CoreGraphics", kind = "framework")]
unsafe extern "C" {
    fn CGEventTapCreate(
        tap: u32,
        place: u32,
        options: u32,
        events_of_interest: u64,
        callback: CGEventTapCallBack,
        user_info: *mut c_void,
    ) -> CFMachPortRef;
    fn CGEventTapEnable(tap: CFMachPortRef, enable: bool);
    fn CGEventGetFlags(event: CGEventRef) -> u64;
    fn CGEventGetIntegerValueField(event: CGEventRef, field: u32) -> i64;
    fn CGEventCreateKeyboardEvent(
        source: CGEventSourceRef,
        virtual_key: u16,
        key_down: bool,
    ) -> CGEventRef;
    fn CGEventSetFlags(event: CGEventRef, flags: u64);
    fn CGEventPost(tap: u32, event: CGEventRef);
    fn CGPreflightListenEventAccess() -> bool;
}

#[link(name = "CoreFoundation", kind = "framework")]
unsafe extern "C" {
    static kCFRunLoopCommonModes: CFStringRef;
    fn CFMachPortCreateRunLoopSource(
        allocator: CFTypeRef,
        port: CFMachPortRef,
        order: isize,
    ) -> CFRunLoopSourceRef;
    fn CFRunLoopGetCurrent() -> CFRunLoopRef;
    fn CFRunLoopAddSource(rl: CFRunLoopRef, source: CFRunLoopSourceRef, mode: CFStringRef);
    fn CFRunLoopRun();
    fn CFRunLoopStop(rl: CFRunLoopRef);
    fn CFRelease(cf: CFTypeRef);
    fn CFRetain(cf: CFTypeRef) -> CFTypeRef;
}

#[link(name = "ApplicationServices", kind = "framework")]
unsafe extern "C" {
    fn AXIsProcessTrusted() -> bool;
}

#[link(name = "AVFoundation", kind = "framework")]
unsafe extern "C" {}

struct TapContext {
    hotkey: HotkeySpec,
    callback: HotkeyCallback,
    tap_port: CFMachPortRef,
    hotkey_active: bool,
}

pub struct MacHotkeyMonitor {
    stop_flag: Arc<AtomicBool>,
    run_loop: Arc<std::sync::Mutex<usize>>,
    thread: Option<JoinHandle<()>>,
}

impl MacHotkeyMonitor {
    pub fn start(hotkey: HotkeySpec, callback: HotkeyCallback) -> Result<Self, DictationError> {
        let stop_flag = Arc::new(AtomicBool::new(false));
        let run_loop = Arc::new(std::sync::Mutex::new(0usize));
        let (ready_tx, ready_rx) = std::sync::mpsc::channel::<Result<(), String>>();

        let stop_clone = stop_flag.clone();
        let rl_clone = run_loop.clone();

        let thread = thread::Builder::new()
            .name("mango-dictation-hotkey".to_owned())
            .spawn(move || {
                let mut ctx = Box::new(TapContext {
                    hotkey,
                    callback,
                    tap_port: ptr::null_mut(),
                    hotkey_active: false,
                });

                let event_mask = (1u64 << K_CG_EVENT_KEY_DOWN)
                    | (1u64 << K_CG_EVENT_KEY_UP)
                    | (1u64 << K_CG_EVENT_FLAGS_CHANGED);

                let ctx_ptr = (&mut *ctx as *mut TapContext).cast::<c_void>();
                let tap = unsafe {
                    CGEventTapCreate(
                        K_CG_HID_EVENT_TAP,
                        K_CG_HEAD_INSERT_EVENT_TAP,
                        K_CG_EVENT_TAP_OPTION_LISTEN_ONLY,
                        event_mask,
                        event_tap_callback,
                        ctx_ptr,
                    )
                };

                if tap.is_null() {
                    let _ = ready_tx.send(Err(
                        "Failed to create macOS event tap (grant Input Monitoring or Accessibility permission)".to_owned(),
                    ));
                    return;
                }

                ctx.tap_port = tap;

                let source = unsafe { CFMachPortCreateRunLoopSource(ptr::null(), tap, 0) };
                if source.is_null() {
                    unsafe { CFRelease(tap.cast()) };
                    let _ = ready_tx.send(Err("Failed to create CFRunLoopSource".to_owned()));
                    return;
                }

                let rl = unsafe { CFRunLoopGetCurrent() };
                unsafe {
                    CFRetain(rl.cast());
                    CFRunLoopAddSource(rl, source, kCFRunLoopCommonModes);
                    CGEventTapEnable(tap, true);
                }

                if let Ok(mut guard) = rl_clone.lock() {
                    *guard = rl as usize;
                }
                let _ = ready_tx.send(Ok(()));

                if !stop_clone.load(Ordering::Relaxed) {
                    unsafe { CFRunLoopRun() };
                }

                if let Ok(mut guard) = rl_clone.lock() {
                    *guard = 0;
                }
                unsafe {
                    CGEventTapEnable(tap, false);
                    CFRelease(source.cast());
                    CFRelease(tap.cast());
                    CFRelease(rl.cast());
                }
                drop(ctx);
            })
            .map_err(|e| DictationError::Hotkey(format!("Failed to spawn hotkey thread: {e}")))?;

        match ready_rx.recv_timeout(Duration::from_secs(2)) {
            Ok(Ok(())) => Ok(Self {
                stop_flag,
                run_loop,
                thread: Some(thread),
            }),
            Ok(Err(msg)) => {
                let _ = thread.join();
                Err(DictationError::Hotkey(msg))
            }
            Err(_) => Err(DictationError::Hotkey(
                "Timed out initializing macOS hotkey listener".to_owned(),
            )),
        }
    }
}

impl Drop for MacHotkeyMonitor {
    fn drop(&mut self) {
        self.stop_flag.store(true, Ordering::Relaxed);
        if let Ok(guard) = self.run_loop.lock() {
            let rl = *guard as CFRunLoopRef;
            if !rl.is_null() {
                unsafe { CFRunLoopStop(rl) };
            }
        }
        if let Some(handle) = self.thread.take() {
            let _ = handle.join();
        }
    }
}

unsafe extern "C" fn event_tap_callback(
    _proxy: CGEventTapProxy,
    event_type: u32,
    event: CGEventRef,
    user_info: *mut c_void,
) -> CGEventRef {
    if user_info.is_null() {
        return event;
    }
    let ctx = unsafe { &mut *user_info.cast::<TapContext>() };

    if event_type == K_CG_EVENT_TAP_DISABLED_BY_TIMEOUT
        || event_type == K_CG_EVENT_TAP_DISABLED_BY_USER_INPUT
    {
        if !ctx.tap_port.is_null() {
            unsafe { CGEventTapEnable(ctx.tap_port, true) };
        }
        return event;
    }

    let keycode = unsafe { CGEventGetIntegerValueField(event, K_CG_KEYBOARD_EVENT_KEYCODE) };
    let flags = unsafe { CGEventGetFlags(event) };

    if event_type == K_CG_EVENT_KEY_DOWN && keycode == KEYCODE_ESCAPE {
        (ctx.callback)(HotkeySignal::Escape);
        return event;
    }

    match &ctx.hotkey {
        HotkeySpec::Modifier { key } => {
            if event_type == K_CG_EVENT_FLAGS_CHANGED && keycode == modifier_keycode(*key) {
                let mask = modifier_flag_mask(*key);
                let is_down = (flags & mask) != 0;
                if is_down && !ctx.hotkey_active {
                    ctx.hotkey_active = true;
                    (ctx.callback)(HotkeySignal::Down);
                } else if !is_down && ctx.hotkey_active {
                    ctx.hotkey_active = false;
                    (ctx.callback)(HotkeySignal::Up);
                }
            }
        }
        HotkeySpec::Combo {
            modifiers, code, ..
        } => {
            let Some(target_keycode) = dom_code_to_macos_keycode(code) else {
                return event;
            };
            if event_type == K_CG_EVENT_KEY_DOWN && keycode == target_keycode {
                let autorepeat =
                    unsafe { CGEventGetIntegerValueField(event, K_CG_KEYBOARD_EVENT_AUTOREPEAT) };
                if autorepeat == 0 && combo_modifiers_match(modifiers, flags) && !ctx.hotkey_active
                {
                    ctx.hotkey_active = true;
                    (ctx.callback)(HotkeySignal::Down);
                }
            } else if event_type == K_CG_EVENT_KEY_UP && keycode == target_keycode {
                if ctx.hotkey_active {
                    ctx.hotkey_active = false;
                    (ctx.callback)(HotkeySignal::Up);
                }
            }
        }
    }

    event
}

fn modifier_keycode(key: ModifierKey) -> i64 {
    match key {
        ModifierKey::RightOption => 61,
        ModifierKey::LeftOption => 58,
        ModifierKey::RightCommand => 54,
        ModifierKey::RightControl => 62,
        ModifierKey::LeftControl => 59,
        ModifierKey::Fn => 63,
    }
}

fn modifier_flag_mask(key: ModifierKey) -> u64 {
    match key {
        ModifierKey::RightOption | ModifierKey::LeftOption => K_CG_EVENT_FLAG_MASK_ALTERNATE,
        ModifierKey::RightCommand => K_CG_EVENT_FLAG_MASK_COMMAND,
        ModifierKey::RightControl | ModifierKey::LeftControl => K_CG_EVENT_FLAG_MASK_CONTROL,
        ModifierKey::Fn => K_CG_EVENT_FLAG_MASK_SECONDARY_FN,
    }
}

fn combo_modifiers_match(required: &[ComboModifier], flags: u64) -> bool {
    let want_cmd = required.contains(&ComboModifier::Command);
    let want_opt = required.contains(&ComboModifier::Option);
    let want_ctrl = required.contains(&ComboModifier::Control);
    let want_shift = required.contains(&ComboModifier::Shift);

    let has_cmd = (flags & K_CG_EVENT_FLAG_MASK_COMMAND) != 0;
    let has_opt = (flags & K_CG_EVENT_FLAG_MASK_ALTERNATE) != 0;
    let has_ctrl = (flags & K_CG_EVENT_FLAG_MASK_CONTROL) != 0;
    let has_shift = (flags & K_CG_EVENT_FLAG_MASK_SHIFT) != 0;

    want_cmd == has_cmd && want_opt == has_opt && want_ctrl == has_ctrl && want_shift == has_shift
}

fn dom_code_to_macos_keycode(code: &str) -> Option<i64> {
    match code {
        "KeyA" => Some(0),
        "KeyS" => Some(1),
        "KeyD" => Some(2),
        "KeyF" => Some(3),
        "KeyH" => Some(4),
        "KeyG" => Some(5),
        "KeyZ" => Some(6),
        "KeyX" => Some(7),
        "KeyC" => Some(8),
        "KeyV" => Some(9),
        "KeyB" => Some(11),
        "KeyQ" => Some(12),
        "KeyW" => Some(13),
        "KeyE" => Some(14),
        "KeyR" => Some(15),
        "KeyY" => Some(16),
        "KeyT" => Some(17),
        "Digit1" => Some(18),
        "Digit2" => Some(19),
        "Digit3" => Some(20),
        "Digit4" => Some(21),
        "Digit6" => Some(22),
        "Digit5" => Some(23),
        "Equal" => Some(24),
        "Digit9" => Some(25),
        "Digit7" => Some(26),
        "Minus" => Some(27),
        "Digit8" => Some(28),
        "Digit0" => Some(29),
        "BracketRight" => Some(30),
        "KeyO" => Some(31),
        "KeyU" => Some(32),
        "BracketLeft" => Some(33),
        "KeyI" => Some(34),
        "KeyP" => Some(35),
        "Enter" => Some(36),
        "KeyL" => Some(37),
        "KeyJ" => Some(38),
        "Quote" => Some(39),
        "KeyK" => Some(40),
        "Semicolon" => Some(41),
        "Backslash" => Some(42),
        "Comma" => Some(43),
        "Slash" => Some(44),
        "KeyN" => Some(45),
        "KeyM" => Some(46),
        "Period" => Some(47),
        "Tab" => Some(48),
        "Space" => Some(49),
        "Backquote" => Some(50),
        "Backspace" => Some(51),
        "F1" => Some(122),
        "F2" => Some(120),
        "F3" => Some(99),
        "F4" => Some(118),
        "F5" => Some(96),
        "F6" => Some(97),
        "F7" => Some(98),
        "F8" => Some(100),
        "F9" => Some(101),
        "F10" => Some(109),
        "F11" => Some(103),
        "F12" => Some(111),
        _ => None,
    }
}

pub fn post_cmd_v() -> Result<bool, DictationError> {
    if !unsafe { AXIsProcessTrusted() } {
        return Ok(false);
    }
    thread::sleep(Duration::from_millis(30));

    unsafe {
        let down = CGEventCreateKeyboardEvent(ptr::null_mut(), KEYCODE_V, true);
        let up = CGEventCreateKeyboardEvent(ptr::null_mut(), KEYCODE_V, false);
        if down.is_null() || up.is_null() {
            if !down.is_null() {
                CFRelease(down.cast());
            }
            if !up.is_null() {
                CFRelease(up.cast());
            }
            return Err(DictationError::Clipboard(
                "Failed to synthesize Cmd+V event".to_owned(),
            ));
        }
        CGEventSetFlags(down, K_CG_EVENT_FLAG_MASK_COMMAND);
        CGEventSetFlags(up, K_CG_EVENT_FLAG_MASK_COMMAND);
        CGEventPost(K_CG_HID_EVENT_TAP, down);
        CGEventPost(K_CG_HID_EVENT_TAP, up);
        CFRelease(down.cast());
        CFRelease(up.cast());
    }
    Ok(true)
}

pub fn check_permissions() -> PermissionsStatus {
    let microphone = check_microphone_permission();
    let accessibility = if unsafe { AXIsProcessTrusted() } {
        PermissionState::Granted
    } else {
        PermissionState::Denied
    };
    let input_monitoring = if unsafe { CGPreflightListenEventAccess() } {
        PermissionState::Granted
    } else {
        PermissionState::Denied
    };
    PermissionsStatus {
        supported: true,
        microphone,
        accessibility,
        input_monitoring,
    }
}

fn check_microphone_permission() -> PermissionState {
    let Some(cls) = AnyClass::get(c"AVCaptureDevice") else {
        return PermissionState::Unknown;
    };
    let media_type = NSString::from_str("soun");
    let status: isize = unsafe { msg_send![cls, authorizationStatusForMediaType: &*media_type] };
    match status {
        0 => PermissionState::NotDetermined,
        1 | 2 => PermissionState::Denied,
        3 => PermissionState::Granted,
        _ => PermissionState::Unknown,
    }
}

pub fn open_permission_settings(kind: PermissionKind) -> Result<(), DictationError> {
    let url = match kind {
        PermissionKind::Microphone => {
            "x-apple.systempreferences:com.apple.preference.security?Privacy_Microphone"
        }
        PermissionKind::Accessibility => {
            "x-apple.systempreferences:com.apple.preference.security?Privacy_Accessibility"
        }
        PermissionKind::InputMonitoring => {
            "x-apple.systempreferences:com.apple.preference.security?Privacy_ListenEvent"
        }
    };
    Command::new("open")
        .arg(url)
        .status()
        .map_err(|e| DictationError::Platform(format!("Failed to open System Settings: {e}")))?;
    Ok(())
}

pub fn configure_overlay_window(ns_window_ptr: *mut c_void) {
    if ns_window_ptr.is_null() {
        return;
    }
    let window = unsafe { &*ns_window_ptr.cast::<NSWindow>() };
    window.setStyleMask(NSWindowStyleMask::Borderless | NSWindowStyleMask::NonactivatingPanel);
    window.setLevel(NSStatusWindowLevel);
    window.setCollectionBehavior(
        NSWindowCollectionBehavior::CanJoinAllSpaces
            | NSWindowCollectionBehavior::FullScreenAuxiliary
            | NSWindowCollectionBehavior::Stationary
            | NSWindowCollectionBehavior::IgnoresCycle,
    );
    window.setHidesOnDeactivate(false);
    window.setOpaque(false);
    let clear: Retained<NSColor> = NSColor::clearColor();
    window.setBackgroundColor(Some(&clear));
    window.setHasShadow(false);
    window.setIgnoresMouseEvents(true);
}

pub fn show_overlay_window(ns_window_ptr: *mut c_void) {
    if ns_window_ptr.is_null() {
        return;
    }
    let window = unsafe { &*ns_window_ptr.cast::<NSWindow>() };
    if let Some(mtm) = MainThreadMarker::new() {
        let mouse = NSEvent::mouseLocation();
        let screens = NSScreen::screens(mtm);
        let target_screen = (0..screens.count())
            .map(|idx| screens.objectAtIndex(idx))
            .find(|screen| {
                let frame = screen.frame();
                mouse.x >= frame.origin.x
                    && mouse.x <= frame.origin.x + frame.size.width
                    && mouse.y >= frame.origin.y
                    && mouse.y <= frame.origin.y + frame.size.height
            })
            .or_else(|| NSScreen::mainScreen(mtm));

        if let Some(screen) = target_screen {
            let visible = screen.visibleFrame();
            let win_frame = window.frame();
            let x = visible.origin.x + (visible.size.width - win_frame.size.width) * 0.5;
            let y = visible.origin.y + 24.0;
            window.setFrameOrigin(NSPoint::new(x, y));
        }
    }
    window.orderFrontRegardless();
}

pub fn hide_overlay_window(ns_window_ptr: *mut c_void) {
    if ns_window_ptr.is_null() {
        return;
    }
    let window = unsafe { &*ns_window_ptr.cast::<NSWindow>() };
    window.orderOut(None);
}
