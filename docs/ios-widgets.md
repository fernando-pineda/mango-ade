# Mango Home Screen widgets on iPhone and iPad

Agents build native Home Screen widgets for the owner. A widget is a declarative JSON spec stored by the daemon (`crates/mango-widgets`, protocol family 13). The same spec renders in three places:

- the daemon validates it and runs its actions (`crates/mango-widgets/src/schema.rs`, `eval.rs`);
- the desktop and mobile app draw it live in chat (`render_ui` kind `widget`) and in Apps > Widgets (`apps/desktop/src/widgets`);
- the WidgetKit extension draws it with SwiftUI on the Home Screen (`apps/desktop/src-tauri/ios/MangoWidgets`).

The three evaluators share the cases in `crates/mango-widgets/fixtures/eval-cases.json`, and the example widgets in `crates/mango-widgets/fixtures/examples.json` must stay valid.

## How a widget reaches the Home Screen

1. An agent calls `widget_create` (or `widget_update`, `widget_set_data`) and shows it with `render_ui` kind `widget`.
2. The iOS app watches the Host's widgets and writes `widgets-snapshot.json` into the App Group `group.app.mango.ios` (plugin `tauri-plugin-mango-widgets`, `syncWidgets`), then reloads every widget timeline.
3. On the Home Screen: touch and hold, Edit, Add Widget, Mango, Widgets (Small, Medium or Large). Then touch and hold the widget, Edit Widget, and pick one of the agent's widgets (`SelectMangoWidgetIntent`).

Buttons and toggles run as App Intents inside the extension (iOS 17+): `increment`, `set_state` and `toggle_state` change the snapshot right away and append the action (with an id) to `pending-actions.json`; `refresh` is queued the same way. The app replays pending actions on the daemon one drain at a time when it starts, comes back to the foreground, reconnects or gets a reload push, and removes each action only after the daemon applied it (failed ones retry for a day). The app writes only the machines whose widgets loaded, keeps the Home Screen copies of the others, and waits while taps for a machine are still pending, so a sync never reverts a tap. `open_url`, `open_bot` and `open_app` open `mango://` links (`mango://open?url=`, `mango://bot/<place>/<bot>?prompt=&send=1`, `mango://app/<place>/<slug>`, `mango://widget/<place>/<slug>`), which the app routes to the browser, the agent chat, the Mango App or the Widgets gallery. A link from outside Mango only drafts the prompt: `send=1` sends it only when the link carries this device's widget token, which the app writes into the App Group snapshot for the extension. A widget's `url` sets where tapping the widget goes (default: its page in the Widgets gallery).

## Keeping widgets fresh

- Agents call `widget_set_data`, for example from a scheduled task.
- A widget `source` refreshes `data` in the daemon every `interval_secs` (at least 60): `app_backend` calls a Mango App's Rust backend, `http` fetches JSON. Optional `vault_headers` read Mango Vault entries; they need an `https://` URL (or a loopback host), redirects are followed only on the same origin, and only the owner and agents may attach them (terminal sessions may not), matching who may reveal vault secrets. A refresh that brings the same data does not bump the revision or send a push.
- When widgets change and APNs is configured (`[push.apns]`), the daemon sends a silent push (`apns-push-type: background`, priority 5, `content-available: 1`, `mango_widget_reload`), at most once every 10 minutes with the latest change coalesced. The app wakes, refreshes the snapshot and reloads the timelines. iOS decides when a silent push is delivered, and never wakes an app the owner force-quit, so the snapshot also refreshes whenever the app opens.
- Timers (`timer` nodes) tick on the Home Screen without any refresh.

## Signing and the build flag

Widgets need an App Group and a second App ID, so the extension is opt-in like the Notification Service Extension. Builds without the flag keep working with the current single profile.

Apple Developer Portal (Team `JV42856K58`):

1. Identifiers > App Groups: register `group.app.mango.ios`.
2. Identifiers > App IDs: edit `app.mango.ios`, enable App Groups and select `group.app.mango.ios`.
3. Identifiers > App IDs: register `app.mango.ios.Widgets` (App Extension), enable App Groups and select `group.app.mango.ios`.
4. Profiles: regenerate the App Store profile of `app.mango.ios` and create one for `app.mango.ios.Widgets`. Install both where the archive is signed.

Build:

```sh
IOS_WIDGETS=1 pnpm --dir apps/desktop ios:testflight
```

With `IOS_WIDGETS=1` the script copies `src-tauri/ios/MangoWidgets` into `gen/apple`, adds the `MangoWidgets` app-extension target (iOS 17.0, `app.mango.ios.Widgets`, `MangoWidgets/MangoWidgets.entitlements`) embedded in `mango-desktop_iOS`, adds the App Group entitlement to the app, runs `xcodegen` and checks that the archive contains `PlugIns/MangoWidgets.appex`. `IOS_NOTIFICATION_SERVICE=1` and `IOS_WIDGETS=1` can be combined. The patching lives in `apps/desktop/scripts/ios_project.py`; `python3 -m unittest ios_project_test` in `apps/desktop/scripts` checks both flag states.

Without `IOS_WIDGETS=1` the app still syncs nothing (the App Group is missing, so `syncWidgets` reports it) and everything else keeps working: chat previews, the Widgets gallery and the desktop app do not depend on the extension.
