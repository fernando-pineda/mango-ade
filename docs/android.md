# Mango on Android phones and tablets

Mango for Android is the same Tauri 2 client as Mango for iOS (`apps/desktop`). It runs the remote-only mobile client: it connects to your Hosts over Tailscale and never starts a local daemon. Install the Tailscale app on the device and sign in to the same tailnet as your Host.

## Layouts

- Phone (narrower than 768 px, or shorter than 480 px): the touch-first drawer and full-screen views from iOS. Swipe from the left edge or tap the drawer button to navigate.
- Tablet (768 px wide and 480 px tall or more, portrait or landscape): a persistent sidebar rail (Agents, Tasks, Apps, Design, Vault, Settings, Machines) beside the active pane. The drawer button collapses and expands the rail. Tasks shows the multi-column Kanban board (drag cards with a mouse, trackpad or stylus; on touch, scroll and use the card menu to move a task), and chat, Settings and Vault keep a readable column width.

The layout follows the window size live (`apps/desktop/src/mobile/mobile-layout.ts`), so rotation, split screen, free-form windows and foldables switch between the two without restarting. The activity handles `orientation`, `screenSize`, `smallestScreenSize`, `screenLayout`, keyboard, navigation and density changes itself, so the WebView and open sessions survive them.

The Android back button or gesture closes the topmost dialog, menu or the drawer first, then goes back in WebView history, and only then leaves Mango (`apps/desktop/src/mobile/mobile-back.ts`). The activity draws edge to edge and pads the WebView by the system bar, display cutout and keyboard insets, so the composer stays above the keyboard.

## What works on Android

| Feature | Android | Notes |
| --- | --- | --- |
| Agents, chat, terminals, Tasks, Apps, Design, Vault, Settings | Yes | Same remote client as iOS. |
| Open a file from a Host | Yes | `tauri-plugin-mango-open` shares it through a `FileProvider` with an `ACTION_VIEW` chooser. |
| Export Design frames as PNG | Yes | Frames are written to the app cache (replacing the previous export) and shared with `ACTION_SEND` / `ACTION_SEND_MULTIPLE`. |
| Attachments | Yes | Files under the attachment limit upload as they are. On-device video compression is iOS-only, so a larger video is refused with a message instead of being compressed. |
| Local notifications | Yes | `tauri-plugin-notification`; Android 13+ asks for the notification permission. |
| Push notifications (APNs) | No | iOS-only. The push plugin returns no token on Android and the app skips registration. |
| Home Screen widgets | No | iOS WidgetKit only. Widgets stay live in Apps > Widgets. |
| `mango://` links | No | Only iOS widgets produce them, so Android registers no deep-link intent filter. |
| In-app updates | No | Install a newer APK. |

## Prerequisites

- Android SDK with platforms 36 and 37, build-tools 35 or newer, platform-tools and NDK 27 (`ANDROID_HOME`, `NDK_HOME`; the build script picks the newest NDK under `$ANDROID_HOME/ndk` when `NDK_HOME` is unset).
- JDK 21 (`java`, `keytool`).
- Rust targets: `rustup target add aarch64-linux-android` (add `x86_64-linux-android` for the emulator).
- `pnpm --dir apps/desktop install --frozen-lockfile`.

## Build an APK

```sh
pnpm --dir apps/desktop android:build --out ~/mango-apk
```

`apps/desktop/scripts/android-build`:

1. Generates `src-tauri/gen/android` with `tauri android init` when it is missing. `gen/` is not committed, like `gen/apple`.
2. Applies the checked-in overlay with `scripts/android_project.py overlay`: `src-tauri/android/` (edge-to-edge `MainActivity` with inset padding, dark and light window themes) and the adaptive launcher icons in `src-tauri/icons/android/`, narrows the stock Tauri `FileProvider` to `cache/opened/`, then patches `AndroidManifest.xml` (phones and tablets in `supports-screens`, `resizeableActivity`, `configChanges`, `adjustResize`, `ACCESS_NETWORK_STATE`, predictive back).
3. Runs `tauri android build --apk` for `ANDROID_TARGETS` (default `aarch64`; for example `ANDROID_TARGETS="aarch64 x86_64"`).
4. Aligns and signs the release APK with `apksigner`, then checks the package id, `arm64-v8a` native code, `lib/arm64-v8a/libmango_desktop.so` and the bundled `assets/tauri.conf.json`, and prints `minSdkVersion`, `targetSdkVersion` and screen support.
5. Copies the APK to `--out` as `Mango-<version>-android-release.apk` when given.

`--debug` builds a debug APK signed with the Android debug key instead. `--prepare-only` (also `pnpm --dir apps/desktop android:init`) stops after step 2, for `pnpm --dir apps/desktop android:dev` or Android Studio.

## Signing

The release APK is signed with `ANDROID_KEYSTORE` (default `~/.config/mango/android/mango-release.jks`), key alias `ANDROID_KEY_ALIAS` (default `mango`) and the password in `ANDROID_KEYSTORE_PASSWORD_FILE` (default: the keystore path plus `.password`). When neither `ANDROID_KEYSTORE` nor `ANDROID_KEYSTORE_PASSWORD_FILE` is set and the default keystore does not exist, the script creates it with a random password, readable only by you. A keystore given through those variables must already exist. Keep that keystore: Android installs an update only when it is signed with the same key. Never commit it.

For Google Play, upload an Android App Bundle signed with your upload key instead (`pnpm --dir apps/desktop tauri android build --aab`) and let Play App Signing hold the app signing key.

## Install

```sh
adb install -r ~/mango-apk/Mango-2.7.0-android-release.apk
```

Or copy the APK to the device and open it (allow installs from that app once). Identifier `app.mango.android`, minimum Android 8.0 (API 26), target API 37.
