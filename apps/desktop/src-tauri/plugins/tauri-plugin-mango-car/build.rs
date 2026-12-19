const COMMANDS: &[&str] = &[
    "sync_car",
    "pending_car_actions",
    "ack_car_actions",
    "register_listener",
    "remove_listener",
];

fn main() {
    tauri_plugin::Builder::new(COMMANDS)
        .android_path("android")
        .ios_path("ios")
        .build();
}
