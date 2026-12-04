# iOS Push Notifications (APNs)

The Mango daemon can deliver Apple Push Notification service (APNs) alerts over HTTP/2 so the iOS app receives notifications even when backgrounded or closed.

Push notifications are sent for:
- Main agent sessions (`parent == None`) transitioning to `Waiting` or `Done` (skipped when actively viewed on mobile).
- Bot replies to the owner: completion or failure of a turn that answers an owner message, and incoming bot calls. Worker reports (`mango report`), waiting-worker alerts, peer-bot messages and the bot turns they trigger never notify.

If APNs is not configured, the daemon still accepts device registrations over `FamilyId::PUSH` (`FamilyId(8)`) and reports `configured: false`.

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