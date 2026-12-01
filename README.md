```text
               ▄███████
        ▄▄▄▄▄ ▀██████▀
     ▄██▀██████▄
   ▄█▀ ▄█████████▄
   ██ ████████████▄
   █  █████████████       mango-tools 0.3.2
   ████████████████       skills, rules and hooks for coding agents
   ███████████████▀       github.com/fernando-pineda/mango-ade
   ██████████████▀
  ▄█████████████
 █████████████▀
 ▀▀███████▀▀
```

# Mango ADE

Mango is a native Agentic Development Environment built with Tauri 2 and Rust for running, supervising, and coordinating coding agents across a macOS desktop, a Linux VPS over Tailscale QUIC, and a native iOS companion app.

## What Mango Includes

- **Warm instant-switch terminals**: xterm.js panes backed by persistent PTY session holders that survive app restarts, network drops, and host reconnects.
- **Agent tree sidebar**: Parent/child session hierarchy across local macOS and remote Linux hosts with live `working`, `waiting`, and `done` status indicators, activity timestamps, and host CPU/RAM/disk metrics.
- **Per-agent isolated Browser & Computer Use display**: Dedicated Xvfb + Chromium + xdotool display per agent on Linux (and headless Chrome on macOS) with live streaming and owner takeover handoff in the desktop app.
- **ACP Bots**: Persistent Agent Client Protocol bots per host that can inspect agents, spawn new top-level agent sessions (`create_agent`), prompt sessions, open URLs, take screenshots, manage memory, and render structured artifacts.
- **Built-in encrypted Vault**: Store credentials once on the host and let agents inject them via environment variables (`mango secret run`) or direct display typing (`mango secret fill`) without ever reading secret values.
- **Remote Files browser**: Browse host directories, preview text and media files, upload or download transfers, and Cmd+hover file paths directly in terminal output.
- **`@mango-ade/tools`**: Standalone agent tooling package (`tools/`) bundling `bun-tools` batched script execution, `mango-mem` path-scoped markdown memories, coding rules, and harness lifecycle hooks.

## Screenshots

### Mango Desktop

Agent tree across remote Linux (`dev-server`) and local macOS (`MacBook Pro`), split warm terminals, ACP Bots, and live host metrics.

![Mango Desktop UI with agent tree sidebar and split warm terminals](docs/assets/mango-desktop.png)

### Mango iOS Companion

Mobile agent terminal with quick composer bar and slide-out drawer for switching agents, Bots, Files, Vault, and Settings over Tailscale.

![Mango iOS companion UI showing agent terminal and slide-out navigation drawer](docs/assets/mango-ios.png)

### `@mango-ade/tools` Terminal

Truecolor installer banner with `mango-tools --doctor` checks and batched script execution via `mango-tools run`.

![mango-tools ASCII banner and doctor checks](tools/docs/installer-doctor.png)

![mango-tools run batched execution and factory recipes](tools/docs/bun-tools-run.png)

## Installation

### CLI and Daemon (`install.sh`)

Install the `mango` binary (`~/.local/bin/mango`), the agent skill (`~/.claude/skills/mango/SKILL.md`), and on Linux the `mango.service` user systemd unit:

```bash
curl -fsSL https://raw.githubusercontent.com/fernando-pineda/mango-ade/develop/install.sh | sh
```

Pass `--no-service` to skip systemd unit registration on Linux, or `--from <url>` to install from a custom release URL:

```bash
curl -fsSL https://raw.githubusercontent.com/fernando-pineda/mango-ade/develop/install.sh | sh -s -- --no-service
```

### GitHub Releases (macOS App and Prebuilt Binaries)

Tagged releases (`v*`) publish the following assets on [GitHub Releases](https://github.com/fernando-pineda/mango-ade/releases):

- `Mango-macos-aarch64.app.zip`: Native macOS Apple Silicon Tauri desktop application.
- `mango-macos-aarch64`: macOS Apple Silicon CLI and daemon binary.
- `mango-linux-x86_64`: Linux x86_64 CLI and daemon binary.
- `SKILL.md`: Agent skill instructions for driving Mango from inside a session.

### iOS Companion App (TestFlight / Local Build)

From a macOS checkout with Xcode and Rust iOS targets configured:

```bash
pnpm --dir apps/desktop install --frozen-lockfile
pnpm --dir apps/desktop ios:init
pnpm --dir apps/desktop ios:dev          # run on simulator or connected device
pnpm --dir apps/desktop ios:build        # release iOS archive
pnpm --dir apps/desktop ios:testflight   # sign and upload to TestFlight via apps/desktop/scripts/ios-testflight
```

### Agent Tooling (`@mango-ade/tools`)

Install skills, rules, `mango-tools run`, and `mango-mem` independently of the Mango daemon:

```bash
bunx @mango-ade/tools                    # interactive tool picker
npx @mango-ade/tools@latest --all        # install all tools (always latest)
./tools/setup.sh --all                   # install from a local checkout
```

See [tools/README.md](tools/README.md) for the full `@mango-ade/tools` reference.

## CLI & Workflow Reference

Inside a Mango terminal session, the daemon sets `MANGO_SESSION`, `MANGO_PARENT`, `MANGO_SOCK`, and `MANGO_SESSION_KEY` automatically. The daemon authenticates each local connection from process, cgroup, and session-key evidence and scopes actions to the calling session and its descendants.

### Sessions, Status, Messaging, and Layout

```bash
# Start a child session in a specific directory
mango session new --name api-worker --cwd ~/work/mango-ade -- zsh

# Spawn a top-level agent session (with optional directory, initial prompt, and extra args)
mango spawn-agent --name api-worker --program agy --dir ~/work/mango-ade --prompt "Check failing tests"

# List active sessions (human table or JSON)
mango session ls
mango session ls --json

# Rename or close a session (with --tree to close descendants too)
mango session rename 11 cargo-checks
mango session close --tree 11

# Report agent progress to the sidebar and owner notifications
mango status working "Running workspace checks"
mango status waiting "Need approval before deploy"
mango status done "All workspace checks green"

# Exchange stored inbox messages between sessions
mango send 11 "Run cargo test --workspace --locked and report"
mango send --tree 10 "Rebase onto origin/develop"
mango inbox                              # print unread messages and mark read
mango inbox --wait                       # block until a message arrives
mango inbox --last 10 --json             # inspect recent sent/received history

# Inspect another session's terminal buffer or arrange panes in the desktop app
mango read 11 --last 40
mango layout split right 11
mango layout split down 12
```

### Browser and Computer Use

Each agent gets its own isolated display so browser sessions and pointer or keyboard actions never collide with other agents or the owner's desktop:

```bash
# Open a URL on the session's isolated browser display (optional persistent profile)
mango browser open https://localhost:4173
mango browser open --profile staging https://staging.example.com

# Capture screenshots and drive pointer/keyboard input on the isolated display
mango computer screenshot /tmp/page.png
mango computer click 640 420
mango computer click --double 640 420
mango computer type "fernando@example.com"
mango computer key Return
mango computer key ctrl+l
mango computer scroll down --amount 5 640 420
```

### Vault Secrets, Diagnostics, and Updates

```bash
# List vault entries (names, usernames, notes; never passwords)
mango secret ls
mango secret ls --json

# Run a command with secrets injected into environment variables
mango secret run --env NPM_TOKEN=npm-publish -- pnpm publish

# Type a vault password directly into the focused field on the session's display
mango secret fill staging-admin

# Check daemon, session environment, display stack, vault, and host health
mango doctor
mango doctor --json

# Update the mango CLI and skill from GitHub Releases
mango update
```

### `@mango-ade/tools` Workflow (`mango-tools run` and `mango-mem`)

Batch searches, file reads, edits, memory lookups, and shell commands in one Bun invocation:

```bash
mango-tools run "Inspect and test protocol changes" <<'EOF'
const [hits, tests] = await Promise.all([
  search("SessionRequest", "crates"),
  files("*.rs", "crates/mango-protocol/src"),
])
await read("crates/mango-protocol/src/session.rs", 1, 80)
await run("cargo test -p mango-protocol --locked")
EOF
```

Store and retrieve path-scoped markdown memories outside the repository:

```bash
mango-mem set deploy/vps "Use systemd user unit mango.service on dev-server" \
  --description "VPS daemon restart procedure" \
  --paths "crates/mango-daemon/**,install.sh"
mango-mem ls
mango-mem for crates/mango-daemon/src/lib.rs
mango-mem search "systemd"
```

Full documentation for all bundled tools, lifecycle flags (`--doctor`, `--update`, `--off`, `--on`, `--stats`, `--uninstall`), recipes, and hooks lives in [tools/README.md](tools/README.md).

## Repository Layout

| Path | Description |
| --- | --- |
| `apps/desktop` | Tauri 2 + React 19 + TypeScript app for macOS desktop and iOS companion (`src/` frontend, `src-tauri/` Rust host bridge, `scripts/` bundle and TestFlight scripts). |
| `crates/mango` | `mango` CLI, daemon entrypoint, MCP server, doctor, updater, and bot host launcher. |
| `crates/mango-daemon` | Host daemon wiring sessions, message bus, displays, vault, files, bots, and QUIC/Unix listeners. |
| `crates/mango-session` | Persistent PTY session holders, process-group cleanup, and terminal replay snapshots. |
| `crates/mango-bus` | Stored session inbox messaging and live status/timeline event bus. |
| `crates/mango-display` | Per-agent isolated display lifecycle (Xvfb/Chromium/xdotool on Linux, headless Chrome on macOS) and live frame streaming. |
| `crates/mango-bots` | ACP bot runtime, provider discovery, conversation history, memory, and tool dispatch. |
| `crates/mango-vault` | Encrypted credential store with secret-safe `run` and `fill` operations. |
| `crates/mango-files` | Remote directory listing, text/media previews, and streaming file transfers. |
| `crates/mango-transport` | Framed Unix socket and Tailscale QUIC transport with TLS pinning. |
| `crates/mango-protocol` | Versioned request/response schemas shared between CLI, daemon, and desktop/iOS clients. |
| `crates/mango-client` | Async Rust client used by the CLI and desktop/iOS apps. |
| `crates/mango-host` | Host system metrics, login-shell environment probing, and OS utilities. |
| `crates/mango-test-support` | Shared integration test fixtures and harnesses. |
| `tools/` | Standalone `@mango-ade/tools` npm/Bun package (`bun-tools`, `mango-mem`, rules, skills, adapters, and hooks). See [tools/README.md](tools/README.md). |
| `skill/` | Agent skill definition (`skill/mango/SKILL.md`) distributed with releases. |
| `SPEC.md` | Full architecture, security model, caller identity, transport, display, vault, and bot specification. |
| `install.sh` | Cross-platform release installer for macOS (`aarch64`) and Linux (`x86_64`). |

## Development

```bash
# Install desktop dependencies and run typecheck, lint, unit tests, and production build
pnpm --dir apps/desktop install --frozen-lockfile
pnpm --dir apps/desktop check

# Format check and Rust workspace tests
cargo fmt --all --check
cargo test --workspace --locked

# Run the combined repository check script
./scripts/check
```

## License

MIT. See [LICENSE](LICENSE).