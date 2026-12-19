# Mango in the car: Apple CarPlay and Android Auto

Mango Mobile can show your persistent agents on a CarPlay or Android Auto screen. Both are opt-in at build time: a build without the flag is unchanged.

## What the car shows

- **Agents** tab, in three sections:
  - **Needs you**: an agent whose worker session is waiting (`Needs you · <the worker's status>`) or whose latest message is an open questionnaire (`Needs you · Question`).
  - **Pinned**: agents you pinned in the sidebar, in your pinned order.
  - **Recent**: every other agent, most recent activity first.
  - Subtitles: `Working · <worker status>`, `New reply · 9:12` (unseen reply) or `Idle`.
- **Channels** tab: your agent groups, with `Working · <members replying>`, `New message · 9:12` or the member count.
- There is no Schedules or Workflows tab. Scheduled tasks live per agent on the daemon and have no client store to read from (the standalone Scheduled tab was removed in PR 302).

Selecting an agent opens a detail screen with its status and latest reply (the reply loads when you open it). Actions:

- **Talk** starts Mango Voice Mode with that agent and shows a voice screen while the call is connecting or live. **End** (or Back on Android) hangs up. If the call does not connect within 15 seconds, the car gives up and hangs up.
- **Approve** and **Hold** (only for agents that need you) send `Approved from the car. Go ahead.` or `Hold from the car. Wait until I am back before you continue.` to the agent, queued or steered like a message typed on the phone. The app sends it only if the agent still needs you when the action runs, and only the last of several answers for the same agent. The car goes back to the list after the tap.

The flow is at most three screens deep on both systems: tabs, agent, voice.

## How it works

1. `apps/desktop/src/car` builds a typed snapshot from the live stores (places and worker sessions, agents, groups, pinned agents, seen/unseen activity, loaded chats, Voice Mode). It is written 400 ms after the last change, only when it changed, and only in the mobile app.
2. `tauri-plugin-mango-car` validates and normalizes it in Rust (`src/model.rs`: version, field names, list and text limits) and hands it to native code. The shared fixtures in `plugins/tauri-plugin-mango-car/fixtures` are checked by both the Rust and the TypeScript tests.
3. iOS writes `Application Support/MangoCar/car-snapshot.json` (deleted when the app starts) and notifies the CarPlay scene. Android keeps it in memory and notifies the open car screens. So a car that connects before the app has written a snapshot in this run shows "Open Mango on your phone", never an earlier run's data.
4. Car buttons append an action (`voice`, `endVoice`, `approve`, `hold`, `refresh`) to `car-actions.json` and wake the app. The app runs each action once and removes it. A `voice` action older than 15 seconds, or followed by an `endVoice` for the same agent, never runs. Any other action older than 2 minutes is dropped. Unreadable entries are removed.
5. When the build has no car support, the plugin answers `unavailable` and the app stops building snapshots.

## iOS: CarPlay

Mango uses the CarPlay **voice-based conversational app** category (iOS 26.4 and later) with the entitlement `com.apple.developer.carplay-voice-based-conversation`.

### Request the entitlement (once)

1. Sign in at https://developer.apple.com/carplay and request CarPlay access for the voice-based conversational category for `app.mango.ios` (team `JV42856K58`). Apple reviews the request.
2. After approval, enable the CarPlay capability on the `app.mango.ios` App ID in Certificates, Identifiers & Profiles and create new App Store and development provisioning profiles that include it.
3. Install those profiles on the build Mac.

### Build

```bash
IOS_CARPLAY=1 IOS_BUILD_NUMBER=<n> ASC_KEY_ID=... ASC_ISSUER_ID=... apps/desktop/scripts/ios-testflight
```

`IOS_CARPLAY=1` makes `scripts/ios_project.py carplay`:

- copy `src-tauri/ios/MangoCarPlay` (scene delegate, templates, audio session) and the shared `MangoNotificationService/AgentAvatarRenderer.swift` into the app target;
- add `UIApplicationSceneManifest` to the app's Info.plist, with `UIApplicationSupportsMultipleScenes` set to true as Apple requires for apps with both iOS and CarPlay scenes, the CarPlay scene (`CPTemplateApplicationScene`, `MangoCarPlaySceneDelegate`) and the phone window scene (`TaoSceneDelegate`);
- add the CarPlay entitlement.

With `IOS_CARPLAY` unset or `0` all three are removed again, and `ios-testflight` checks the built Info.plist matches the flag.

The scene manifest moves the phone app onto the UIKit scene lifecycle, which tao 0.38 supports. tao assigns its own scene delegate to every scene role, so the plugin swaps in the CarPlay delegate from the Info.plist for the CarPlay role only. Before shipping a build with `IOS_CARPLAY=1`, test on a device:

- phone launch, deep links and push;
- a silent widget-reload push while the app is in the background (on the scene lifecycle, tao starts the app only when the first window scene connects);
- iPad, where multiple scenes let people open a second Mango window.

Templates: `CPTabBarTemplate` (Agents and Channels `CPListTemplate`s) → `CPInformationTemplate` (agent or channel), with the `CPVoiceControlTemplate` presented modally during a call (End button on iOS 26.4+). The CarPlay scene opens the audio session (`playAndRecord`, `voiceChat`, ducking others) only for calls it started. It releases the session with `.notifyOthersOnDeactivation` when the call ends, retrying for a few seconds while the web view still holds the microphone, so the car's audio comes back.

Try it in the CarPlay Simulator (Xcode, I/O, External Displays, CarPlay) with a development build signed with the CarPlay profile.

## Android: Android Auto

Mango uses the Android for Cars App Library `androidx.car.app:app` and `app-projected` 1.8.0, category `androidx.car.app.category.MESSAGING`, minimum Car API level 7.

### Build

```bash
ANDROID_AUTO=1 apps/desktop/scripts/android-build            # signed release APK
ANDROID_AUTO=1 apps/desktop/scripts/android-build --debug    # debug APK, any host allowed
```

`ANDROID_AUTO=1` makes `scripts/android_project.py auto` copy `src-tauri/android-auto` (`MangoCarAppService`, `MangoCarSession`, screens, `automotive_app_desc.xml`, tab icons) into `gen/android`, declare the service with the `CarAppService` intent filter and the messaging category, add the `com.google.android.gms.car.application` and `androidx.car.app.minCarApiLevel` metadata, and add the Car App Library dependencies. Without the flag all of it is removed again.

Screens: `TabTemplate` (Agents and Channels `ListTemplate`s) → `PaneTemplate` (agent or channel) → `MessageTemplate` (voice). Release builds accept only the hosts in the library's `hosts_allowlist_sample`; debug builds accept every host.

### Test with the Desktop Head Unit

1. Install **Android Auto Desktop Head Unit Emulator** with the SDK Manager (`$ANDROID_HOME/extras/google/auto`).
2. On the phone: install the debug APK, open Android Auto settings, tap the version 10 times to enable developer mode, then choose **Start head unit server**.
3. `adb forward tcp:5277 tcp:5277` and run `$ANDROID_HOME/extras/google/auto/desktop-head-unit`.
4. Open Mango from the DHU launcher. On Linux the DHU needs glibc 2.32+ and `libc++1`/`libc++abi1`.

Templated messaging apps are in beta on Google Play: they can ship only on internal and closed testing tracks until Google opens production.

## Voice limits

- Voice runs in the phone app's Voice Mode (Gemini Live through the daemon). The car screens only start and end it and follow its state; there is no separate car voice protocol.
- The phone app must be running with its web view alive. If iOS or Android suspended the app, a queued action runs when Mango comes back within its time limit (15 seconds for Talk, 2 minutes otherwise). When CarPlay or Android Auto starts Mango without its phone screen, the web view may not run until Mango is opened on the phone once, and the car shows "Open Mango on your phone". This needs a device test.
- The microphone and speaker route follow the phone's audio route. On Android Auto the car's microphone is used only when the phone routes call audio to the car.
