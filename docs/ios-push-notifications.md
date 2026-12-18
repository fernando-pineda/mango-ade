# iOS Push Notifications (APNs)

The Mango daemon can deliver Apple Push Notification service (APNs) alerts over HTTP/2 so the iOS app receives notifications even when backgrounded or closed.

Push notifications are sent only when a persistent agent finishes a turn and answers the owner:
- A turn that answers an owner message (completion or failure).
- A turn that wakes up on a worker report (`mango report`) or a scheduled task and ends with a non-empty reply to the owner.

A waiting-worker alert counts as a worker report: the agent's reply to it notifies, the alert itself never does. Terminal sessions and workers never notify when they wait or finish. Peer-agent messages and the turns they trigger, stopped or discarded turns, and turns without a reply never notify. The desktop and mobile app toasts and OS notifications come from the same daemon decision.

Each alert is titled with the agent's name. Bot alerts also carry `bot_name`, `place`, `bot` and `avatar` (`{ shape, color, eyes }`) next to `aps`, with `mutable-content: 1`, so the Notification Service Extension can draw the agent's paper avatar.

The daemon delivers directly to APNs when it has the Apple key (`[push.apns]`, below), and otherwise through a [Mango Push Relay](push-relay.md) (`[push.relay]`, `MANGO_PUSH_RELAY_URL` or the relay compiled into official builds), so users without the `.p8` key still get notifications. If neither is configured, the daemon still accepts device registrations over `FamilyId::PUSH` (`FamilyId(8)`) and reports `configured: false`.

## 1. Enable Push Notifications on `app.mango.ios`

1. Open [Apple Developer — Identifiers](https://developer.apple.com/account/resources/identifiers/list) and select the App ID `app.mango.ios`.
2. Enable the **Push Notifications** capability and save.
3. In Xcode (or your signing profile), ensure the `aps-environment` entitlement is included in the iOS app provisioning profile (`development` for debug/Xcode builds, `production` for TestFlight and App Store builds).

## 2. Create an APNs Auth Key (`.p8`)

1. Open [Apple Developer — Keys](https://developer.apple.com/account/resources/authkeys/list) and click **+**.
2. Enter a name (for example, `Mango APNs`) and check **Apple Push Notifications service (APNs)**.
3. Click **Continue** → **Register**, then download the `.p8` file (Apple only allows downloading it once).
4. Record:
   - **Key ID** (10-character ID shown on the key page and in `AuthKey_<KEY_ID>.p8`)
   - **Team ID** (10-character ID shown in [Membership details](https://developer.apple.com/account#MembershipDetailsCard))
5. Copy the key to the machine running `mango daemon` and restrict its permissions:

```bash
mkdir -p ~/.config/mango
mv ~/Downloads/AuthKey_ABC123DEFG.p8 ~/.config/mango/
chmod 600 ~/.config/mango/AuthKey_ABC123DEFG.p8
```

## 3. Configure the Daemon

Add a `[push.apns]` section to `~/.config/mango/config.toml`:

```toml
[push.apns]
key_path = "~/.config/mango/AuthKey_ABC123DEFG.p8"
key_id = "ABC123DEFG"
team_id = "TEAM123456"
topic = "app.mango.ios" # optional, defaults to "app.mango.ios"
```

Restart `mango daemon` after saving the configuration. Registered iOS device tokens are stored in `push.sqlite3` inside the daemon state directory and automatically pruned when APNs responds with `410 Gone` or `400 BadDeviceToken`/`Unregistered`.

### Environment Variable Overrides

Any field can be overridden via environment variables (useful for deployments or local testing):

| Variable | Overrides |
| --- | --- |
| `MANGO_APNS_KEY_PATH` | `key_path` |
| `MANGO_APNS_KEY_ID` | `key_id` |
| `MANGO_APNS_TEAM_ID` | `team_id` |
| `MANGO_APNS_TOPIC` | `topic` |
| `MANGO_APNS_ENDPOINT` | Base APNs URL (testing only) |

## 4. Without the Apple key: push relay

Only the holder of the APNs key can sign notifications for `app.mango.ios`. Other machines send through a relay instead:

```toml
[push.relay]
url = "https://push.example.com"
token = "<relay token>"
```

When both `[push.apns]` and a relay are configured, direct APNs wins. See [push-relay.md](push-relay.md) for the relay API, its security model and how to deploy it.

## 5. Agent avatar and name on the phone (Notification Service Extension)

`apps/desktop/src-tauri/ios/MangoNotificationService` is a Notification Service Extension. For a bot alert it renders the agent's paper avatar (`AgentAvatarRenderer.swift`, the same silhouette and color as the app, with the finished expression) and turns the alert into a Communication Notification (`INSendMessageIntent` with the agent as sender), so iOS shows the agent's avatar and name instead of the Mango icon. If iOS rejects the intent, it attaches the avatar as a thumbnail instead.

The extension is off by default, so TestFlight builds signed with the single `app.mango.ios` profile keep working. Turn it on only after these Apple Developer Portal steps:

1. In [Identifiers](https://developer.apple.com/account/resources/identifiers/list), open `app.mango.ios` and enable **Communication Notifications**.
2. Register a new App ID `app.mango.ios.NotificationService` for the extension.
3. Create App Store distribution profiles for both App IDs (the `app.mango.ios` profile must be regenerated after step 1 so it carries `com.apple.developer.usernotifications.communication`).
4. Build with `IOS_NOTIFICATION_SERVICE=1 pnpm --dir apps/desktop ios:testflight`. The script copies the extension into `gen/apple`, adds the `MangoNotificationService` target to `project.yml`, embeds it in the app, regenerates the Xcode project with `xcodegen`, adds the communication entitlement to the app and checks that the archive contains `PlugIns/MangoNotificationService.appex`. A later build without the variable removes the target and the entitlement again.
5. When signing outside Xcode, sign `Payload/Mango.app/PlugIns/MangoNotificationService.appex` with the extension profile before signing the app.

Without the extension, alerts still show the agent's name as the title, with the Mango icon.
