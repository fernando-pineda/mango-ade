# Changelog

All notable changes to Mango ADE are documented in this file.

## v2.10.3 (2026-12-20)

### Features

- **design**: saving a review comment no longer sends a chat turn; comments stay pending and a new `Send updates` button in the canvas toolbar (desktop and mobile, count badge, disabled with nothing pending) sends every pending open comment to the journey's author agent as one batched message and marks them delivered only after the send is accepted (a failed send leaves them unsent; the per-comment resend in `Thread` reuses the same path); images are deduplicated by asset, capped at 8 and listed in an `Attached images:` legend with a `Not attached (8-image cap)` list; the chat renders the batch (and the legacy single comment) as a `DesignReviewCard` with a row per comment, its capture and numbered pin, while the raw text and images stay in history for the agent (#320)
- **design**: bulk review comments keep the theme shown when they were saved (`DesignComment.theme`, stored in the JSON comment data so no migration; pinned comments keep `pin.theme`), so `Send updates` and `Thread` resend capture and label them in that theme instead of the theme active at send time, and `design_list_comments` reports it (#321)

### Changes

- **protocol**: Design protocol 2 -> 3 (`DesignComment.theme` and `NewComment.theme` added), so desktop, mobile and daemons update together; Bots protocol 31 and Voice protocol 1 unchanged; `@mango-ade/tools` stays 0.7.0

## v2.10.2 (2026-12-19)

### Features

- **bots**: per-agent `Notifications` switch (default on, SQLite column, `manage_bot` field and a dialog toggle next to `Orchestrate workers`) gating that agent's desktop OS/in-app alerts and iOS push, re-read at turn end so a `manage_bot` update silences the running turn (#315)
- **bots**: group supervisors (`GroupMember.supervise_agents`, default off and separate from `reply_without_mention`, set with `manage_group` or the "Supervise agents" toggle in the Group Editor) wake on other members' posted messages without a tag; fan-out coalescing wakes a supervisor once after every in-flight sibling turn ends so it reads all new replies together (a sibling that errors or answers `[NO_REPLY]` still releases the wake, Stop, Clear chat and member removal drop it); chain depth replaces flat hops (`MAX_AGENT_DEPTH = 4`, tagging several agents in one message costs one level, fan-out stays 1 level, the per-pair cap of 2 and the per-turn cap still apply, supervisors get 3 turns per round and others 2) (#318)

### Fixes

- **groups**: group chats show a compact working indicator above the composer on desktop and mobile (stacked glowing avatars with `<Name> is working...` or `<First> + <N> more are working...`) instead of the inline thinking bubble; the transcript renders no live bubble until an agent streams non-empty visible text, then only the text parts (#316)
- **bots**: a user message that is exactly a `[Selected UI option "<title>" (<id>)]` reply no longer renders in the 1:1 chat transcript on desktop and mobile; it stays in history so the agent still receives the pick and the card keeps `Chosen` after a reload (#317)

### Changes

- **protocol**: Bots protocol 30 -> 31 (`BotSpec.notifications` and `GroupMember.supervise_agents` appended), so desktop, mobile and daemons update together; Voice protocol 1 unchanged; `@mango-ade/tools` stays 0.7.0

## v2.10.1 (2026-12-18)

### Features

- **bots**: expose each agent's folder and group chats in a `<mango-organization>` note (resent only when changed) plus `folder_id`/`folder_name` in `bots` and `groups`; add `manage_bot`, `manage_folder` and `manage_group` tools (validated up front, applied immediately without an approval step, live events, no secrets returned, refused on restricted providers and other machines); add a per-agent `Orchestrate workers` switch (default on, SQLite column and dialog toggle) (#313)
- **car**: opt-in Apple CarPlay (`IOS_CARPLAY=1`) and Android Auto (`ANDROID_AUTO=1`) support showing real Agents (`Needs you`, `Pinned`, `Recent`) and Channels (groups) up to 3 screens deep, reusing Voice Mode for Talk with expiring Approve/Hold actions; default builds stay unchanged (see `docs/car-mode.md`) (#312)
- **live-control**: show real model loading stages before listening (#308)

### Fixes

- **bots**: always steer running turns immediately instead of queueing or spawning a read-only side ACP session; rapid steers merge in order, survive Stop and settings edits (only edit/rewind or delete drops them), and turns that end without output restore taken worker reports and carry unanswered owner text and attachments into the next prompt (#313)
- **voice**: gate and coalesce agent replies (up to 8, 350 ms settle, 15 s cap) so they are delivered only when the model and owner are idle, send `Steer` for `Role::Bot`, remove `withdraw`/`Unqueue`/`Status.queued`, and speak in first person with `[Chat reply]` and `[Delivery failed]` (#310)
- **live-control**: feed session history into the local planner (#309)

### Changes

- **live-control**: remove the Cerebras cloud engine and its settings/IPC/UI while keeping the local planner and legacy TOML config loading intact (#311)
- **protocol**: Bots protocol 29 -> 30 (`BotSpec.orchestrate` and `PeerBot.folder` appended), so desktop, mobile and daemons update together; Voice protocol 1 unchanged; `@mango-ade/tools` stays 0.7.0

## v2.10.0 (2026-12-18)

### Features

- **live-control**: Live Control plans turns locally on this Mac with the Mango Live v2 model served by `llama-server` (Cerebras stays an optional engine); model selection picks the newest `mango-live-vN` file in `live-models` and the smallest file within that version; adds a single Whisper voice engine with a glass pill that reads the screen as soon as speech starts and ends turns sooner while waiting for unfinished phrases; Live Control lives in its pill and in Settings, leaving `Agents | Apps | Design` in the sidebar (#306)
- **voice**: live voice chat auto-dispatches each finished owner utterance to the persistent agent through the normal chat queue (250 ms settle after the model answers, `TurnComplete` flush, 2 s fallback, overlap/barge-in handling, `stop_agent` cancels pending utterances and best-effort unqueues ones sent in the same turn, unreachable agent produces a spoken note); removes the `send_to_agent` Gemini tool; replaces `VoiceModeBar` with inline controls and a reactive aura composer (`ComposerLoader`) on desktop and mobile while streaming a transient Voice line until the agent reply lands (#305)

### Fixes

- **desktop**: quoted reply cards in 1:1 chats hug their text (`w-fit max-w-full`) instead of stretching across the row, while group bubbles keep full width (#304)
- **desktop**: 1:1 chats render plain without outer bubbles, and folders support animated drag-and-drop reordering (#303)
- **repo**: removed stray root `package.json`, `pnpm-lock.yaml`, and `node_modules/` metadata committed in #306

### Changes

- **desktop**: removed the standalone `Scheduled` sidebar/drawer tab on desktop and mobile; scheduled tasks stay per agent through each agent's `Scheduled tasks` entry and the `schedule_*` MCP tools (#302)
- **protocol**: Bots protocol 29 and Voice protocol 1 unchanged; `@mango-ade/tools` stays 0.7.0

## v2.9.0 (2026-12-18)

### Features

- **bots**: persistent agents and groups sort into collapsible folders in a flat sidebar and the mobile drawer (Move to folder or drag onto a folder, deleting a folder moves its contents to the root), and group chats put several agents of one machine in one conversation, each `(group, agent)` with its own ACP session; agents answer `@Name` mentions and replies, `[NO_REPLY]` stays unposted, and hop, turn and handoff budgets per owner message stop loops; workers launched from a group report privately to their agent, which posts the condensed result; agents reach groups with the `groups` and `message_group` MCP tools; 1:1 and group chats use bubbles with date dividers and per-message times, and every stored message has Reply (swipe right on touch) with a quoted card that scrolls to the original; group replies do not send notifications yet (#294)
- **bots**: Voice Mode talks with a persistent agent on desktop and mobile through the Gemini Live API with the owner's key from the vault entry `gemini-api-key`; the Live session runs in the daemon (new `mango-voice` crate, Voice protocol family 14) and only drives the agent through the normal chat (`send_to_agent`, `check_agent_status`, `stop_agent`, `read_recent_messages`) and speaks its finished replies; the button sits left of Send, a voice bar shows status, transcript and mute and hang-up controls, and Settings > Voice Mode stores the key and picks the voice and model; iOS and Android ask for the microphone (#295)
- **bots**: `render_ui` kind `ui_options` shows 2 to 4 design options side by side, each an HTML + Tailwind mockup compiled offline and rendered in a sandboxed frame with no scripts, or an image; Choose option sends the pick back to the agent, and agents propose at least two options before they build or delegate a new component, screen, card or layout unless the owner gives an exact layout or asks to skip mockups (#296)
- **widgets**: widget specs read the local calendar through `now.*` with an optional IANA `timezone`, compare two paths with `equals_path`, and `reset` listed state keys every day, week or month; the daemon owns the boundaries and applies each rollover once, and the Home Screen extension applies up to 8 upcoming resets without the app (#292)
- **mobile**: returning to the app probes each connection and reconnects a dead one at once (QUIC keep-alive 15 s, idle timeout 90 s), machines that were connected stay usable for a 3 s grace window instead of flashing the offline banner, and lost machines reconnect on resume (#299)
- **push**: lock-screen notifications reach every user: a daemon without its own APNs key sends them through a push relay (`[push.relay]`, `MANGO_PUSH_RELAY_URL` or the relay built into official release binaries); the new `mango-push-relay` service has bearer auth, a locked APNs topic, payload and token checks and per-device and per-address rate limits (see `docs/push-relay.md`) (#299)

### Fixes

- **notifications**: Mango notifies only when a persistent agent finishes a turn and sends the owner a reply or result, on desktop and iOS; terminal sessions, workers, messages between agents and turns without a reply stay silent, the desktop toast follows the new `BotEvent::Notified`, and the terminal-session push path and its quick-reply dialog are removed (#293)
- **bots**: agents act in the same turn instead of announcing work: the prompt and every turn reminder lead with an execution rule, the Mango system prompt is appended to the provider preset instead of replacing it and is sent only once per session (1:1 and group), a `refusal`, `max_turn_requests` or unrequested `cancelled` stop reason fails the turn with a clear error, and side replies send every check or work request to the queue (#298)
- **desktop**: the macOS traffic lights use the real AppKit geometry (y 37) and sit on the brand row of the floating sidebar card, clear of the sidebar tabs (#291)

### Changes

- **tasks**: the Kanban board and its `task_list`, `task_create`, `task_update` and `task_delete` tools are removed; the tab is now Scheduled and opens the scheduled tasks of every connected machine with an agent filter, and an existing `work_tasks` table is dropped on upgrade (#297)
- **protocol**: Bots protocol 29 (notifications, folders and groups, UI options and the Kanban removal), so desktop, mobile and daemons update together; `@mango-ade/tools` stays 0.7.0

## v2.8.1 (2026-12-17)

### Features

- **bots**: owner messages sent while a persistent agent is mid-turn get a reply in the same thread without interrupting the turn: the first one starts a read-only ACP side session on the agent's own provider (no MCP servers, an empty private directory, every permission request cancelled, Claude's `tools = []` or the provider's `read-only`/`plan` mode, a fast model and `low`/`minimal` effort when offered) that answers messages one at a time on one warm session; status and clarification questions get an answer labeled "Replied while working", new work gets a short acknowledgement and stays queued (the main turn is told it was acknowledged), and messages with attachments always queue; a side reply that errors, tries a tool, runs on a provider with no read-only lockdown or exceeds `[bots] side_reply_timeout_seconds` (default 15, `0` turns side replies off) falls back to the plain queue; Stop, Steer, Clear and the end of a turn move pending side messages into the queue in order, and side questions are not editable (Bots protocol 24, so desktop, mobile and daemons update together) (#288)

### Fixes

- **bots**: the `mango report` policy now covers findings, owner decisions, investigation results, deliverables, opened PRs, failures, blockers and questions that need the bot or the owner, the same in every bot prompt, tool description and the mango skill; workers are told to report when in doubt and never leave a question only in their terminal, and progress chatter stays banned (#287)
- **session**: each line of a worker's permission prompt excerpt is capped at 200 characters, so one long line below the prompt no longer pushes the `Allow ... (y/n)` line out of the excerpt a bot sees (#287)

## v2.8.0 (2026-12-16)

### Features

- **android**: Mango runs on Android phones and tablets (`app.mango.android`, Android 8.0 or newer, target API 37) as the same remote-only client as iOS: an edge-to-edge activity padded by system bar, cutout and keyboard insets, live rotation, split screen and dark mode switches without a restart, Back closing the topmost dialog, menu or drawer before leaving, files opened and Design PNGs shared through a narrowed `FileProvider`, and attachments under the limit uploaded as they are (larger videos are refused, compression stays iOS-only); tablets (768 x 480 px or more, also on iPad) get a persistent sidebar rail and the multi-column Tasks board; `pnpm --dir apps/desktop android:build` builds, signs and checks the arm64 release APK on Linux or macOS (see `docs/android.md`); push, widgets and `mango://` links stay iOS-only (#284)
- **update**: every Mango update (the macOS app's Install and relaunch, the daemon's in-client update and `mango update`) also updates the installed `~/.local/bin/mango`, reinstalls an installed mango-tools from the release's `mango-tools.tgz` with `bun` (checked against `SHA256SUMS.txt` or the release body; `mango update` checks it when the release publishes `SHA256SUMS.txt`) and refreshes `~/.claude/skills/mango/SKILL.md` when it exists; a missing `bun` or archive or a checksum mismatch is logged and never blocks the update (#282)
- **apps**: Mango Apps take real compiled bundles (up to 10,000 files and 2 GiB per app, no per-file cap) through 4 MiB chunked uploads and ranged reads, unchanged files are hard-linked into the next generation, `app_create` and `app_update` take `source_dir` and `files[].source_path`, `app_get` caps inline contents at 512 KiB, and the new `mango app list | get | create | update | delete | backend-call | backend-restart` CLI publishes from disk (dot entries, `node_modules` and `target` are skipped, symbolic links and special files refused) (Apps protocol 3, so desktop, mobile and daemons update together) (#277)
- **bots**: `create_agent` with `program: "opencode"` and `args: ["--model", "provider/model#variant"]` opens the interactive OpenCode TUI on that model: Mango pre-creates the session with `opencode api session.create` and launches `opencode --session <id>`; conflicting or malformed model flags are refused, and the launch alias adds `--auto` only to the root TUI (#278)
- **bots**: expanded tool stacks and tool details are a cardless list on a subtle left rail, each row a muted verb and a one-line detail, expanding into a flat block with the full command, input, output, error, image or web sources (#281)
- **web**: the landing page is refreshed for Mango 2.7 with real MacBook Pro and iPhone device frames and fresh Light and Dark screenshots (#283)

### Fixes

- **desktop**: the macOS traffic lights sit on the brand row of the floating sidebar card at a fixed inset that no longer moves with app zoom (#279)
- **design**: deleting the open journey, by an agent or from another device, clears the canvas and returns to the journey list instead of leaving a ghost canvas and a `no journey <id>` error (#280)

## v2.7.0 (2026-12-14)

### Features

- **live-control**: Live Control drives the local desktop in real time with Cerebras `qwen-3.8-27b`, escalating one turn to `inkling-2-small` when available after a failed step or a stalled screen; the Live Control workspace (sidebar tab, palette entry, Cmd/Ctrl+Shift+Space) has the command bar, Act and Guide modes, telemetry, timeline and confirmations, and the floating HUD has steering, voice or typing, pause and stop, docking and the confirmation card; as-you-speak dispatch runs only speculative-safe actions before the utterance is final, continuations extend the goal and corrections cancel the in-flight request; the Safety Guard asks before password fields, send, delete, pay or publish actions and Enter in message fields; screen frames stay in memory, are never written to disk and are sent only to Cerebras for planning; on macOS the Swift helper `mango-live-helper` (ScreenCaptureKit, accessibility, overlay and voice) ships inside Mango.app with its resource bundles and adds on-device speech (Parakeet, Apple SpeechAnalyzer or SFSpeechRecognizer, WhisperKit), Guide annotations, takeover on physical input and a double Esc kill switch; Linux runs text-only Act mode on X11 with xdotool and ImageMagick `import`, with pointer-move takeover; the key is read from the vault entry `litellm-cerebras-api-key` and settings live in Settings > Live Control and the `[live_control]` table of `config.toml`; desktop only, with no daemon or VPS involvement (#275)
- **design**: the Design tab is now a UI journey review canvas instead of the editor: agents publish real light and dark screenshots of built UI as journeys with decision and note nodes, labelled and error edges and collapsible branches (`design_list_journeys`, `design_get_journey`, `design_create_journey`, `design_update_journey`, `design_delete_journey`, `design_list_comments`, `design_reply_comment`, `design_resolve_comment`), with sizes, checksums and layout computed by the daemon; the canvas has inertia, pinch and focal zoom, fit and focus flights, a minimap, a quick-jump palette and a screenshot detail view; Comment pins a numbered note on a frame and Select frames sends one bulk comment or exports PNGs (native folder picker on desktop, share sheet on iOS), and each comment reaches the journey's author agent with the frame screenshots; the old projects, pages, layers, library, versions, Git and Figma tools are removed (Design protocol 2, so desktop, iOS and daemons update together) (#274)
- **widgets**: agents build native iPhone and iPad Home Screen widgets (small, medium and large, iOS 17+) from a declarative spec with stacks, live timers, SF Symbols, charts, dot grids, buttons and toggles (`widget_list`, `widget_get`, `widget_create`, `widget_update`, `widget_set_data`, `widget_delete`); they render in chat (`render_ui` kind `widget`) and in Apps > Widgets on desktop and mobile, buttons run on the Home Screen through App Intents, `mango://` links open agent chats or Mango Apps, and data refreshes from a Mango App backend, an HTTP source or agent updates with throttled silent pushes; the WidgetKit extension is opt-in with `IOS_WIDGETS=1` (see `docs/ios-widgets.md`) (new Widgets protocol family 13, Bots protocol 23, so desktop, iOS and daemons update together) (#272)
- **sidebar**: a Keep awake button in the desktop sidebar footer keeps the machine awake with the lid closed and on battery: `caffeinate` plus `pmset -a disablesleep 1` on macOS (one admin prompt installs a narrow sudoers rule the first time) and `systemd-inhibit` on Linux; sleep is restored on toggle off, app exit, a crash (watchdog) or the next start after a reboot, and the setting is independent of the automatic keep-alive while agents reply (#270)
- **tasks**: the Tasks board shows the agents, Kanban cards and scheduled tasks of every connected machine together, each tagged with its machine; the machine switcher is gone, every action goes to the item's own machine, and New task picks the machine (#273)
- **secret**: `mango secret rm <name>...` (alias `delete`) deletes vault entries; the owner and bots may delete, worker sessions are refused (#271)
- **bots**: the agent model menu has a search box, a "No matching models" state and two-line model names (#269)

### Fixes

- **bots**: OpenCode agents list every provider's models: agent processes now inherit `AWS_*` and `OPENCODE_*` variables, so Amazon Bedrock models appear next to the `opencode` ones (#269)
- **bots**: the OpenCode install command points at `curl -fsSL https://opencode.ai/v2/install | bash` (#268)

## v2.6.1 (2026-12-13)

### Features

- **bots**: attachments move in 4 MiB chunks instead of one RPC frame (`BeginUpload`, `UploadChunk`, `DiscardUploads`, `AttachmentRange`), so the limits are now 25 MiB per image, 256 MiB per video, 100 MiB per file and 512 MiB per message, with up to 1 GiB of video source before compression; videos up to 256 MiB upload without compression, staged images are stored by reference (`Part::StoredImage`) and stored media downloads by range, with a "Load video" button above 32 MiB (Bots protocol 22, so desktop, iOS and daemons update together) (#264)
- **bots**: ACP prompts inline video, image and binary blocks only within a 20 MiB budget per prompt and always keep the workspace path note; queued messages no longer hold attachment bytes in memory (#264)
- **bots**: new `browser_flow` tool saves a multi-step browser task for the current site and replays it with new `{{params}}` and no model calls, healing small page changes through multi-signal element fingerprints and stopping with a fresh snapshot when a step no longer matches; flows stay on their own origin and passwords must be params (#263)
- **bots**: new `browser_network` tool lists the tab's last 50 XHR and fetch requests with credentials redacted, and `browser_fetch` sends a same-origin request with the page's cookies (private, loopback and metadata addresses are refused) (#263)
- **bots**: new `browser_page_tools` tool lists and calls the WebMCP tools a page offers, and `browser_snapshot` shows them as a `page tools:` line (#263)
- **bots**: `select`, sliders and `date`/`time`/`datetime-local`/`month` inputs are driven with trusted clicks and keys and verified after input (`color`, `week` and `step="any"` sliders stay synthetic); tab steps now work on macOS; `screenshot` takes `format: "webp"` (lossless) (#263)

### Fixes

- **media**: Mango.app launched from Finder finds ffmpeg and ffprobe in `/opt/homebrew/bin`, `/usr/local/bin`, `/opt/local/bin`, `~/.local/bin` and the Nix profile, and on macOS falls back to the built-in `/usr/bin/avconvert` when ffmpeg or ffprobe is missing (#264)
- **bots**: element input waits for the document's first paint (at most 500 ms), so the first click on a fresh page is no longer dropped (#263)

## v2.6.0 (2026-12-13)

### Features

- **design**: code layers whose source is a single `<svg>` render inline and transparent through an allowlist sanitizer, with ids prefixed per mount and SMIL paused on the canvas, and are included in PNG and SVG export, so icons no longer show as white squares (#265)
- **design**: HTML code layers run in an `allow-scripts`-only sandbox served by the new `mangodesign:` scheme with its own CSP; the frame gets the bundled `@tailwindcss/browser` runtime, Lucide (loaded only when used), the project `--ds-*` tokens, the app theme variables, the light/dark class and the vetted CDNs, and the Play preview is interactive (#265)
- **design**: up to 64 live code frames, granted by viewport priority and started 8 per frame; a frame waiting for a slot shows a neutral surface instead of raw source; the code size limit is now 256 KiB (older daemons keep rejecting code over 100 000 bytes until updated) (#265)
- **design**: agent rules, the node format, `design-context.md` and the inspector describe the HTML, Tailwind and Lucide runtime (#265)

### Fixes

- **design**: culling returns pages in a stable order, so panning no longer reorders pages and reloads their frames; screens are detailed from about 32 px on screen and stay detailed down to 24 px once shown, crowded overviews (more than 16 pages) load at most 4 new pages per frame, and a page that falls back to a placeholder shows a skeleton instead of a white slab (#265)
- **design**: wheel, pan and pinch fold into one camera update per frame, the 180 ms `will-change` toggle is gone and the zoom label no longer re-renders React on every tick (#265)
- **design**: a resize in progress keeps the frame under the pointer when a store update lands mid-gesture (#265)
- **design**: frame labels are sized to the frame (the name gets priority, the badge hides under 220 px and Play under 130 px) and sit 6 px above the resize handles (#265)
- **design**: library and asset inserts go into the screen under the viewport center on any loaded page, falling back to the active page's screen; each token category has its own placeholder and dark mode labels have better contrast; the agent choice is saved per project and defaults to the agent named like the project (#265)

## v2.5.4 (2026-12-13)

### Features

- **bots**: agents drive their browser through a native Rust stealth CDP engine in `mango-display` (one persistent DevTools connection per agent browser, a WebSocket on Linux and the existing pipe on macOS), replacing the Bun + `patchright-core` driver; `Runtime.enable`, `Console.enable`, `Debugger.enable` and `Accessibility.enable` are never sent and pages are read in an isolated world, so the page DOM is never marked (#261)
- **bots**: new `browser_snapshot` tool lists the URL, title, tabs, scroll state and the interactive elements in view as refs (`e12`) with role, name, value and state, capped at about 3,200 characters, and `diff: true` lists only added, changed and removed elements (#261)
- **bots**: new `browser_act` tool runs an ordered batch of steps (click, double_click, hover, fill, type, select, press, scroll, wait, extract, navigate, back, forward, reload, tab_new, tab_switch, tab_close) in one call with trusted CDP clicks, keys and text input, waits for a new document after a navigating step, pauses between steps while the owner has taken control, and stops at the first failing step with its index, the reason and a fresh snapshot; tab steps are not available on macOS yet (#261)
- **bots**: `screenshot` defaults to JPEG (`format: "png"` stays lossless) and scales displays larger than 1568 px on the long edge, and `computer` maps coordinates back through the same scale and gains `double_click`, `right_click`, `drag`, a bounded `wait` and `scroll_amount` (Bots protocol 21, so desktop, iOS and daemons update together) (#261)

### Fixes

- **bots**: a reply is no longer cut at a fixed 30 minutes; it is stopped only after `[bots] turn_idle_timeout_minutes` (default 30, 0 disables) without an agent update or bot tool call, with the error `stopped after 30 minutes of inactivity` (#257)
- **desktop**: dragging from a portaled popover (the agent creator's color picker, Select, Popover, Dropdown) and releasing outside the dialog no longer closes the dialog; backdrop click and Escape still close it (#258)
- **bots**: the full size image preview in chats and the Images gallery shows only the image, with a Copy prompt button in the header that copies the revised prompt when there is one (#259)
- **bots**: images and files attached in an agent's composer are kept per agent when leaving the chat and returning, survive a reload through IndexedDB, and stay in the composer when a send fails (#260)

## v2.5.3 (2026-12-13)

### Fixes

- **bots**: chat attachments are routed by the same supported MIME lists the composer uses, so an SVG, HEIC, TIFF, AVIF or AVI attachment is sent as a file instead of an image or video, and the send no longer fails with `unsupported image type` or `unsupported video type` (#255)
- **bots**: an `.svg` picked with an empty or generic type resolves to `image/svg+xml`, so the composer shows its preview; the daemon saves an unnamed SVG as `.svg` and embeds it as UTF-8 text, while images still reject SVG (#255)

## v2.5.2 (2026-12-12)

### Fixes

- **bots**: a transport drop or stream end after the daemon accepted a send or edit, or while a chat is attached to a running reply, reaches the chat as a new `disconnected` chunk (other stream errors as `failed`) instead of an error, so the accepted message is never rolled back and no `Could not send` banner appears; pre-accept failures (connect, request, refusal) still roll back and restore the draft, so nothing is resent automatically (#253)
- **bots**: after a drop the chat reloads its history and re-attaches if the agent is still replying; a chat whose history cannot be reached goes idle and stale, and `resumeChat` reloads it silently (one shared load, busy chats skipped) when the place and the agent list turn reachable again or the app returns to the foreground (#253)
- **desktop**: `Connector::connect_quic` bounds reusing a cached QUIC connection by the probe timeout and evicts it (closing it on a lost connection) before opening a fresh one, and the place supervisor (`supervise`) closes QUIC on any lost-connection error, so a half-open connection after resume no longer hangs a send for the full 10 s connect timeout (#253)

## v2.5.1 (2026-12-12)

### Features

- **display**: agent displays stream at 60 fps on x11 without `mpdecimate` (libx264 `ultrafast` + `zerolatency`, sliced, a key frame every second), so a still screen keeps sending frames and a viewer that joins never waits frozen for a key frame (#251)
- **display**: the WebCodecs viewer keeps decoding delta frames through bursts instead of dropping them until the next key frame, skips ahead only past 75 queued frames, paints the newest frame on each animation frame and rebuilds the decoder after a decode error (#251)
- **display**: owner input goes in batches (`DisplayRequest::Inputs`, one batch in flight, coalesced pointer moves, every wheel notch in one message); an older daemon answers `Malformed` and the desktop falls back to one `Input` per item until it reconnects, so `Display::VERSION` is unchanged (#251)
- **mobile**: while in control of a display, a one-finger drag scrolls, a tap clicks and a second finger is ignored (#251)

## v2.5.0 (2026-12-11)

### Features

- **bots**: agents generate images inside persistent chats: image tool calls show a live frame that the finished image replaces, with good and bad feedback, copy prompt, download, full size and regenerate, and each agent gets an Images gallery (desktop rail, mobile sheet) with a prompt box, full-size preview and delete; images arrive as inline ACP image blocks, as files the reply links to (Antigravity's image generator) or through the new `publish_image` MCP tool, and the capability comes from `image_generation` in `providers.toml` (Codex, Antigravity and OpenCode on, Claude Code off) (Bots protocol 20, shared with #248, so desktop, iOS and daemons update together; SQLite `generations`) (#249)
- **bots**: reusable custom Generative UI components: agents save declarative BoardUI node trees with `ui_component_list`, `ui_component_get`, `ui_component_save` and `ui_component_delete` and render them with `render_ui` kind `custom`; each chat card keeps the template it was rendered with, buttons send only after the owner confirms the exact message, and Settings > Generative UI lists, searches, edits with a live Light/Dark preview, turns off and deletes them on desktop and mobile (Bots protocol 20; SQLite `custom_components`) (#248)

### Fixes

- **dashboard**: Generative UI stat cards wrap long values, URLs, hashes and delta chips inside the card instead of clipping them on mobile (#247)

## v2.4.0 (2026-12-11)

### Features

- **bots**: new persistent agents are made in a BoardUI agent creator with an eyes picker (16 expressions, shown while the agent is idle), a whole shape arc and a color picker for any `#rrggbb`; Edit and the chat header open a collapsible right sidebar on desktop (a sheet on mobile) with the editor, the browser preview with Open full screen, Scheduled tasks, Clear session and Delete agent, replacing the Actions dropdown (Bots protocol 19, SQLite `bots.eyes`) (#241)
- **bots**: typing `@` in an agent's composer on desktop and mobile mentions another persistent agent with an avatar chip; the menu lists the agents the chat bot's daemon can reach, and the message carries `[@Name](agent:<place>:<id>)` so same-named agents on different machines never collide (#243)
- **sidebar**: the desktop sidebar and mobile drawer footers are one row of Vault, Settings and Machines buttons; Machines opens a popover with every machine, live CPU, RAM and disk and inline host details, and its status dot shows green, orange or red machine health (#242)
- **usage**: the footer usage hover shows a BoardUI limits card with one row per limit, its reset time, value and progress bar (#239)
- **tasks**: Kanban columns and the mobile task list load 20 cards at a time as you scroll, keep the total counts and drag and drop, and hide their scrollbars (#240)

### Fixes

- **notifications**: macOS alerts are delivered through `UNUserNotificationCenter` (the legacy center was denied), desktop and push alerts are titled with the agent's name and carry its avatar, and bot OS alerts fire only while the window is unfocused; the iOS Notification Service Extension stays opt-in (`IOS_NOTIFICATION_SERVICE=1`) (#244)
- **desktop**: switching from the Agents tab to Tasks, Apps, Design or Vault and back restores the previous Agents view, so an open agent chat is no longer lost; the mobile drawer tabs and Vault do the same (#238)
- **design**: resizing a frame keeps the frame and its label in place on release, and a click on a resize handle no longer collapses the node (#245)

## v2.3.2 (2026-12-11)

### Features

- **bots**: Clear session replaces Refresh session in the agent menu on desktop and mobile, and `mango bots clear <id>` replaces `mango bots refresh <id>` (removed); it starts a fresh ACP session with no summary and no earlier chat text, keeps the workers, wipes the chat view and works even with nothing new since the last compaction or update; an older client's Refresh does a clear (Bots protocol 18) (#236)

### Fixes

- **bots**: chats refresh with a summary only after a Mango update (the turn and time fallback refresh is gone, old `[bots] refresh_after_*` keys are ignored), the last 10 messages before a compaction or update stay visible, and user messages at or before the latest boundary can no longer be edited (#236)

## v2.3.1 (2026-12-11)

### Features

- **apps**: a Mango App can ship a Rust backend under `backend/` that the daemon builds with `cargo build --release` on every backend change and runs in its own process group with NDJSON over stdio; the frame stays without network access and calls it through `mango.backend.call`, `status` and `onEvent`, background backends start with the daemon and restart with backoff, the Apps tab shows a status chip and a Backend panel with logs, Restart and a background switch on desktop and mobile, and agents get `app_backend_call` and `app_backend_restart` (Apps protocol 2) (#234)

### Fixes

- **bots**: Claude Code agents honor their additional command line arguments again: `claude-agent-acp` ignores argv in ACP mode, so `--settings`, `--model`, `--effort`, `--agent` and `--add-dir` go to `session/new` options and other flags to `extraArgs`, restricted agents keep only the named flags, model probes run per agent arguments, and editing the arguments resets the saved model and effort (#233)

## v2.3.0 (2026-12-10)

### Features

- **design**: a new Design tab designs screens with the owner and with agents on an infinite canvas backed by the daemon (new `mango-design` crate), shared live by desktop, phone and agents: projects, virtualized pages and layers, library components, assets, breakpoint frames with Play preview, version history, undo and redo, and a Style inspector on desktop; a read-only view on mobile; and `design_*` MCP tools for agents (#228)
- **design**: Flex, Grid and Masonry layout, gradients, shadows, blur and blend modes, full typography, `--ds-*` design tokens bound to fills, spacing, radii, text and shadows, WebGL glass and custom GLSL shaders on one shared context, a pen tool with a vector editor and SVG import, and a Motion inspector with presets, triggers and spring easing (#229)
- **design**: an Agent tab chats with a persistent agent and attaches the design context to every turn, with built-in and custom skills and design system presets (Mango, Tailwind Neutral, Shadcn Slate, Apple HIG, Material 3, custom); Git sync links a repository, imports `.tsx` and `.jsx`, syncs pages to React and Tailwind, switches and creates branches, commits, pushes and opens a pull request through `gh`; PNG, SVG and TSX export; Figma import (clipboard, SVG, link) and Copy for Figma (#230)
- **apps**: Mango Apps are small web apps built by agents or the owner, stored per machine by the daemon (new `mango-apps` crate) and run in a sandboxed frame with no network access in a new Apps tab on desktop and mobile; a `window.mango` bridge gives them storage, the theme and owner-confirmed agent messages, and agents manage them with `app_list`, `app_get`, `app_create`, `app_update` and `app_delete` (#226)
- **bots**: Composable chat UI becomes Generative UI, with its own Settings tab (one switch per machine) and BoardUI cards for weather, places maps, questionnaires whose answers go back to the agent, area, bar and ranked charts, progress, stat cards and callouts; the renderer, charts, weather and the map load lazily (#224)
- **bots**: a sent message can be edited in place; saving rewinds the chat to that message and resends it with its original attachments, and a Copy button sits next to Edit on user messages (Bots protocol 17, so desktop, iOS and daemons update together) (#227)
- **tools**: `mango-orchestration` sends workers to the best provider available on the machine (`claude`, `codex`, `opencode`, `antigravity`, `gemini`, `cursor`, `vibe`, skipping providers disabled in `providers.toml`), and an optional `~/.config/mango-tools/orchestration.json` roster replaces the built-in tables on every harness (#222)

### Fixes

- **bots**: the agent chat composer has two rows (a full-width text area over a toolbar with attach, the model and effort menu and Send), and the transcript stays pinned while typing, stays put when scrolled up and glides to the bottom on send (#223)
- **tools**: conversation state is written atomically and damaged state files are tolerated, so concurrent hooks no longer corrupt it or crash every later hook and `mango-tools --stats` (#225)
- **desktop**: the sidebar section tabs (Agents, Tasks, Apps, Design) are icon-only with an accessible label and a tooltip, on desktop and in the mobile drawer (#231)
- **desktop**: the iOS app compiles again; Figma import by link stays on desktop (#232)

## v2.2.2 (2026-12-10)

### Fixes

- **bots**: each run of two or more consecutive tool calls and thoughts in an agent reply collapses into one `ToolStack` row on desktop and mobile, with settled/total progress while running, a failed count, and rows that expand in place; a single tool call or thought keeps its own row (#220)
- **bots**: collapsed tool rows mount at their settled height, so switching agents no longer bounces the row height or the transcript scroll height, and historical replies render without replaying the blur entrance (#220)

## v2.2.1 (2026-12-10)

### Fixes

- **bots**: Claude Code agents leave `auto` permission mode after `session/new` (`bypassPermissions` for unrestricted agents, `default` for restricted ones), so gateways that lack Anthropic's safety classifier, such as `api.z.ai`, no longer refuse every action (#216)
- **bots**: a compaction or fresh session clears the earlier messages from the chat on desktop and mobile; the compaction notice and later messages stay, and a manual Refresh shows a fresh-session notice right away (#217)
- **desktop**: long agent chats are virtualized so only the visible rows stay in the DOM, tool calls start collapsed to one line with their input and output on demand, and the composer drops the Queue and Steer buttons (the Send arrow queues while an agent replies, Steer stays on queued messages) (#218)

## v2.2.0 (2026-12-10)

### Features

- **bots**: persistent agent chats sync live across devices through the daemon `Watch` stream (owner messages, settled replies, turn start and end, and queue state, with a snapshot for new watchers) (#213)
- **bots**: messages sent while an agent replies are queued in order and run after the turn; Steer cancels the turn in flight and sends the message next, and each queued message can be steered or removed, on desktop and mobile (Bots protocol 16) (#213)
- **bots**: every chat starts a fresh session after a Mango update or a change to the daemon-owned instructions, marked with a compaction notice; visible history stays (#213)
- **desktop**: agent chat attachments show as BoardUI `composer-attachments` tiles with thumbnails and file-type tiles, and tool calls show as BoardUI `web-search` and `task-list` trails with a "Show input and output" disclosure (#214)
- **mobile**: iOS compresses oversized videos (such as screen recordings over 12 MiB) on the device before sending them to an agent, through the new `tauri-plugin-mango-media` plugin; clips that cannot fit are refused before encoding (#212)
- **desktop**: agent replies render GitHub-flavored Markdown (inline code, bold, lists, links, fenced code and tables) while they stream (#211)

### Fixes

- **mobile**: the chat no longer leaves a void above the header when the keyboard moves, never pans sideways on long URLs, code or tool output, and no longer snaps back to the bottom while the owner scrolls up (#211)
- **desktop**: `serde_json` builds on every target, so the iOS app compiles again (#212, supersedes #210)

## v2.1.0 (2026-12-10)

### Features

- **bots**: persistent agents run over ACP again for exactly four providers, Claude Code (`claude-agent-acp`), Codex (`codex-acp`), Antigravity (`agy acp`) and OpenCode (`opencode acp`), with extra args, NeedsLogin and NotFound handling; the Tasks board, scheduled tasks, worker tools and trust are kept (#208)
- **desktop**: the agent chat is rebuilt on BoardUI Pro on desktop and mobile with history, streamed replies, stop, refresh session, per-agent drafts, image, video and file attachments, reasoning and one row per tool call (#208)
- **bots**: the composer has a model and effort menu fed live by the ACP session (`configOptions` or `availableModels`), applied through `session/set_model` or `session/set_config_option`, saved per agent and re-applied on every fresh session; the effort section hides when the model offers none (#208)
- **bots**: idle chats auto-compact after `[bots] idle_compact_minutes` (default 30, 0 disables) and the next session starts with a wake-up directive to re-read knowledge (`knowledge_for` / `knowledge_search`), saved memories and live workers (#208)
- **desktop**: composable chat components through the `render_ui` tool (images with lightbox, screenshots, carousels, videos, metrics, tables and callouts) controlled by the `Composable chat UI` checkbox in Settings > Providers > Chat, default on (#208)
- **desktop**: messages from other agents (`message_bot`), agent reports, compactions and scheduled runs show as compact centered notices with the sender's animated avatar (#208)

### Removals

- **desktop**: the New agent entry is removed from the menu, command palette, tab strip, shortcuts and mobile; New terminal, New worker and New persistent agent remain (#208)

### Fixes

- **notifications**: notifications fire only for agent replies to the owner, not for turns triggered by worker reports (#208)

## v2.0.0 (2026-12-09)

### Features

- **desktop**: the app is rebuilt on the BoardUI design system: semantic light and dark tokens with a system theme option, an orange accent, BoardUI Button, Input, Chip, Dialog and Menu primitives across the sidebar, dialogs, menus, settings and mobile, and vendored BoardUI component sources instead of the old hand-rolled styles (#203)
- **desktop**: agent avatars are now BoardUI `agent-avatar` canvases: nine silhouettes and nine colors in the New and Edit agent dialog with a live preview, expressions that follow the agent state and a hop-and-turn animation on entering working; legacy stored shapes and colors keep rendering through a deterministic mapping (#205)
- **tasks**: a persistent Tasks Kanban board: work tasks in `backlog` / `in_progress` / `review` / `done` with priority, owning agent and assigned worker, an `Agents` | `Tasks` tab row in the sidebar and mobile drawer, an agent filter, search, pointer drag plus a keyboard "Move to" menu, and the scheduled tasks of every agent (enable switch, Run now, Edit, Delete, New) in one view; agents get `task_list`, `task_create`, `task_update` and `task_delete` MCP tools scoped to their own tasks and workers, and clicking a live worker jumps to its terminal (#204)
- **desktop**: persistent agents get a floating browser mini-window anchored top-right of the agent body: it shows the live read-only browser feed while the agent browser display is running and a static miniature when it is off, and clicking it opens the screen dialog; the View screen header button and Actions item are removed (#202)
- **usage**: subscription usage shows the Vibe plan monthly allowance read from the Mistral billing budget API with the `mistral-api-key` vault entry, reset times more than 7 days away show an absolute date, and the unused `mistral` kind is removed (#188)

### Fixes

- **bots**: the built-in agent prompt now tells agents they can use the owner's mango vault themselves (`mango secret ls`, `mango secret run`) before asking for credentials, and describes direct browser use instead of bare tool names (#191)
- **mobile**: the terminal fits its slot again after returning to the app (the initial fit now measures the xterm slot instead of the padded container), and the composer Send pastes the text (bracketed when supported) and sends Enter as its own chunk 300 ms later, so Ink-style TUIs execute it instead of leaving it in the input line (#193)

## v1.12.0 (2026-12-08)

### Features

- **desktop**: clicking or tapping a file path or OSC 8 `file://` link in a terminal opens the file on this device: local paths open with the system opener, remote files stream over the Mango connection into the app cache first (512 MiB cap), and iOS presents them through the new `tauri-plugin-mango-open` with Open in, Save to Files and Share (#200)
- **mobile**: the app reopens on the last shown agent (or the first available one), and a Reconnect action appears in the offline banner, the drawer and the desktop Machines settings; QUIC connect, list probe and daemon commands now time out so a half-open connection after iOS suspends recovers on its own (#199)
- **tools**: `mango-orchestration` worker and bot prompts drop the ALL-CAPS boosters, give a short reason per rule, make native subagents optional helpers with one diff review before the PR, and pin the Claude 5.5 models (#196)

### Removals

- **desktop**: the dictation feature and the `mango-dictation` crate are removed, along with its overlay, commands and Settings section; a leftover `dictation.toml` is ignored (#197)
- **desktop**: the Files browser and every file and media preview are removed on desktop and mobile; terminal drag-and-drop paste is unchanged (#200)

### Fixes

- **bots**: agents no longer show phantom unseen dots: output echoed within 1s of input, paste, resize or attach does not count as activity, seen is marked on open, on activity and on leave (mobile too), and a device's first sighting baselines seen (#198)
- **mobile**: tapping a hard-wrapped URL opens the whole URL, OSC 8 hyperlinks open, and in mouse-tracking apps a tap on a link opens it (#200)
- **session**: a long waiting-prompt excerpt keeps its tail, so the prompt line itself is never cut off (#196)

## v1.11.0 (2026-12-08)

### Features

- **bots**: Antigravity (`agy`) as a persistent-agent provider: the New persistent agent dialog offers it wherever `agy` is on the daemon's login shell PATH, launching the unmodified interactive CLI with the profile bypass flag and reasoning effort, the mango tools injected as one MCP server, and a per-agent isolated HOME that symlinks agy's own auth files (#194)

## v1.10.2 (2026-12-06)

### Fixes

- **bots**: `create_agent` resolves the requested program through provider ids and aliases, so `claude-code` launches the `claude` binary, and an unknown program is refused before the session is created with a clear "not on the login shell PATH" error instead of a failed holder launch (#189)

## v1.10.1 (2026-12-05)

Desktop, iOS and daemon must be updated together: the bots protocol is now version 13.

### Features

- **bots**: every agent CLI (claude, codex, vibe) always starts with permissions bypassed, and claude skips its bypass warning so an agent never blocks on it (#180)
- **bots**: the agent menu keeps Scheduled tasks, View screen, Edit agent and Delete agent; History, Refresh session and Connect MCPs are removed (#184)
- **bots**: the create and edit dialog drops the effort selector, instructions, memory and prompt switches and adds an Additional parameters field appended to the CLI launch; owner `--settings` for claude are merged into a private settings file (#184)
- **bots**: an agent always answers its workers' trust, permission and login prompts and pre-accepts workspace trust, and `create_agent` takes `trust: false` to opt out (#184)
- **desktop**: the + buttons (sidebar, tab strip, command palette and mobile) offer New agent or New terminal, and the sidebar menu adds New persistent agent (#184)

### Removals

- **bots**: Composio and the per-agent local MCP layer are removed; the agent CLI loads MCP servers from its own config beside the `mango` server (#184)
- **tools**: stop hooks are removed from `@mango-ade/tools`; session rules and per-turn reminders stay (#181)

### Fixes

- **desktop**: a daemon refusal to split a pane keeps the connection instead of showing "connection lost, reconnecting"; an agent's own terminal can never be split and the owner can split a worker (#183)

### Documentation & Tooling

- **ci**: Rust tests run on cargo-nextest, vitest gets isolated per-worker storage, and the timeline test flake is fixed (#185, #186)
- **ci**: a job blocks AI attribution in PR commits, title and body (#182)

## v1.10.0 (2026-12-05)

Desktop, iOS and daemon must be updated together: the bots protocol is now version 12.

### Features

- **bots**: each bot is a terminal session running a coding-agent CLI (claude, codex or vibe) in place of the chat; settings and instructions load when its terminal spawns, Mango tools reach the CLI through an injected `mango` MCP server, and scheduled tasks, worker reports and messages from other bots are pasted into the terminal (#178)
- **bots**: old chat history stays read-only in a History dialog in the bot header menu (#178)

### Removals

- **bots**: the ACP engine, the chat UI, per-bot model selection (the model is picked inside the CLI), `show_artifact`, the desktop keep-alive and the bot reply push notification are removed (#178)

### Fixes

- **bots**: GLM accepts effort and lists its real efforts (#177); the terminal runtime in #178 supersedes this path for the Z.ai provider

## v1.9.0 (2026-12-04)

### Features

- **bots**: each bot drives its own headful Chrome through `patchright-core` over CDP, with a persistent per-bot profile at `<state>/bots/<id>/browser-profile`, stealth launch flags and a shared screen dialog where the owner can watch, take control and release it; the DevTools port binds to 127.0.0.1 without authentication (#176)
- **bots**: bots get full owner-level access to the vault through `mango secret` (list, reveal, run, fill, add, update, delete); every other service still refuses bot callers (#171)
- **desktop**: the usage bar hides providers whose latest read failed and adds a Z.ai provider that reads the coding plan quota with the `zai-api-key` vault secret (#175)

### Fixes

- **bots**: the CLI inside a bot shell finds the daemon socket at `/run/user/<uid>/mango/mango.sock` when the scrubbed bot environment has no `XDG_RUNTIME_DIR` or `MANGO_SOCK`, so `mango doctor` and `mango secret` reach the daemon (#171)
- **bots**: the bot model picker lists a provider's own models instead of the shared ACP driver list (#174)

## v1.8.1 (2026-12-04)

Desktop, iOS and daemon must be updated together: the bots wire format changed in this release (protocol version 11).

### Features

- **bots**: per-bot Automated tasks are replaced by scheduled agent prompts the daemon runs as normal bot turns on a manual, interval (60 s to 366 days) or 5-field cron schedule; missed slots are skipped instead of replayed, runs queue while the bot is mid-turn, and old Composio tasks migrate to prompts that call `composio_execute` (#169)
- **bots**: bots manage only their own tasks with the new `schedule_list`, `schedule_create`, `schedule_update`, `schedule_delete` and `schedule_run` tools, and the owner panel is now Scheduled tasks on Desktop and Mobile with create, edit, enable, run now, status and last output (#169)

## v1.7.0 (2026-12-03)

Desktop, iOS and daemon must be updated together: the bots wire format changed in this release.

### Features

- **bots**: bots use the local MCP servers the owner enables for them, over stdio and streamable HTTP, through the new `local_mcp_list` and `local_mcp_call` tools with the same approval path as other bot tools (#155)
- **bots**: bundled providers give a bot the coding agent's native toolset by default (`restricted = true` in `providers.toml` restricts it again), plus `rename_agent`, a per-worker `gh_user` for `create_agent`, and bots can clear their workers' interactive prompts (#157)
- **bots**: a bot can work in a chosen project folder (`BotSpec.workspace`), used as its ACP session directory and as the default path for knowledge tools and `create_agent` (#151)
- **bots**: the bot chat shows every tool call as its own line with its own Input, Output and Error dropdown, never condensed (#152)
- **install**: `install.sh` installs `mango-tools`, `mango-mem`, `mango-wiki` and the orchestration rules from the release's `mango-tools.tgz`, with `--no-tools` to opt out (#154)

### Fixes

- **bots**: local MCP servers found in config files are listed apart from the Composio catalog, with redacted targets and no inferred toolkit (#153)

### Documentation & Tooling

- **tools**: bump `@mango-ade/tools` to 0.5.0 (#150)

## v1.6.0 (2026-12-03)

### Features

- **bots**: bots orchestrate their own terminal workers (`owner_bot` ownership, bot tools scoped to the bot's workers, configurable live worker limit, workers stay leaves under their bot), and the sidebar merges bots and agents into one Agents list on Desktop and Mobile (#145)
- **bots**: accept every file type as a real attachment, stored in the bot workspace and sent as an embedded ACP resource or a resource link, with file chips on Desktop and Mobile (#146)
- **bots**: the bot base prompt and per-turn reminder are daemon constants, hidden and not editable; instructions start empty; new knowledge tools (`knowledge_for`, `knowledge_search`, `knowledge_get`, `knowledge_save`) over `mango-mem` and `mango-wiki` (#148)
- **tools**: add the `mango-wiki` CLI sharing its store with `mango-mem`, worktree-aware project keys, a session-start brief and a worker inbox hook for Claude Code and Mistral Vibe, and a Vibe adapter (#147)

## v1.5.1 (2026-12-02)

### Features

- **hosts**: add multi-host support across Desktop and Mobile (`[[hosts]]` alongside `[host]` in `config.toml`) and a Desktop Tailscale remote access toggle (`[local] remote_access`) so macOS and Linux machines can be monitored simultaneously from Mobile (#143)
- **protocol**: add non-blocking protocol and family version compatibility with dual-version `Calls v1` + `v2` daemon routing, automatic `Calls v2 -> v1` client fallback, and dismissible compatibility notices on Desktop and Mobile (#141)
- **voice**: add Mistral Voxtral TTS/STT voice call support, keep the bot Call button always visible on Desktop and Mobile, and speak immediate acknowledgments (`CallEvent::SpokenUpdate`) before slow tool turns (#139, #142)
- **sidebar**: keep parent agents in the `Working` section whenever any descendant worker is working on Desktop and Mobile (#140)

### Fixes

- **voice**: fix WKWebView voice call playback via Web Audio API `AudioContext` decoding, `data:` URI fallback, and CSP `media-src` (`'self' data: blob:`) (#139)

### Documentation & Tooling

- **tools**: remove `bun-tools` (`mango-tools run`) from `@mango-ade/tools` and docs (#138)

## v1.5.0 (2026-12-02)

### Features

- **dictation**: add system-wide speech-to-text dictation (`crates/mango-dictation`), macOS non-activating floating overlay window, local Parakeet TDT 0.6B v3 INT8 ONNX transcription with idle RAM unload, cloud OpenAI-compatible STT providers, and `Settings > Dictation`
- **bots**: add two-way in-app bot voice calls (`FamilyId::CALLS = 10`, desktop and iOS call overlay, `Settings > Voice` provider/voice testing, TTS/STT turns) and bot compaction durability
- **updates**: add one-click macOS `Mango.app` bundle self-update and fail-closed in-place daemon auto-updates (`FamilyId::UPDATE = 9`, `SHA256SUMS.txt` verification, POSIX `exec` restart preserving live `mango holder` sessions, calm `Updating` reconnect state, and `Settings > Updates` controls)
- **browser**: broadcast `SessionEvent::BrowserOpened` to auto-open an agent's primary browser tab on `open_url`, fix `+ -> New browser tab` primary-tab handling, and clarify interactive browser login guidance in `skill/mango/SKILL.md`
- **terminal**: add client clipboard access via OSC 52 read/write (suppressed during snapshot replay, UTF-8 safe, size-capped) and native terminal selection copy (`Cmd+C` on macOS, `Ctrl+Shift+C` on Linux/Windows, and native copy events) backed by Tauri `clipboard_read_text` / `clipboard_write_text` commands across macOS, Linux, Windows, and iOS with `navigator.clipboard` fallback
- **mobile**: move mobile bot actions into a desktop-style header menu

### Fixes

- **session**: add built-in agent bypass-permission launch defaults, prevent trust and permission prompt hangs, and notify bots when agent sessions enter the waiting state
- **ios**: avoid deallocating the `UIApplication` delegate in `MangoPushPlugin` and specify unit return type in `run_mobile_plugin` for Rust 2024
- **docs**: clarify `mango send` inbox-only semantics in `skill/mango/SKILL.md`

## v1.4.0 (2026-12-01)

### Features

- **push**: add server-side Apple Push Notification service (APNs) delivery backend (`FamilyId::PUSH`, SQLite device store, ES256 JWT signing with 50-minute caching, HTTP/2 delivery, automatic stale-token pruning, and daemon hooks for main agent sessions and bots)
- **ios**: add native APNs remote push registration, entitlements, forwarding `UNUserNotificationCenterDelegate` plugin (`tauri-plugin-mango-push`), `FamilyId(8)` RPC device sync, and agent/bot notification tap routing
- **media**: add automatic video/image compression and video review metadata crate (`crates/mango-media`) and `compress_attachment` Tauri command so oversized attachments (> 12 MB video / > 8 MB image) compress cleanly while under-limit files pass through untouched
- **attachments**: automatically compress oversized images (> 8 MB) and videos (> 12 MB) via native Tauri `compress_attachment` or client-side canvas fallback, proportionally fit multi-attachment budgets to 12 MB, attach video metadata context, and surface auto-dismissing compression notices in desktop and mobile composers

### Performance

- **transport**: pool and multiplex all desktop/iOS Host RPCs and streams over a single shared QUIC connection instead of opening a new UDP socket and TLS 1.3 handshake per request, and raise QUIC client keep-alive interval from 10s to 20s
- **ios**: pause background session polling and reconnect loops when the iOS app is backgrounded (`set_app_foreground`), add exponential reconnect backoff (1s to 30s) across session/watch/bot/attach/display loops, and use adaptive session polling intervals on iOS (3s active / 10s idle)
- **ios**: reduce mobile bot polling from 1.5s to 5s active / 15s idle, deduplicate unchanged `refreshBots` store updates, skip desktop-only mods, eager bot history preloading, and hover media scanning on mobile
- **ios**: pause `open-bot-avatar` canvas animations when idle or hidden, stop empty-state icon loop animation, share a single visibility-aware 30s clock timer (mounted in mobile drawer only while open), and pause timeline/Composio polling while hidden

### Fixes

- **bots**: add `close_agent` MCP tool and `Action::CloseAgent` end-to-end so bots can cleanly close agent sessions (and their subtrees) without hitting CLI caller restrictions
- **bots**: validate and resolve `create_agent` working directories so omitting `dir` inherits the parent session or project directory and refuses to silently default to `$HOME` or `/`
- **session**: wait for newly spawned agent startup output to settle and confirm paste writes to the PTY before sending Enter so initial `prompt_agent` calls are not discarded by TUI startup `TCSAFLUSH` or unbracketed paste races
- **bots**: sanitize HTML upstream error pages (Cloudflare 520/5xx) into concise messages, bound oversized provider errors, and automatically retry transient upstream failures with cancellable exponential backoff before failing a turn
- **mobile**: open `http://` and `https://` links from bot markdown replies and agent terminals directly in the system browser via `tauri-plugin-opener` without Streamdown's intermediate link-safety dialog
- **mobile**: preserve the Host bot list, active bot chat, cached messages, and composer drafts across transient disconnects and network switches, show an offline status banner while disabling network-dependent actions, queue bot messages locally while offline, and automatically resync history and flush queued sends upon reconnect
- **bots**: sanitize raw HTML/Cloudflare 5xx error pages (520/502/503/504) and timeouts into compact inline error cards with Retry and Dismiss, and add transient cold-load backoff retries with a recoverable mobile chat shell
- **mobile**: prevent horizontal drawer overscroll and lock vertical list scroll before horizontal drawer drag

## v1.3.1 (2026-12-01)

### Fixes

- **transport**: accept explicit `null` values for `Peer` and optional peer fields in `tailscale status --json` so the daemon binds its Tailscale QUIC listener reliably (#112, `1d81007`)
- **release**: unset empty `APPLE_*` secrets before running `pnpm --dir apps/desktop bundle` so ad-hoc macOS release builds succeed in GitHub Actions (#111, `7f6933d`)

## v1.3.0 (2026-12-01)

### Features

- **bots**: add default initial instructions and per-bot turn reminders with explicit user-priority override (#109, `05c64ef`)
- **bots**: support video attachment delivery and playback preview (#107, `003e3e3`)
- **bots**: replace loose header buttons with a single expandable actions menu (#106, `df1fdf0`)
- **bots**: collapse very long text blocks with `Show more` / `Show less` toggle (#105, `4716de4`)
- **bots**: add completion, report, and failure OS + in-app toast notifications and eager background chat preloading (#104, `c248ba9`)
- **bots**: add cross-machine bot discovery and messaging over Tailscale QUIC (`mango bots list`, `mango bots send`, `bots` and `message_bot` MCP tools, multi-place routing) (#101, `a69322b`)
- **bots**: collapse consecutive repeated tool rows in chat (#98, `a983f28`)
- **bots**: reorder sidebar above Agents and add large responsive pinned bots grid (#103, `6282f34`)
- **bots**: scope Composio MCP connectors per bot with disconnect support (#96, `600b30b`)
- **bots**: group sidebar into `Waiting`, `Working`, `Done`, and `Idle` sections and track unseen indicator (#99, `565b42b`)

### Fixes

- **display**: fix embedded browser `@` input (Shift/Option/AltGr), canvas focus, and clipboard paste (#108, `a90053f`)
- **bots**: enable message text selection and polish composer focus UX (#102, `c41b8e0`)
- **bots**: implement sticky-to-bottom scroll for desktop and mobile chat (#100, `fc8d5c3`)

### Documentation & Tooling

- **release**: enforce mandatory `README.md` updates via `docs/release.md` and `scripts/release-check` (#97, `dfab091`)
- **tools**: bump `@mango-ade/tools` to `0.4.0` (`5eac492`)

## v1.2.0 (2026-12-01)

### Features

- **bots**: redesign desktop chat composer to Gemini pill layout (#95, `3281952`)
- **bots**: add stale-while-revalidate bot chat history cache (#94, `f0975e9`)
- **providers**: add multi-provider CLI support across Mango and `@mango-ade/tools` (`antigravity`, `claude`, `codex`, `opencode`, `cursor`, `gemini`) (#91, `6c6a0fa`)
- **install**: harden macOS codesigning, `install.sh`, and daemon diagnostics (#90, `ca26e1b`)
- **bots**: allow bots (`create_agent`) and CLI (`mango spawn-agent`) to spawn top-level agent sessions (#87, `8effc76`)
- **desktop**: replace `HaloInput` and `HaloButton` with shadcn `Input`, `InputGroup`, and `Button` (#92, `dc8423b`; #89, `d08bb00`)

### Fixes

- **session**: reconcile worker close and reconnect lifecycles (#93, `96f45d1`)
- **bots**: restore scroll position, FIFO queue ordering, and sidebar indicator (#88, `e97865b`)
- **tests**: avoid PATH-dependent `sleep` in fake Codex CLI script (`3005beb`)