```text
               ▄███████
        ▄▄▄▄▄ ▀██████▀
     ▄██▀██████▄
   ▄█▀ ▄█████████▄
   ██ ████████████▄
   █  █████████████       mango-tools 0.7.0
   ████████████████       skills, rules and hooks for coding agents
   ███████████████▀       github.com/fernando-pineda/mango-ade
   ██████████████▀
  ▄█████████████
 █████████████▀
 ▀▀███████▀▀
```

# Mango ADE

Mango is a native Agentic Development Environment built with Tauri 2 and Rust for running, supervising, and coordinating coding agents across a macOS desktop, a Linux VPS over Tailscale QUIC, a native iOS companion app, and an Android phone and tablet app.

## What Mango Includes

- **Warm instant-switch terminals**: xterm.js panes backed by persistent PTY session holders that survive app restarts, network drops, and host reconnects, with mobile and desktop viewer presence handoff.
- **BoardUI design system**: the whole desktop and iOS UI is built on BoardUI semantic tokens with dark, light, and system themes, an orange accent, and animated `agent-avatar` silhouettes whose expression follows the agent state; avatars stored by earlier versions keep rendering.
- **Multi-host Bots & Agent tree sidebar**: Connect multiple remote Linux and macOS hosts over Tailscale QUIC (including optional desktop Tailscale remote access so macOS and Linux machines can be monitored simultaneously from Mobile), with Bots listed above Agents, a responsive pinned bots grid, `Waiting` / `Working` / `Done` / `Idle` status sections (keeping parent agents in `Working` while descendants work), unseen activity indicators, host CPU/RAM/disk metrics, and OS + in-app toast notifications (and iOS push) only when a persistent agent finishes a turn and sends the owner a reply or result, never for terminal sessions, workers or messages between agents.
- **Scheduled tasks**: each agent's sidebar and menu has a `Scheduled tasks` entry (desktop and mobile) that opens a dialog with the agent's scheduled prompts and run, enable, edit and delete controls; agents manage their own schedules through the `schedule_list`, `schedule_create`, `schedule_update`, `schedule_delete` and `schedule_run` MCP tools. The sidebar and mobile drawer tab row is the icon-only `Agents` | `Apps` | `Design`, with labels on hover and for screen readers.
- **Keep awake**: a desktop sidebar footer toggle keeps the machine awake with the lid closed and on battery (`caffeinate` plus `pmset -a disablesleep 1` on macOS after a one-time admin prompt for a narrow sudoers rule, `systemd-inhibit` on Linux) and restores sleep on toggle off, exit, crash or the next start.
- **Live Control**: desktop-only real-time computer use by voice or text, planned locally on this Mac with the Mango Live model served by `llama-server` (picking the newest `mango-live-vN` weights in `live-models`, showing real model loading stages before listening and feeding session history into the planner). Screen frames stay in memory, are never written to disk and never leave the Mac. Actions start while you speak when they are safe, a correction cancels the request in flight, and the Safety Guard asks before passwords, send, delete, pay or publish actions. Open it from its glass pill, the palette or Cmd/Ctrl+Shift+Space, and configure it in Settings > Live Control. On macOS the bundled `mango-live-helper` (ScreenCaptureKit, accessibility, overlay, Whisper voice engine) reads the screen as speech starts, supports Guide mode annotations, the element-aware guard, takeover on any physical mouse or keyboard input and a double Esc kill switch. Linux runs text-only Act mode on X11 with xdotool and ImageMagick `import`, and a pointer move takes over.
- **Mango Design**: a Design tab for reviewing UI that agents built, as interactive UI journey canvases (after [ui-journey-review](https://github.com/BIAsia/ui-journey-review)): real light and dark screenshots joined by decisions, notes, labelled and error edges and collapsible branches, on a GPU-composited camera with inertia, pinch and focal zoom, geodesic fit and focus flights, a minimap, a quick-jump palette and a shared-element screenshot viewer. Agents publish and update journeys with `design_*` MCP tools from local captures (sizes, checksums and layout are computed by the daemon). The toolbar has two modes: Comment drops a numbered pin on a frame and saves the comment, and Select frames (click, Shift-click or marquee) offers one bulk comment for all selected frames (saved with the theme it was written in) or a PNG export to any folder on the client (share sheet on iOS). `Send updates` in the toolbar sends every pending comment with the frame screenshots to the journey's author agent as one batched message, which the chat shows as a `DesignReviewCard`. Desktop and phone show the same canvas.
- **Mango Apps**: small web apps built by agents (`app_create`, `app_update`, ...) or the owner, stored per machine and run in a sandboxed frame with no network access in the Apps tab on desktop and mobile, with a `window.mango` bridge for storage, the theme and owner-confirmed agent messages, and an optional per-app Rust backend under `backend/` that the daemon builds and runs on the app's machine for network access and background work (`mango.backend.call`, `app_backend_call`). Apps can be real compiled bundles (up to 10,000 files and 2 GiB per app, no per-file cap) moved in 4 MiB chunks, and agents publish them straight from disk with `source_dir` or `files[].source_path`, or with the `mango app` CLI, instead of pasting bytes.
- **Home Screen widgets**: agents design native iPhone and iPad widgets (`widget_create`, `widget_update`, `widget_set_data`) from a declarative spec with stacks, live timers, SF Symbols, charts, dot grids, buttons and toggles; they show live in chat (`render_ui` kind `widget`) and in Apps > Widgets on desktop and mobile, run their buttons on the Home Screen through App Intents, open agent chats or Mango Apps through `mango://` links, and refresh from a Mango App backend, an HTTP source or agent updates with silent push reloads. Specs can read the local calendar through `now.*` (date, weekday, month, hour, days in month) with an optional IANA `timezone`, compare two paths with `equals_path`, and `reset` listed state keys every day, week or month, so a daily or weekly tracker resets on the Home Screen without the app or a scheduled task. See [docs/ios-widgets.md](docs/ios-widgets.md) for the opt-in `IOS_WIDGETS=1` build.
- **Subscription usage**: Settings shows per-provider usage readings, including the built-in Vibe plan allowance provider that reads the monthly budget from the Mistral billing API with the `mistral-api-key` vault entry.
- **Multi-provider CLI support**: Discover installed coding agent CLIs (`antigravity`, `claude`, `codex`, `opencode`, `cursor`, `gemini`, `vibe`) with `mango providers` and launch sessions via `mango session new --provider <id>`.
- **Per-agent isolated Browser & Computer Use display**: Dedicated Xvfb + Chromium + xdotool display per agent on Linux (and headless Chrome on macOS) with live streaming (60 fps on Linux), batched owner input (touch scroll and tap on mobile), reliable `@`/AltGr keyboard, focus, and clipboard paste handling, and owner takeover handoff in the desktop app. Desktop persistent agents also get a floating browser mini-window: a live read-only feed while the agent browser runs, a static miniature when it is off. Agents drive their browser through a native Rust stealth CDP engine in `mango-display` (one persistent DevTools connection per agent browser, no Bun or `patchright-core`, page reads in an isolated world): `browser_snapshot` lists the interactive elements in view as refs (`e12`) with role, name, value and state, or only what changed with `diff: true`; `browser_act` runs an ordered batch (click, fill, type, select, press, scroll, wait, extract, navigate, back, forward, reload and tab steps) in one call with trusted clicks, keys and text input (selects, sliders and date and time fields included), and stops at the first failing step with a fresh snapshot; `browser_flow` saves a multi-step task for the current site and replays it with new `{{params}}` and no model calls, healing small page changes; `browser_network` lists the page's recent XHR and fetch requests with credentials redacted and `browser_fetch` calls the same site's API with the page's cookies; `browser_page_tools` lists and calls the WebMCP tools a page offers; `screenshot` defaults to JPEG (lossless WebP and PNG on request), scaled to at most 1568 px on the long edge, and `computer` adds `double_click`, `right_click`, `drag`, a bounded `wait` and `scroll_amount`.
- **Persistent agents**: Persistent agents per host (bots in the code) run over ACP (Agent Client Protocol) for exactly four providers, Claude Code (`claude-agent-acp`), Codex (`codex-acp`), Antigravity (`agy acp`) and OpenCode (`opencode acp`), and chat in a BoardUI Pro UI on desktop and mobile: history synced live across devices and virtualized for long chats, streamed Markdown replies, stop, clear session, per-agent drafts whose text and attachments survive switching chats and reloading the app, a two-row composer, editing a sent message (the chat rewinds to it and resends it), a Copy button on user messages, `@` mentions of other persistent agents as avatar chips, BoardUI attachment tiles with chunked uploads (up to 25 MiB per image, 256 MiB per video, 100 MiB per file and 512 MiB per message), reasoning and one collapsed BoardUI `web-search` or `task-list` trail per tool call, with each run of two or more consecutive tool calls and thoughts folded into one collapsed stack row that expands into a cardless list on a left rail (a muted verb and a one-line detail per row, with the full command, input and output under it). Messages sent while the agent replies always steer the active session immediately (no side ACP responder and no message queue): rapid steers merge in order into one pending steer that survives Stop and settings edits (only editing/rewinding an earlier message or deleting the agent drops it), and a turn that ends without output restores taken worker reports and carries the unanswered owner text and attachments into the next prompt. Each agent also has an `Orchestrate workers` switch (default on; off tells the agent to do work directly) and a `Notifications` switch (default on; off silences the OS/in-app alerts and iOS push for that agent). Agents act in the same turn instead of announcing work: the prompt and every turn reminder tell them to call the tool first and reply with the verified result, the Mango system prompt is appended to the provider's own preset instead of replacing it, and a `refusal`, `max_turn_requests` or unrequested `cancelled` stop reason fails the turn with a clear error. Every stored message has a Reply button (swipe right on touch) that quotes it above the composer and in the sent bubble, and 1:1 and group chats use bubbles with date dividers and per-message times (Bots protocol 31). Every chat starts a fresh session after a Mango update and never refreshes on its own otherwise; compactions and updates keep the last 10 messages before them visible, and Clear session in the agent sidebar starts a clean session with no summary and wipes the earlier messages from the chat. Agents stay out of Claude Code's `auto` permission mode. The composer has a model and effort menu populated live from the ACP session (never a static list), saved per agent and re-applied on every fresh session. Mango's tools are injected as a `mango` MCP server: worker terminal sessions it creates and controls (`create_agent`, `prompt_agent`, `send_keys`, always on, for its own workers' trust, permission, login and question or choice prompts), knowledge tools, memory, a display and browser, scheduled tasks, `render_ui` and cross-machine bot messaging over Tailscale QUIC (`mango bots list` / `mango bots send`). A reply never has a total time cap; it is stopped only after `[bots] turn_idle_timeout_minutes` (default 30, 0 disables) without any agent update or bot tool call. Idle chats auto-compact after `[bots] idle_compact_minutes` (default 30, 0 disables) and the next session starts by re-reading knowledge (`knowledge_for` / `knowledge_search`), saved memories and live workers. With `Generative UI` on for a machine (Settings > Generative UI, default on) agents answer through `render_ui` with BoardUI cards: images, carousels, videos, stat cards, tables, area, bar and ranked charts, progress, callouts, a weather forecast, a places map, questionnaires whose answers go back to the agent, and `ui_options` design proposals: 2 to 4 options side by side, each an HTML + Tailwind mockup rendered offline in a sandboxed frame with no scripts, or an image, where Choose option sends the pick back to the agent without rendering the pick itself in the transcript (the card keeps `Chosen`); agents propose at least two options before they build or delegate a new component, screen, card or layout, unless the owner gives an exact layout or asks to skip mockups. Reusable custom components (declarative BoardUI node trees, never code) cover cards an agent shows again and again: agents save them with `ui_component_save` and render them with data, and the owner lists, searches, edits with a live Light/Dark preview, turns off and deletes them in Settings > Generative UI on desktop and mobile; each card keeps the template it was rendered with. Charts, weather, the map and custom components load lazily, so chats without them pay nothing. Agents whose provider can make images (`image_generation` in `providers.toml`: Codex, Antigravity and OpenCode) show each generation as a live frame in the chat that the finished image replaces, with feedback, copy prompt, download, full size and regenerate, and every agent has an Images gallery (desktop rail, mobile sheet); images saved to a file come in through the reply link or `publish_image`. Messages from other agents, worker reports, compactions and scheduled runs show as compact centered notices with the sender's animated avatar. There is no separate New agent entry: New terminal, New worker and New persistent agent remain. Files go to the owner over Taildrop, and each agent can carry additional command line arguments, appended to its CLI launch or, for Claude Code, sent as ACP session options (`--settings`, `--model`, `--effort`, ...). `mango bots clear <id>` starts a clean session without the earlier chat. A bot opens the interactive OpenCode TUI on an explicit model with `create_agent` `program: "opencode"` and `args: ["--model", "provider/model#variant"]` (Mango pre-creates the session and launches `opencode --session <id>`).
- **Folders and group chats**: persistent agents and groups sort into collapsible folders in the flat sidebar and the mobile drawer (Move to folder or drag a row onto a folder), and group chats put several agents of one machine in one conversation, each with its own ACP session; agents answer `@Name` mentions and replies, `[NO_REPLY]` stays unposted, and chain depth per owner message (`MAX_AGENT_DEPTH = 4`, tagging several agents in one message costs one level) with per-pair and per-turn budgets stops agent loops. A member with `Supervise agents` on (default off, separate from `reply_without_mention`) wakes once after every in-flight sibling turn ends and reads all the new replies together, and while agents work the group shows a compact working line above the composer instead of a thinking bubble. Agents see their folder and group membership in a per-turn `<mango-organization>` note (resent only when it changes) and in `folder_id`/`folder_name` fields from the `bots` and `groups` MCP tools. Non-restricted agents can also create, edit, move and delete local agents, folders and groups directly with `manage_bot`, `manage_folder` and `manage_group` (no approval step, never returning secrets). Workers launched from a group report privately to their agent, which posts the condensed result in the group, and agents reach groups with the `groups` and `message_group` MCP tools.
- **Voice Mode**: talk with a persistent agent on desktop and mobile through the Gemini Live API with your own key (vault entry `gemini-api-key`, set in Settings > Voice Mode with a voice and model picker). The Live session runs in the daemon (`mango-voice`, Voice protocol family 14) and auto-dispatches every finished utterance through `Steer` on the agent chat, coalescing and gating agent replies until the model and owner are idle and speaking in first person with `[Chat reply]` and `[Delivery failed]` notes. Controls and a voice-reactive halo live inside the composer on desktop and mobile, with a transient Voice line shown until the agent reply lands.
- **CarPlay and Android Auto (opt-in)**: build with `IOS_CARPLAY=1` or `ANDROID_AUTO=1` (default builds stay unchanged) to show persistent agents (`Needs you`, `Pinned`, `Recent`) and group channels on the car screen, up to 3 levels deep, with Talk (reusing Voice Mode) and Approve/Hold actions that expire if stale. See [docs/car-mode.md](docs/car-mode.md).
- **Built-in encrypted Vault**: Store credentials once on the host and let agents inject them via environment variables (`mango secret run`) or direct display typing (`mango secret fill`) without ever reading secret values.
- **Open files from terminal output**: Cmd+click a path (tap it on iOS) to stream the file from its host over the tailnet and open it on this device; URLs open in the system browser.
- **`@mango-ade/tools`**: Standalone agent tooling package (`tools/`) bundling `mango-mem` path-scoped markdown memories, `mango-wiki` per-project wiki pages, coding rules, skills, `mango-orchestration` worker triage that picks the best available provider or follows a user roster, and multi-provider lifecycle hooks (`antigravity`, `claude`, `codex`, `opencode`, `cursor`, `gemini`, `vibe`).

## Screenshots

### Mango Desktop

Agent tree across remote Linux (`dev-server`) and local macOS (`MacBook Pro`), split warm terminals, Bots, and live host metrics.

![Mango Desktop UI with agent tree sidebar and split warm terminals](docs/assets/mango-desktop.png)

### Mango iOS Companion

Mobile agent terminal with quick composer bar and slide-out drawer for switching agents, Bots, Vault, and Settings over Tailscale. The app reopens on the last agent and offers a Reconnect action when a host connection drops. Returning to the app probes each connection and reconnects a dead one at once, while machines that were connected keep looking connected for a short grace window instead of flashing the offline banner. Lock-screen notifications reach every user: a daemon without its own APNs key sends them through a push relay (`[push.relay]`, `MANGO_PUSH_RELAY_URL`, or the relay built into official release binaries; see [docs/push-relay.md](docs/push-relay.md)). The terminal always fits its slot, and the composer Send pastes the text and executes it in Ink-style TUIs. Oversized videos are compressed on the device before they go to an agent.

![Mango iOS companion UI showing agent terminal and slide-out navigation drawer](docs/assets/mango-ios.png)

### `@mango-ade/tools` Terminal

Truecolor installer banner with `mango-tools --doctor` checks and path-scoped markdown memories via `mango-mem`.

![mango-tools ASCII banner and doctor checks](tools/docs/installer-doctor.png)

![mango-mem set, ls, for, and search CLI output](tools/docs/mango-mem-cli.png)

## Installation

### CLI, Daemon, and macOS App (`install.sh`)

Install the `mango` binary (`~/.local/bin/mango`), the agent skill (`~/.claude/skills/mango/SKILL.md`), `mango-tools` with `mango-mem`, `mango-wiki` and `mango-orchestration` for every detected coding agent CLI (needs Bun 1.3 or newer), `Mango.app` in `~/Applications` with local daemon startup on macOS, and the `mango.service` user systemd unit on Linux:

```bash
curl -fsSL https://raw.githubusercontent.com/fernando-pineda/mango-ade/develop/install.sh | sh
```

Supported installer flags: `--no-service` (skip systemd unit / local daemon startup), `--no-app` (skip `Mango.app` on macOS), `--no-tools` (skip `mango-tools`), `--app-dir <dir>` (override `~/Applications`), and `--from <url>` (install from a custom release URL):

```bash
curl -fsSL https://raw.githubusercontent.com/fernando-pineda/mango-ade/develop/install.sh | sh -s -- --no-app --no-service
```

### GitHub Releases (macOS App and Prebuilt Binaries)

Tagged releases (`v*`) publish the following assets on [GitHub Releases](https://github.com/fernando-pineda/mango-ade/releases):

- `Mango-macos-aarch64.app.zip`: Native macOS Apple Silicon Tauri desktop application.
- `mango-macos-aarch64`: macOS Apple Silicon CLI and daemon binary.
- `mango-linux-x86_64`: Linux x86_64 CLI and daemon binary.
- `Mango-<version>-android-release.apk`: signed Android arm64 app for phones and tablets (`app.mango.android`, Android 8.0 or newer), built with `android:build` and attached by hand (the release workflow does not build it).
- `mango-tools.tgz`: `@mango-ade/tools` from the same commit, installed by `install.sh` and reinstalled by every Mango update when mango-tools is installed.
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

### Android App (APK)

Download `Mango-<version>-android-release.apk` from the release, or build and sign it on Linux or macOS with the Android SDK, NDK, JDK 21 and the `aarch64-linux-android` Rust target. Phones get the iOS drawer layout; tablets (768 x 480 px or more) get a persistent sidebar rail. Push notifications, Home Screen widgets and in-app updates stay iOS or desktop only. See [docs/android.md](docs/android.md).

```bash
pnpm --dir apps/desktop android:build --out ~/mango-apk
adb install -r ~/mango-apk/Mango-2.9.0-android-release.apk
```

### Agent Tooling (`@mango-ade/tools`)

Install skills, rules, `mango-mem`, and `mango-wiki` independently of the Mango daemon:

```bash
bunx @mango-ade/tools@latest             # interactive tool picker (always latest)
npx @mango-ade/tools@latest --all        # install all tools for detected providers
bunx @mango-ade/tools@latest --all --providers claude,codex
./tools/setup.sh --all                   # install from a local checkout
```

See [tools/README.md](tools/README.md) for the full `@mango-ade/tools` reference.

## CLI & Workflow Reference

Inside a Mango terminal session, the daemon sets `MANGO_SESSION`, `MANGO_PARENT`, `MANGO_SOCK`, and `MANGO_SESSION_KEY` automatically, plus `MANGO_BOT` in a bot's workers. The daemon authenticates each local connection from process, cgroup, and session-key evidence and scopes actions to the calling session and its descendants.

### Sessions, Status, Messaging, and Layout

```bash
# Inspect available coding agent CLIs and auth state
mango providers
mango providers --json

# Start a child session using a detected provider or an explicit command
mango session new --name api-worker --cwd ~/work/mango-ade --provider claude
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

# Exchange stored inbox messages between sessions or message bots across hosts
mango send 11 "Run cargo test --workspace --locked and report"
mango send --tree 10 "Rebase onto origin/develop"
mango report <bot-id> "Checks green; PR ready for review"   # findings, decisions, results, PRs, failures, blockers and questions; never progress chatter
mango bots list                          # list bots across local and connected peer hosts
mango bots list --json
mango bots send vps:1 "Check latest CI status"
mango bots clear 1                       # start a clean agent session without the earlier chat (rules, tools reloaded)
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

# Delete vault entries (owner and bots only; worker sessions are refused)
mango secret rm old-token other-token

# Check daemon, session environment, display stack, vault, and host health
mango doctor
mango doctor --json

# Update the mango CLI, the installed mango-tools and the mango skill from GitHub Releases
mango update
```

### Mango Apps

```bash
# Publish or update an app from a folder (dot entries, node_modules and target are skipped)
mango app create map --name "Map" --icon 🗺️ --dir ./bundle
mango app update map --file index.html=./dist/index.html
mango app update map --dir ./bundle --replace-files

# Export, list, call the backend and delete
mango app get map --out ./map-export
mango app list --json
mango app backend-call map ping '{}'
mango app backend-restart map
mango app delete map
```

### `@mango-ade/tools` Workflow (`mango-mem`)

Store and retrieve path-scoped markdown memories outside the repository:

```bash
mango-mem set deploy/vps "Use systemd user unit mango.service on dev-server" \
  --description "VPS daemon restart procedure" \
  --paths "crates/mango-daemon/**,install.sh"
mango-mem ls
mango-mem for crates/mango-daemon/src/lib.rs
mango-mem search "systemd"
```

Keep durable per-project wiki pages (lessons, maps, E2E notes) outside the repository too; worker sessions on `claude` and `vibe` start with a brief index of relevant memories and wiki pages and receive `mango send` messages after tool calls:

```bash
printf "E2E runs on a temp socket with an isolated daemon.\n" | mango-wiki set e2e -d "E2E notes" -p "e2e/**" --stdin
mango-wiki for crates/mango-daemon/src/lib.rs --brief
mango-wiki migrate --from /path/to/old-wiki   # one-time legacy wiki import
```

Full documentation for all bundled tools, lifecycle flags (`--doctor`, `--update`, `--off`, `--on`, `--stats`, `--uninstall`), and hooks lives in [tools/README.md](tools/README.md).

## Repository Layout

| Path | Description |
| --- | --- |
| `apps/desktop` | Tauri 2 + React 19 + TypeScript app for macOS desktop, the iOS companion and Android phones and tablets (`src/` frontend, `src-tauri/` Rust host bridge, `scripts/` bundle, TestFlight and APK scripts). |
| `apps/web` | Mango ADE homepage built with Vite, React, and TypeScript. |
| `apps/launch-video` | Remotion 4K 60fps launch video project. |
| `crates/mango` | `mango` CLI, daemon entrypoint, MCP server, doctor, updater, and bot host launcher. |
| `crates/mango-daemon` | Host daemon wiring sessions, message bus, displays, vault, files, bots, and QUIC/Unix listeners. |
| `crates/mango-session` | Persistent PTY session holders, process-group cleanup, and terminal replay snapshots. |
| `crates/mango-bus` | Stored session inbox messaging and live status/timeline event bus. |
| `crates/mango-display` | Per-agent isolated display lifecycle (Xvfb/Chromium/xdotool on Linux, headless Chrome on macOS) and live frame streaming. |
| `crates/mango-design` | Mango Design UI journeys (auto-layout, screenshot assets, review comments) behind the Design protocol family. |
| `crates/mango-apps` | Mango Apps storage (per-app files, generations and KV store) behind the Apps protocol family. |
| `crates/mango-widgets` | Home Screen widget specs, validation, actions and data refresh behind the Widgets protocol family. |
| `crates/mango-computer-use` | Live Control engine: local Mango Live (`llama-server`) planner, as-you-speak turn loop, Safety Guard and the macOS helper and Linux X11 drivers. |
| `crates/mango-bots` | ACP agent runtime, provider discovery, chat history, deliveries, memory, compaction, and tool dispatch. |
| `crates/mango-vault` | Encrypted credential store with secret-safe `run` and `fill` operations. |
| `crates/mango-files` | Remote file reads and streaming transfers, used to open clicked terminal files on the device. |
| `crates/mango-media` | Automatic video/image attachment compression (with a built-in `avconvert` fallback on macOS when ffmpeg or ffprobe is missing) and video review metadata extraction. |
| `crates/mango-push` | Server-side Apple Push Notification service (APNs) HTTP/2 ES256 delivery, push relay client and SQLite device registry. |
| `crates/mango-push-relay` | Stateless APNs push relay service for daemons without their own Apple key (bearer auth, locked topic, rate limits). See [docs/push-relay.md](docs/push-relay.md). |
| `crates/mango-voice` | Voice Mode: Gemini Live sessions in the daemon that drive persistent agents through the normal chat, behind the Voice protocol family. |
| `crates/mango-transport` | Framed Unix socket and Tailscale QUIC transport with TLS pinning. |
| `crates/mango-protocol` | Versioned request/response schemas shared between CLI, daemon, and desktop/iOS clients. |
| `crates/mango-client` | Async Rust client used by the CLI and desktop/iOS apps. |
| `crates/mango-host` | Host system metrics, login-shell environment probing, and OS utilities. |
| `crates/mango-test-support` | Shared integration test fixtures and harnesses. |
| `tools/` | Standalone `@mango-ade/tools` npm/Bun package (`mango-mem`, `mango-wiki`, rules, skills, adapters, and hooks). See [tools/README.md](tools/README.md). |
| `docs/` | Release checklist ([docs/release.md](docs/release.md)), iOS APNs push setup ([docs/ios-push-notifications.md](docs/ios-push-notifications.md)), iOS widgets ([docs/ios-widgets.md](docs/ios-widgets.md)), Android ([docs/android.md](docs/android.md)), and README media assets. |
| `scripts/` | Repository verification (`scripts/check`) and release gate (`scripts/release-check`). |
| `skill/` | Agent skill definition (`skill/mango/SKILL.md`) distributed with releases. |
| `SPEC.md` | Full architecture, security model, caller identity, transport, display, vault, and bot specification. |
| `install.sh` | Cross-platform release installer for macOS (`aarch64`) and Linux (`x86_64`). |

## Development

```bash
# Install desktop dependencies and run typecheck, lint, unit tests, and production build
pnpm --dir apps/desktop install --frozen-lockfile
pnpm --dir apps/desktop check

# Format check and Rust workspace tests (needs cargo-nextest: https://nexte.st/docs/installation/)
cargo fmt --all --check
cargo nextest run --workspace --locked

# Run @mango-ade/tools unit tests
bun test tools/tests

# Run the combined repository check and release manifest/README gate
./scripts/check
./scripts/release-check
```

## Releases

Current release: **v2.10.3** (Design review comments saved first and sent together with `Send updates` as one batched message shown as a `DesignReviewCard`; bulk review comments keep the theme they were saved in (Design protocol 3); per-agent `Notifications` switch silencing OS/in-app alerts and iOS push; group supervisors (`Supervise agents`) with fan-out coalescing and a chain depth cap; compact group working indicator above the composer; UI option picks hidden from the transcript while cards keep `Chosen`; Bots protocol 31 and Voice protocol 1; `@mango-ade/tools` stays 0.7.0). Every release (GitHub release, version bump, `@mango-ade/tools` npm publish, macOS desktop bundle, or iOS TestFlight upload) must update `README.md` and all affected package READMEs before tagging or publishing. See [docs/release.md](docs/release.md) and [CHANGELOG.md](CHANGELOG.md).

## License

MIT. See [LICENSE](LICENSE).