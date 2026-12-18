# Mango Push Relay

`mango-push-relay` is a small stateless HTTP service that holds the Apple APNs key for `app.mango.ios` and forwards notifications for daemons that do not have it. Every Mango user's daemon can then send lock-screen and background notifications to the iOS app without an Apple `.p8` key on their machine.

The relay reuses `mango-push`'s APNs client (JWT signing, HTTP/2, topic and push-type headers), stores nothing, and never logs notification text or full device tokens.

## How a daemon chooses where to send

1. `[push.apns]` in `~/.config/mango/config.toml` (or the `MANGO_APNS_*` variables): direct APNs, as before.
2. Otherwise the push relay: `MANGO_PUSH_RELAY_URL`, then `[push.relay]`, then the URL compiled into the build.
3. Otherwise push delivery is off and the daemon logs `push: no [push.apns] key or push relay configured; push delivery disabled`.

```toml
[push.relay]
url = "https://push.example.com"
token = "<relay token>"
```

| Variable | Meaning |
| --- | --- |
| `MANGO_PUSH_RELAY_URL` | Relay base URL (`https`; plain `http` only for `localhost`/loopback) |
| `MANGO_PUSH_RELAY_TOKEN` | Bearer token sent to the relay |

Official builds can point at a hosted relay with zero configuration: build the daemon with `MANGO_DEFAULT_PUSH_RELAY_URL` (and optionally `MANGO_DEFAULT_PUSH_RELAY_TOKEN`) set in the build environment. The built-in token is only sent to the built-in URL, never to a relay the user configured. The release workflow reads both from the repository secrets of the same names and unsets the empty ones before `cargo build`, so forks build without a built-in relay.

A `410` answer from the relay (APNs `Unregistered`, `BadDeviceToken` or `410 Gone`) prunes the device token from `push.sqlite3` exactly like direct APNs. `PushResponse::Status { configured }` is `true` when either path is active.

## API

`GET /health` returns `200 {"ok": true, "apns": true}`.

`POST /v1/push` with `Authorization: Bearer <token>`:

```json
{
  "token": "<hex APNs device token>",
  "environment": "production",
  "push_type": "alert",
  "payload": { "aps": { "alert": { "title": "Agent", "body": "Done" } } }
}
```

| Status | Body | When |
| --- | --- | --- |
| `200` | `{"status":"delivered"}` | APNs accepted the notification |
| `400` | `{"status":"rejected","reason":...}` | Malformed request, invalid device token, payload not an object with `aps`, or payload over 4096 bytes |
| `401` | `{"status":"unauthorized"}` | Missing or wrong bearer token |
| `410` | `{"status":"invalid_token","reason":...}` | APNs refused the device token; the daemon prunes it |
| `429` | `{"status":"rate_limited"}` + `Retry-After` | More than 30 pushes per minute for one device token, or 120 requests per minute from one address |
| `502` | `{"status":"rejected"|"failed","reason":...}` | APNs refused the push for another reason, or could not be reached |

## Security model

- The APNs topic is fixed by the relay's own configuration (`MANGO_APNS_TOPIC`, default `app.mango.ios`). A `topic` sent by a client is ignored, so the relay can only reach devices of the Mango app.
- The relay refuses to start without `MANGO_PUSH_RELAY_TOKEN` unless `MANGO_PUSH_RELAY_ALLOW_UNAUTHENTICATED=1` is set (local testing only).
- A token compiled into public builds can be extracted from the binary. Treat it as a speed bump, not a secret: the topic lock, payload validation and per-device and per-address rate limits are what bound abuse. Rotate the token by redeploying the relay and shipping a build with the new value.
- Payloads must be JSON objects with an `aps` object and at most 4096 bytes (Apple's limit). Device tokens are validated with `mango-push`'s `normalize_token`.
- Logs carry the outcome and the first 8 characters of the device token only.

## Running it

Relay settings:

| Variable | Default | Meaning |
| --- | --- | --- |
| `MANGO_APNS_KEY_PATH` | required | Path to the `.p8` key |
| `MANGO_APNS_KEY_ID` | required | Key ID (`793N6Y6H5U` for the Mango key) |
| `MANGO_APNS_TEAM_ID` | required | Team ID (`JV42856K58`) |
| `MANGO_APNS_TOPIC` | `app.mango.ios` | Locked APNs topic |
| `MANGO_PUSH_RELAY_TOKEN` | required | Bearer token clients must send |
| `MANGO_PUSH_RELAY_LISTEN` | `0.0.0.0:$PORT` | Listen address |
| `PORT` | `8080` | Port when `MANGO_PUSH_RELAY_LISTEN` is unset (Render and Fly set it) |
| `MANGO_PUSH_RELAY_TRUST_PROXY` | off | `1` to rate-limit by the last `X-Forwarded-For` address, the one your proxy appended (only behind a proxy you control) |
| `MANGO_PUSH_RELAY_ALLOW_UNAUTHENTICATED` | off | `1` to start without a token (local testing only) |

Locally:

```bash
MANGO_APNS_KEY_PATH=~/.config/mango/apns/AuthKey_793N6Y6H5U.p8 \
MANGO_APNS_KEY_ID=793N6Y6H5U MANGO_APNS_TEAM_ID=JV42856K58 \
MANGO_PUSH_RELAY_TOKEN="$(openssl rand -hex 32)" \
cargo run --release -p mango-push-relay
```

### Docker (VPS)

```bash
docker build -f crates/mango-push-relay/Dockerfile -t mango-push-relay .
docker run -d --name mango-push-relay --restart unless-stopped --user "$(id -u):$(id -g)" \
  -p 127.0.0.1:8787:8080 \
  -v ~/.config/mango/apns/AuthKey_793N6Y6H5U.p8:/run/secrets/apns.p8:ro \
  --env-file ~/.config/mango/push-relay.env \
  -e MANGO_APNS_KEY_PATH=/run/secrets/apns.p8 \
  -e MANGO_APNS_KEY_ID=793N6Y6H5U -e MANGO_APNS_TEAM_ID=JV42856K58 \
  -e MANGO_PUSH_RELAY_TRUST_PROXY=1 \
  mango-push-relay
```

`push-relay.env` (mode `0600`) holds `MANGO_PUSH_RELAY_TOKEN=<token>`, unquoted: Docker reads env-file values literally. `--user` runs the relay as the key's owner, so the `.p8` key can stay `0600`.

Put it behind a TLS reverse proxy (Caddy, nginx) that sets `X-Forwarded-For`; daemons refuse plain `http` relays outside loopback.

With Tailscale Funnel, mount it under a path on port 443 next to existing routes:

```bash
sudo tailscale funnel --bg --set-path /mango-push http://127.0.0.1:8787
```

Funnel strips the `/mango-push` prefix and replaces any client `X-Forwarded-For` with the real client address, so `MANGO_PUSH_RELAY_TRUST_PROXY=1` is safe as long as the relay port stays bound to loopback. The relay URL is then `https://<machine>.<tailnet>.ts.net/mango-push`.

### Render

Create a Web Service from the repository with the Docker runtime, Dockerfile path `crates/mango-push-relay/Dockerfile` and build context `.`. Add the `.p8` key as a Secret File (it is mounted under `/etc/secrets/`), set `MANGO_APNS_KEY_PATH=/etc/secrets/AuthKey_793N6Y6H5U.p8`, the key and team IDs, `MANGO_PUSH_RELAY_TOKEN` and `MANGO_PUSH_RELAY_TRUST_PROXY=1`. Use `/health` as the health check path.

### Fly.io

```bash
fly launch --no-deploy --dockerfile crates/mango-push-relay/Dockerfile
fly secrets set MANGO_PUSH_RELAY_TOKEN=<token> MANGO_APNS_KEY_ID=793N6Y6H5U MANGO_APNS_TEAM_ID=JV42856K58 \
  MANGO_APNS_KEY_PEM="$(base64 -w0 ~/.config/mango/apns/AuthKey_793N6Y6H5U.p8)"
```

Fly writes a `[[files]]` secret to disk after decoding it from base64. In `fly.toml`, mount it and point the relay at it:

```toml
[env]
  MANGO_APNS_KEY_PATH = "/run/secrets/apns.p8"
  MANGO_PUSH_RELAY_TRUST_PROXY = "1"

[[files]]
  guest_path = "/run/secrets/apns.p8"
  secret_name = "MANGO_APNS_KEY_PEM"

[[http_service.checks]]
  path = "/health"
```

Then `fly deploy`. Never commit the `.p8` key or the relay token.
