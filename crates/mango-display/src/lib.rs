#[cfg(any(target_os = "linux", target_os = "macos"))]
mod action;
#[cfg(target_os = "linux")]
mod apps;
#[cfg(any(target_os = "linux", target_os = "macos"))]
mod browser;
#[cfg(any(target_os = "linux", target_os = "macos"))]
mod cdp;
#[cfg(target_os = "linux")]
mod chrome;
#[cfg(any(target_os = "linux", target_os = "macos"))]
mod control;
#[cfg(target_os = "linux")]
mod doctor;
pub mod family;
#[cfg(any(target_os = "linux", target_os = "macos"))]
mod files;
#[cfg(any(target_os = "linux", target_os = "macos"))]
mod flv;
#[cfg(target_os = "macos")]
mod headless;
#[cfg(target_os = "linux")]
mod input;
#[cfg(any(target_os = "linux", target_os = "macos"))]
mod keys;
#[cfg(any(target_os = "linux", target_os = "macos"))]
mod page_input;
#[cfg(any(target_os = "linux", target_os = "macos"))]
mod service;
#[cfg(any(target_os = "linux", target_os = "macos"))]
mod shot;
#[cfg(any(target_os = "linux", target_os = "macos"))]
mod state;
#[cfg(target_os = "linux")]
mod systemd;
#[cfg(any(target_os = "linux", target_os = "macos"))]
mod timeline;
#[cfg(any(target_os = "linux", target_os = "macos"))]
mod tools;
#[cfg(any(target_os = "linux", target_os = "macos"))]
mod video;
#[cfg(target_os = "linux")]
mod ws;
#[cfg(target_os = "linux")]
mod x11;
#[cfg(target_os = "linux")]
mod x11_stack;
#[cfg(target_os = "linux")]
mod xauth;
#[cfg(target_os = "linux")]
mod xvfb;

#[cfg(target_os = "macos")]
use headless as stack;
#[cfg(target_os = "linux")]
use x11_stack as stack;

#[cfg(any(target_os = "linux", target_os = "macos"))]
pub use browser::Look;
#[cfg(any(target_os = "linux", target_os = "macos"))]
pub use service::{DisplayService, LoginPath};
#[cfg(any(target_os = "linux", target_os = "macos"))]
pub use shot::Shot;
