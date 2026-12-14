const COMMANDS: &[&str] = &[
    "sync_widgets",
    "pending_actions",
    "ack_pending_actions",
    "register_listener",
    "remove_listener",
];

fn main() {
    tauri_plugin::Builder::new(COMMANDS).ios_path("ios").build();
}
