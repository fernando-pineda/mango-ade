const COMMANDS: &[&str] = &[
    "register_remote_notifications",
    "get_push_token",
    "get_initial_push_notification",
    "register_listener",
    "remove_listener",
];

fn main() {
    tauri_plugin::Builder::new(COMMANDS)
        .ios_path("ios")
        .build();
}