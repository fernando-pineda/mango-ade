#![cfg(target_os = "linux")]

use std::process::Stdio;
use std::time::Duration;

use mango_computer_use::driver::{DesktopDriver, DriverEvent, ExecAction};
use mango_computer_use::geometry::Point;
use mango_computer_use::linux::X11Driver;
use tokio::process::{Child, Command};

fn available(program: &str) -> bool {
    std::env::var_os("PATH")
        .is_some_and(|paths| std::env::split_paths(&paths).any(|dir| dir.join(program).is_file()))
}

async fn xvfb() -> Option<(Child, String)> {
    if !["Xvfb", "xdotool", "import", "xterm"]
        .iter()
        .all(|program| available(program))
    {
        eprintln!("skipping: Xvfb, xdotool, xterm and ImageMagick import are needed");
        return None;
    }
    let number = 140 + std::process::id() % 400;
    let display = format!(":{number}");
    let child = Command::new("Xvfb")
        .args([
            display.as_str(),
            "-screen",
            "0",
            "1280x720x24",
            "-nolisten",
            "tcp",
        ])
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .kill_on_drop(true)
        .spawn()
        .ok()?;
    let socket = format!("/tmp/.X11-unix/X{number}");
    for _ in 0..100 {
        if std::path::Path::new(&socket).exists() {
            return Some((child, display));
        }
        tokio::time::sleep(Duration::from_millis(50)).await;
    }
    None
}

async fn pointer(display: &str) -> String {
    let output = Command::new("xdotool")
        .arg("getmouselocation")
        .env("DISPLAY", display)
        .output()
        .await
        .unwrap();
    String::from_utf8_lossy(&output.stdout).into_owned()
}

#[tokio::test(flavor = "multi_thread")]
async fn x11_driver_captures_acts_and_detects_mouse_takeover() {
    let Some((_server, display)) = xvfb().await else {
        return;
    };
    let _window = Command::new("xterm")
        .args(["-geometry", "80x24+0+0"])
        .env("DISPLAY", &display)
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .kill_on_drop(true)
        .spawn()
        .unwrap();
    let driver = X11Driver::new(display.clone());
    for _ in 0..100 {
        let shown = Command::new("xdotool")
            .args(["search", "--onlyvisible", "--class", "xterm"])
            .env("DISPLAY", &display)
            .stdout(Stdio::null())
            .status()
            .await
            .is_ok_and(|status| status.success());
        if shown {
            break;
        }
        tokio::time::sleep(Duration::from_millis(50)).await;
    }
    let geometry = driver.display().await.unwrap();
    assert_eq!((geometry.width, geometry.height), (1280.0, 720.0));
    let frame = driver.frame().await.unwrap();
    assert_eq!((frame.width, frame.height), (1280, 720));
    driver
        .execute(&ExecAction::Move {
            at: Point { x: 321.0, y: 123.0 },
        })
        .await
        .unwrap();
    let location = pointer(&display).await;
    assert!(location.starts_with("x:321 y:123 "), "{location}");
    let mut events = driver.subscribe();
    driver.set_agent_active(true).await.unwrap();
    Command::new("xdotool")
        .args(["mousemove", "900", "600"])
        .env("DISPLAY", &display)
        .status()
        .await
        .unwrap();
    let event = tokio::time::timeout(Duration::from_secs(3), events.recv())
        .await
        .expect("takeover detected")
        .unwrap();
    assert_eq!(
        event,
        DriverEvent::UserInput {
            at: Point { x: 900.0, y: 600.0 }
        }
    );
    driver.set_agent_active(false).await.unwrap();
}
