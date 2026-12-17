# mango specification

Mango is an agentic development environment: a daemon that owns terminal sessions for agents, a CLI that agents use from inside those sessions, and client apps for macOS and iOS. This file records the decisions taken so far. It is the source of truth for every task.

## Goals

- Very low key-to-screen latency, low RAM, near zero idle CPU. These are measured in CI with fixed limits.
- Agents drive mango with shell commands and one skill. Mango knows nothing about any specific agent tool.
- Everything outside the daemon, the protocol and the session holder can be changed by the user through mods.

## Out of scope

- Compatibility with herdr.
- Passkeys, 2FA, TOTP.
- Several remote machines. There are exactly two places: Host and Local.
- Messages between a Local agent and a Host agent.
- Code editor, mod store, several users.
- Browser fingerprint spoofing, captcha solving, proxy rotation.

## Places

- Host: the VPS (Linux). Runs `mango daemon` as a systemd user service.
- Local: the Mac that runs the desktop app. Runs its own `mango daemon`, started by the app on first use.
- The two daemons never talk to each other. The app is a client of both and holds no session state.
- Local has displays and computer use only on macOS (headless Chrome, see Displays and computer use); Local on Linux has none.
- The iOS app connects to Host only.

## Components

One binary, `mango`, with subcommands.

- `mango daemon`: owns sessions, the message bus, displays, files, vault, bots, usage data. State in SQLite.
- Session holder: one minimal process per session that owns the PTY and keeps it alive. The daemon reconnects to holders when it starts, so a daemon update or crash does not end sessions or agents.
- `mango <command>`: the CLI. Talks to the daemon over a Unix socket. Every command accepts `--json`.
- MCP server exposing the same commands as tools.
- Desktop app: Tauri 2, React, TypeScript. macOS only for now.
- iOS app: Tauri 2, same React code base, mobile layout (slide-out sidebar drawer, pure-black session view and pill composer). Connects to Host only over QUIC/Tailscale; Host address is configured from onboarding or Settings and stored in the iOS app config directory.

## Protocol

- One versioned protocol shared by CLI, desktop app and iOS app. A client that meets a daemon with an incompatible version says which side to update.
- Network transport: QUIC, reachable only inside Tailscale.
- Client identity: the daemon asks Tailscale which device and user is connecting and accepts only the owner's devices. No login step.
- Terminal output travels as the raw byte stream. On attach or reconnect the daemon sends a snapshot of the screen state, then the live stream. Scrollback lives in the daemon; the client keeps a small window and asks for more.
- A client that stops reading falls behind. Once its queue of pending output is full, the daemon stops queuing output for it and ends its stream with a detached event after the output already queued; the client attaches again and gets a fresh snapshot. The desktop app reattaches without showing the session as lost.

## Sessions and agents

- A session is a terminal with a command, a working directory and a place.
- Sessions form a tree: a session may have a parent. A top-level session is an agent; sessions it creates are its children and live in the same place.
- A session may belong to a bot (`owner_bot`): the daemon sets it when a bot creates the session (its `create_agent` tool, or New worker from the bot's row in the app), and it is always created directly under the bot, with no parent session. Such sessions are the bot's workers. Workers are leaves for everyone but the owner: creating a session whose parent is a worker is refused when the worker itself or a bot asks, and the owner (the CLI or the app) may do it, which is how the app splits a worker's pane; a worker that needs helpers uses its own program's in-process subagents. A bot's own terminal is never split: creating a session under it, or placing a session beside it with a layout split, is refused whoever asks. Sessions the owner, the CLI or `mango session new` start belong to no bot. The bot is stored with the session and survives daemon restarts. The session family request `ListOwned` lists sessions with their bot; it was appended after `List`, which keeps its old shape for older clients, and an app that gets no answer to it from an older daemon shows every session without a bot.
- The daemon injects `MANGO_SESSION`, `MANGO_PARENT`, `MANGO_SOCK` and `MANGO_SESSION_KEY` into every session, `MANGO_BOT` into a bot's workers, and puts the directory of its own `mango` binary first on the session's `PATH`.
- A session's state (working, waiting, done or none) comes from three sources, first one that applies wins:
  1. A report by whoever runs in the session: `mango status working|waiting|done [text]`. It holds until the terminal shows the agent moved on: a working report ends when the terminal goes quiet after it, a waiting or done report ends when the terminal starts working after it. A new holder process (relaunch) ends every earlier report. Only a report carries a text. The daemon accepts a report from the moment the session is created, before its holder is ready, so a session whose first command is `mango status` keeps that report.
  2. The program's own report through OSC 7501 (the terminal agent status protocol). The holder answers the query `OSC 7501;?` with the states it understands and keeps the root record only (reports with an `id` are ignored): working = working, blocked and error = waiting, done = done, idle or clear = none. OSC 133;A drops a working or blocked record. The record belongs to the foreground process group that sent it and is dropped within a second when another group takes the foreground. While that group keeps the foreground, its record alone decides the state.
  3. Output activity: working after 5 output chunks each less than 700 ms after the previous one within 2 s; none again 5 s after the last such chunk. Output within 200 ms after input or a size change is an echo or a repaint and does not count. Activity never yields waiting or done.
- Limits: a program that neither reports nor redraws while working reads as none; a question asked without a report reads as none (the unseen dot still shows new output); a reporting program behind another foreground program (ssh, tmux, a wrapper) keeps its record until that program leaves the foreground.
- When the process of a session that reported a status exits, the session stays listed as done (no process) until it is closed. A session that never reported disappears when its process exits.
- Scrollback is persisted. After a host reboot the daemon restores the tree and relaunches each session with its original command.
- Closing a session can close its whole subtree in one step.
- Each session's holder listens on `holder.sock` in the session's state directory. When that path is longer than 103 bytes (the shortest socket path limit, macOS), the holder binds and the daemon connects through a new directory `/tmp/mango-<random>` (mode 0700) holding a symlink to the session directory; the directory exists only for that one bind or connect call. The daemon refuses a holder socket whose peer is another user.
- A session starts with the environment of the owner's login shell, as a new terminal window would have it: the daemon runs `$SHELL -l -i` on a pty in `$HOME` and takes its exported variables, so tools added to `PATH` in the shell startup files are found. Launch alias `env` comes next, then mango's own variables and `PATH` win as before. The daemon reads the login shell when it starts. A launch before that first reading has ended waits for it, however long the shell takes. Every later launch uses the last reading at once and never waits; when that reading is older than 60 seconds, the launch also starts one background reread (never more than one at a time). A `run` request (`HostRequest::Run`) uses the last reading's `PATH` too but starts no reread. So an edit to the startup files reaches new sessions without a daemon restart: the first launch 60 seconds or more after the last reading starts a reread, and sessions started after that reread ends have the edit (usually the second session started after the edit). An idle daemon runs no login shell after the first reading. Relaunching restored sessions after a host reboot also waits for the first reading, so the daemon listens up to one shell startup later. When the shell fails, prints no environment, or takes longer than 20 seconds (it is then stopped), sessions start with the last good reading, or the daemon's own environment when there is none; the daemon logs why once per run of failures, and `mango doctor` shows it on its `session env` line, which otherwise shows the shell, its startup time and the variable count.
- Closing a session ends every process started inside it, not only its main program: processes in other process groups of its terminal session (jobs, pipelines, programs that call `setpgid`), children that started a new session while their parent was still running, and on Linux every process in the session's systemd scope. They get SIGHUP, SIGTERM and SIGCONT, then SIGKILL after 2 seconds; `mango session close` (single or `--tree`) returns when they are gone. Only processes proven to belong to the session are signalled. On macOS a process that started its own session after its parent already exited cannot be found.

## Caller identity

- The daemon knows which session a local request comes from; it does not trust the session named in the request. Over QUIC the caller is always the owner (an owner device).
- A local caller is identified once per connection, from evidence in this order:
  1. its process tree: the connecting process or one of its ancestors is the root process of a live session, or a holder of this daemon (its own executable, started for that session's directory), which also covers a session whose holder the daemon has not connected to yet;
  2. its POSIX session: the root process of every session leads a POSIX session, which background and double-forked processes keep, also after the root process exits (the daemon remembers the root processes of ended sessions while it runs);
  3. its holder scope (Linux with systemd): every holder runs in its own scope named `mango-session-<id>-<random>`, which processes keep even after `setsid`; a process in the scope of a session that is no longer listed is refused;
  4. its display: processes in the cgroup slice of an agent's display are that agent, and processes in a bot's display slice are that bot;
  5. its session key: `MANGO_SESSION_KEY`, a random per-session value the CLI sends at connect. A key that matches no listed session is refused.
  A macOS daemon has only steps 1, 2 and 5: it has no holder scopes, and its displays are headless Chrome processes outside any session, so step 4 never applies.
  Evidence from a session wins over a bot's display: a session's process tree, POSIX session and scope are checked first. A bot's terminal and everything it starts, the mango MCP server included, are a session. Without any of these the caller is the owner. A process that ended before it was identified, or sits deeper than 256 processes, is refused, never the owner. The evidence is collected when the connection is accepted, before the handshake.
- The owner may do anything. A session:
  - creates, closes, renames, types into, resizes, attaches to and arranges only itself and its descendants (including descendants that exited and are listed as done);
  - reports status, sends messages and reads its inbox only as itself;
  - acts, opens URLs and opens the browser only on its own display; launching apps, closing, watching, controlling and resizing displays is for the owner;
  - fills secrets only into its own display, reveals them only as itself and never edits the vault;
  - never runs programs or installs skills through the daemon (host stats and skill status stay readable);
  - lists and reads every session and its timeline, lists displays and apps, and runs `mango doctor`;
  - never manages bots; only a bot's own terminal sends its tool requests, and only its workers report to it.
- A bot acts through its tools only: a bot tool request is served only when it comes from the bot's own terminal session. A process in a bot's display slice is that bot, and every request from it other than vault use is refused, in every family; the bot lists, reads, prompts and closes only its own workers through its tools, under the rules in Bots.
- A refused request fails with the reason; the CLI exits with code 1.
- Limits: this stops a confused or prompt-injected agent that uses mango commands and ordinary shell tricks (a forged `MANGO_SESSION`, a dropped key, `&`, `nohup`, `setsid` under systemd). It is not a sandbox between processes of one Unix user: such a process can read another session's key from its environment or spec file, and a process that leaves its process tree, POSIX session, holder scope and display slice together (`systemd-run --user`, or `setsid` on macOS and without systemd) and drops its key is taken for the owner. So is, without systemd, a background process of a session that ended before the daemon restarted, and a process left behind by a session whose holder an older daemon started. Taken for the owner, such a process may also watch, control and act on every display, including the owner's browser. Separate Unix users per agent would be needed for that.

## Messages

- Structured delivery through the daemon bus, never by typing into another session's PTY. Every message is stored. The one exception is a bot (see Bots), which prompts an agent by typing into its terminal the way the owner would.
- `mango send <session> <text>`, `mango send --tree <session> <text>`, `mango inbox [--wait]`, `mango inbox --last <n>` for message history.
- `mango read <session> --last <n>` prints the last lines of another session's terminal. It belongs to sessions, not to the bus.

## CLI sketch

```
mango session new [--parent <s>] --name <n> [--cwd <dir>] -- <command>
mango session ls | close [--tree] <s>
mango session rename <s> <name>
mango status working|waiting|done [text]
mango send [--tree] <s> <text>
mango inbox [--wait] [--last <n>]
mango read <s> --last <n>
mango layout split right|down <s>
mango browser open [--profile <p>] <url>
mango computer screenshot|click|type|key|scroll ...
mango secret ls | fill <name> | rm <name>... | run --env VAR=<name> -- <command>
mango mod check <dir>
mango doctor | update
```

Mango installs one skill that teaches these commands to agents.

## Desktop app

Main window, two zones only: a left sidebar and the terminal area.

```
┌─────────────────────────────┬────────────────────────────────────────────────────┐
│ Agents                    + │ terminal (tiling)                                  │
│ Pinned 1                    │                                                    │
│ ✳ Spin Cycle Showdown 17h ○ │                                                    │
│ ╰ ▭ hang-physics       2m ◌ │                                                    │
│ Working 1                   │                                                    │
│ ◕ Pip           ovh ›     ◌ │                                                    │
│ ├ ✳ auth-fix           1m ◌ │                                                    │
│ ╰ ▭ docs-pass          4m ○ │                                                    │
│ Done 1                      │                                                    │
│ ✳ Lyddia        ovh › 10m ● │                                                    │
│ Idle 6                      │                                                    │
│ >_ Personal     ovh   <1m ○ │                                                    │
│ >_ mango-ade    mac    2h ○ │                                                    │
│  Vault                      │                                                    │
│  Settings                   │                                                    │
│ ◍ ovh  ▣ 12% · ≋ 49% · ◎ 64%├────────────────────────────────────────────────────┤
│ ⌂ mac  ▣  8% · ≋ 61% · ◎ 30%│ Claude 41% · Vibe 16% · OpenCode 12% · Fal $3.20   │
└─────────────────────────────┴────────────────────────────────────────────────────┘
```

- Top of the sidebar, above everything else in it: the Mango logo and the word "Mango".
- The UI font is Inter, bundled with the app. Terminals use a monospace font.
- The app icon is the white Mango logo on a black tile.
- Sidebar title is "Agents". It is one list: bots and sessions without a bot are its top-level rows. Sections by state, titled in normal case with a muted count: Pinned, Waiting, Working, Done, Idle. A row moves between sections when its state changes: waiting goes to Waiting, working goes to Working, done goes to Done, no state stays in Idle.
- A bot row shows its avatar, name and place; clicking it opens the bot's terminal. Its workers sit one level under it, joined by the thin rounded tree line, and collapse with its chevron. A bot row is working when any of its workers or its terminal is working, else waiting when any of them waits, else done or idle from its terminal's state. Its context menu has New worker (the New agent dialog on the bot's place; the session is created as that bot's worker), pin or unpin, Edit and Delete; the Delete confirmation says how many worker sessions close with the bot.
- A session row is itself a session: clicking it opens its terminal. Workers are session rows exactly like other sessions. Children are nested under the session that created them, joined to it by a thin rounded tree line, and can be collapsed with the chevron. A row's context menu pins or unpins it and closes the session with its subtree.
- Row, left to right: program icon, name, then right-aligned: place label (host name or `mac`, agent rows only), collapse chevron (rows with children only), time since last activity, state indicator. The selected row has a rounded filled background. A display mark shows when the agent has a live display.
- A row's context menu also renames the session: Rename turns the name into an inline field; Enter saves, Escape or leaving the field cancels, an empty name is refused. The daemon trims every session name and refuses one without visible text (whitespace and invisible format characters do not count), longer than 128 characters, or with control, line separator or text direction characters, on create and on rename; the new name is stored and every client sees it on its next list.
- Closing a session from the app first shows a dialog that names it and, when it has children, says how many sessions close. Buttons Cancel and Close, and a "Don't show again" checkbox that applies when Close is pressed; the choice is kept across restarts, and the Settings section Agents has a switch that turns the confirmation back on.
- The selected row is the session shown in the focused pane of the terminal area, root or child, Host or Local. When that row is hidden under a collapsed row, the nearest shown ancestor is selected.
- State indicator: amber spinning partial ring = working, amber dot = waiting, blue dot = unseen output, green ring = done and seen, grey ring = idle.
- Program icon: the daemon reports, for each session, the name of the foreground program of its terminal and nothing else; it knows no agent tool names. The holder reads the terminal's foreground process group once a second and writes the leader's program name (argv[0], or the script name when argv[1] is an absolute script path whose shebang names that same interpreter) to a file in the session directory; `SessionInfo.program` carries it. The app maps names to icons in one table: known agent tools get their brand mark; shells and every other program get the terminal icon (Animate UI has a single terminal glyph).
- The body of the sidebar holds only the Agents list. Its header has a + that opens a menu with New agent, New terminal and New persistent agent (the dialog that creates a bot); New agent and New terminal open the same dialog (a terminal asks for a name, a place and a folder, has no provider or command field and starts the login shell). The tab strip + and the command palette offer New agent and New terminal too. Clicking a bot opens its terminal in the main area, clicking a session opens its terminal, and the selection follows what the main area shows. The list is virtualized.
- Bottom of the sidebar: Vault, Settings, then one row per machine: machine icon with a connection dot, name, then CPU (summed over cores), RAM and disk with their icons, read from that machine's daemon every few seconds while the window is visible. Values turn amber from 60% and red from 85% (CPU relative to cores). A machine that is not connected shows its state instead of numbers. Hovering a row opens a card with hostname, OS, uptime, cores and load, RAM and disk used and total, daemon version, address and state.
- The CPU value of a machine row is the usage of the whole machine, 0 to 100, not summed over cores; its color thresholds apply to that value.
- Settings screen, opened from the sidebar, with sections on the left: Skill (per machine, whether the mango skill bundled in the daemon is installed in each target folder and whether it matches, with Install or Update; the folder list is editable, default `~/.claude/skills/mango`), Machines (name, address, state, daemon and protocol version of each machine; the Host address and name are edited here and written to `~/.config/mango/config.toml`; a new address reconnects the app at once and closes the previous Host's panes, a new name only relabels the Host), Updates (app and daemon versions, a check against the GitHub releases of the repository, and a dismissible bottom-right popup on startup and periodically when a newer release is available).
- Every Settings section is a list of rows: a leading icon, a title, one muted detail line under it, and the control at the right end (switch, button, status badge or input). Rows sit under small group headings, split by hairlines, with no table header or grid borders. Each section in the left list has an icon.
- Footer under the terminal area: usage of the owner's subscriptions only. One footer for all panes. It is a mod zone.
- No top bar and no status bar. On macOS the window has no title bar: the window buttons sit on the brand row of the sidebar, left of the logo, and that row drags the window.
- Command palette (Cmd+K): jump to a session, create one, send a message.
- New agent dialog: name, place (Host or Local), directory, command. The directory field is a folder picker: a button that opens a search box over a list of folder names. It opens at the place's home (`~`) with the place's recent directories first. Picking a folder chooses it; the arrow on a row, Tab or Right opens it; Backspace on an empty search goes up one folder; "Use this folder" chooses the open folder. Hidden folders show only when the search starts with a dot. A typed path also works.
- The New agent command line is sent as the program and its arguments when it is plain words, so launch aliases apply; a line with shell syntax (quotes, `$`, `~`, pipes, redirections, globs, a leading `VAR=value`) runs through `sh -c` and gets no alias. A plain-word line must name a program; a shell builtin (`cd`, `exec`) or a script without a shebang line needs shell syntax or a shell session. An empty line opens a login shell.

Tiling

- Split right (Cmd+D), split down (Cmd+Shift+D), move focus (Cmd+Opt+arrows), zoom a pane (Cmd+Shift+Enter), resize by dragging borders, drag a sidebar row to an edge to open it there.
- Each agent remembers its layout.
- Agents can arrange the view with `mango layout`.
- Zoom the whole app with its terminals: Cmd+Plus or Cmd+=, Cmd+Minus, Cmd+0 resets (Ctrl on Linux); 70% to 150% in 10% steps, kept across restarts.

UI rules (hard)

- The main UI is built from Cult UI components (https://www.cult-ui.com), themed or modified. Where Cult UI has no component, shadcn/ui base-nova components (Base UI) themed like Cult UI are used. A custom component is allowed only when neither can do the job; each one is listed in the PR with the reason. The terminal view (xterm.js with the WebGL renderer) and the display video canvas are the known cases. The mobile session input uses AI Elements (https://ai-sdk.dev/elements) vendored into `components/ai-elements`, ported to Base UI with Animate UI icons and no Radix dependency. Bot avatars use the BoardUI agent-avatar.
- Icons come only from Animate UI's Lucide icons (https://animate-ui.com/docs/icons/lucide-icons). The one exception is the brand marks of agent tools in the program icon table: small monochrome SVGs from Simple Icons (CC0).
- Dense, dark by default, minimal. Short animations (dialogs, menus, sidebar rows, pane moves) are welcome around the terminal; nothing animates or scales the terminal content. Reduced motion is respected.
- Terminal bytes go from Rust to xterm.js through a binary channel and never through React state. Every terminal the owner opened stays alive in the app (xterm instance and attachment) until the session is closed or the app quits; only visible panes are in the DOM, and switching moves a terminal into view with no reconnect and no snapshot replay. Lists are virtualized.

Also in the app: paste an image or file into a session (uploaded to the session's place, path inserted), notifications when an agent waits or finishes with reply from the notification, a per-agent timeline (messages, state changes, computer use actions, secrets used).

Paste and links in the terminal

- Cmd+V (Ctrl+Shift+V on Linux) in a terminal reads the system clipboard in this order: copied files, then text, then image data. Text is pasted unchanged. Dropping files from Finder or a file manager onto a pane pastes them into that pane.
- Host session: each file, and image data saved as `paste-<unix ms>.png`, is uploaded in 1 MiB chunks to the daemon's pastes folder for that session (a new folder per paste, deleted when the session ends), then the uploaded paths are typed into the terminal. Local session: copied or dropped files insert their own paths; only image data is uploaded.
- Inserted paths are shell quoted (bare when every byte is in `A-Z a-z 0-9 @%+=:,./_-`, else single quotes), joined by one space, with no trailing space, as one terminal paste (bracketed when the program asked for it). A path with a control character is refused.
- All or nothing: if any file cannot be read or uploaded, nothing is typed, the started upload is aborted and the pane shows "Paste failed" with the reason for 6 seconds. A progress card shows during uploads. A paste during a snapshot replay is typed when the replay ends.
- Links: http(s) URLs, absolute paths, `~/`, `./`, `../`, paths with a `/` or a file extension (a `:line` or `:line:col` suffix is dropped), and OSC 8 hyperlinks (`file://` with any host name, which is ignored). Paths resolve against the session's launch directory and are checked on the session's place only when the line is hovered (at most 32 per line); only existing paths are links. A URL a TUI broke over rows with a newline at the right edge (the next row continues it after its indent) is one link. Cmd+click (Ctrl+click on Linux) opens a URL in the system browser and opens a file on this device: a Local path opens with the system opener (a folder opens in the file manager); a Host file is streamed over the Mango connection into the app cache (one folder per place and path, replaced on the next open, emptied when the app starts, at most 512 MiB) and opened with the system opener, or the iOS document viewer. Host folders and special files are not links. On iOS a tap opens a link; in an app that tracks the mouse, a tap on a URL or OSC 8 link opens it and other taps still go to the app. Known limit: a URL that ends exactly on the last column followed by a row of text is joined with that text.
- Hovering a link underlines it, shows the pointer cursor and a hint under the link (above it on the last rows) with what a click opens ("Open in browser", "Open file", "Open folder", or the target of an OSC 8 link) and the modifier (⌘-click on macOS, Ctrl+click on Linux). Nothing is underlined while the pointer is elsewhere. The hint hides when the pointer leaves the link, on a click that opens it, and when the terminal is shown again.
- Known limits: the middle-click and menu paste stay text only; relative paths use the launch directory, not the shell's current one.

## Tabs

- A tab strip sits above the terminal area and belongs to the selected agent. Its first tab is the agent's terminal layout (program icon, name, state indicator); it cannot be closed, and splits, zoom and `mango layout` work inside it as before.
- An agent on a place that runs displays has one Display tab: its virtual display, with its own Chrome on it. The tab is always there and cannot be closed. The app asks each place whether it runs displays and whether its display stack is ready (`mango doctor`'s display checks). The Host runs displays, and so does Local on macOS. A place without displays, or whose stack is not ready, shows no Display tab and no text about it.
- "View display" in the row menu and the pane menu opens the display of a child session as an extra tab in its agent's strip, labelled with the child's name. That tab has a close button while it is active.
- Clicking a session in the sidebar or the palette shows the terminal tab. An agent arranging the view with `mango layout` does not switch tabs.
- Tabs are saved with the workspace and survive a restart. A Browser tab saved by an older app opens as the Display tab of the same session.
- The display of a Host agent (Xvfb only) starts when the agent's session is created, so the Display tab never waits for it. Chrome starts when the Display tab first shows the display, or on the agent's first `browser` command. Measured on the Host: an idle display (its Xvfb framebuffer is always 2560x1600, the largest size) takes about 45 MB PSS and no CPU; Chrome takes about 390 MB. A display closed after 15 minutes idle starts again when its tab is opened, or with Start in the viewer.
- The viewer is one component for every Display tab: the picture keeps its aspect ratio at any size, reconnects after a network drop and streams only while it is on screen (a hidden tab, another screen or a minimized window stops the video). States: starting, live, reconnecting, closed (with Start), failed with the reason, and a message when the system has no H.264 decoder. The display takes the size of the viewer area: the viewer sends a resize when it connects and 200 ms after its area stops changing, and again on every reconnect. The size is in CSS pixels, at least 320x200 and at most 2560x1600 (a larger area keeps its aspect ratio), rounded down to even numbers. A maximized Chrome window follows the new size. When two viewers show one display, the last resize wins and the other picture is scaled to fit and sits at the top; space it does not cover shows the app background, never black bars. Take control sits in a bar at the top of the viewer, above the picture, so it never covers the remote screen.
- Take control in the viewer sends the owner's pointer, wheel and keys to the display and pauses the agent's input. Cmd on macOS is sent as Control. While control is held every key goes to the display; the owner releases it with the same button, by switching tab or by leaving the window. A dropped connection releases it. While a Display tab shows, only the palette and app zoom shortcuts work.

Notifications and timeline

- A system notification is sent when the state of an agent (a top-level session) changes to waiting or done, whatever its source, unless it is the focused pane of the shown layout while the window has focus and the terminals are shown. A report that only changes the text, a session seen for the first time and a child session send nothing. A change made while the app was disconnected is notified when it reconnects.
- Clicking the notification shows and focuses the window and opens the agent. While the agent's process runs, the notification has a Reply button that also opens a quick reply dialog; the reply is typed into the agent's terminal followed by Enter. An agent whose process ended has no Reply.
- Settings has a Notifications section with one switch, on by default, kept in the app. On iOS, local notifications request `UNUserNotificationCenter` permission and Settings shows the permission status when it is not granted.
- A pane's context menu opens the Timeline of its session: messages to and from it, its state changes, its computer use actions and the vault entries it used, oldest first, the last 500 entries, refreshed every 2 seconds. Host and Local work the same; Local has no computer use rows.
- The daemon records reported state changes (a `mango status` report whose state or text differs from the state shown at that moment, and done when the process exits unless done was already shown; a state derived from OSC 7501 or output activity is not recorded by itself), each successful computer use action of an agent display (a short description such as "type 14 characters" or "open https://example.com/path"; typed text and the userinfo, query and fragment of a URL are never stored, and a description is at most 200 characters) and each vault use by a session (`fill`, and `run` from inside a session, by entry name only). The session of a vault use is the one the client names, so these rows are self-reported and are not an audit trail. Messages come from the bus. The timeline of a session is deleted when the session is closed and kept while an exited session stays listed as done.

## Displays and computer use

- On Linux a display is a virtual X display (Xvfb). No KVM or GPU is needed. On macOS a display is a headless Chrome (below).
- The owner has one display. It is always alive; the desktop app does not show it.
- Each Host agent (top-level session) gets its own display when its session is created; a child session gets one on its first computer use action or when its display is viewed. An agent never moves the owner's pointer.
- A display starts at 1280x800. Only the owner resizes it (the `Resize` request of the display family); an agent's request is refused. A display keeps its size across a daemon restart.
- Everything graphical that belongs to an agent runs in its own cgroup (`systemd-run --user --scope`). Closing the agent's session kills the cgroup. An agent display with no action and no viewer for 15 minutes is closed (configurable).
- Chrome is the normal stable build, with a window, with a persistent profile. Profiles are named resources held by one Chrome at a time; without a named profile an agent gets an empty disposable one. The Chrome sandbox is never disabled silently.
- Agents act through OS level input (XTest by default), following the Anthropic computer use tool schema, exposed by CLI and MCP.
- An agent acts only on its own display; the daemon refuses an agent's request for another display (see Caller identity). The owner's display is reached only from the app.
- Video (H.264) is encoded only while someone is watching. The owner can take control, which pauses the agent's input.
- `mango doctor` reports what is missing. Without a ready display stack, the Display tabs show the reason instead of a picture; everything else works.
- Showing a Display tab starts Chrome on that display when no Chrome window is there. When the last Chrome window of an agent display closes or Chrome exits, the daemon starts Chrome again; if it closes again within 5 seconds of that restart, it is left closed until the next tab or `browser` command. `mango browser open` starts Chrome when it is not running. A request that starts Chrome on a display with no Chrome window answers once that window holds the keyboard focus, so input sent right after it reaches Chrome. The owner's Chrome uses a fixed profile directory of its own, outside the named profiles; an agent's Chrome uses the profile it holds, else a disposable one. Agents run as the same user and can read that directory, so this only keeps the CLI off it.

### Displays on macOS

- Each display (every agent, and the owner's) is its own headless Google Chrome, driven over the DevTools protocol on a pipe; no port is opened. Input (clicks, keys, typing, scroll) goes to the page through DevTools, not through the OS, so the Mac needs no Screen Recording or Accessibility permission and the owner's pointer and keys are never touched.
- A display starts on first use: an agent's first `browser` or `computer` command, or a Display tab. It does not start when the session is created, because an idle headless Chrome takes 180-400 MB (measured on an M3 Pro). Idle close is 15 minutes, as on Linux.
- A popup or new tab becomes the page agents act on and the viewer shows; when it closes, the page under it is shown again. JavaScript dialogs (`alert`, `confirm`, `prompt`) are accepted at once and written to the display's log.
- `Resize` sets the page size and restarts the video at the new size.
- A headless page has no address bar of its own, so the Display tab of an agent display shows a URL field while the display is live. Enter opens the URL in that page, in the profile the display holds. With several held profiles it uses the first by name, which on macOS restarts Chrome when the agent runs on another one. Text without a scheme opens as https, or as http for localhost and IP addresses. The Browser entry has no URL field.
- When the Chrome of a display exits, the display ends; it starts again on next use. Displays do not survive a daemon restart.
- Needs Google Chrome in /Applications or ~/Applications and ffmpeg with libx264 (`brew install ffmpeg`). ffmpeg is looked up on the login PATH first, so a Mango.app started from Finder finds Homebrew's. `mango doctor` names both.

## Bots

A bot is a terminal running a coding-agent CLI (claude, codex, vibe, ...), opened from its row in the Agents list. The bot view keeps its header (avatar, name, provider and effort, View screen and the bot menu) and shows the bot's terminal as its body; the owner talks to the CLI there directly. The bot orchestrates its own workers: it launches terminal sessions with the program, arguments and directory it chooses, delegates work to them and gets their reports in its terminal.

- Terminal: the daemon spawns the bot's terminal when it is first asked for (the bots family request `Terminal`, which the app sends when it shows the bot) and keeps it running. Editing a bot setting that reaches the launch and `mango bots clear <id>` (the bots family request `Clear`) restart it with the current settings and memory; deleting the bot or turning its provider off closes it. The terminal is a session owned by the bot; it is not one of its workers and is never listed by `agents`.
- Spawn: every spawn writes the bot's instructions (a daemon-owned base prompt, the bot identity, the soul, the owner's instructions when set, and the memory) to a private file under the daemon's state and starts the provider's command with its profile's arguments, then the bot's additional parameters. A profile (`claude`, `codex` or `vibe` in `providers.toml`) says how that CLI receives the instructions file, the mango MCP server and the effort level; instructions and secrets never appear in argv. The base prompt says that files are shared with the owner over the tailnet with Taildrop. The terminal starts in the bot's project folder when set, otherwise in its own private workspace.
- No model selection: Mango never picks or passes a model. The owner picks the model inside the CLI. The bot keeps an optional effort level from the levels its profile lists; the bot dialog has no effort selector and keeps what was stored.
- Delivery: scheduled tasks, messages from other bots (`<mango-bot-message>`), worker reports (`<mango-report>`) and alerts from a worker waiting for interactive input are pasted into the bot terminal and submitted with Enter, in order. A delivery waits while the CLI is not ready to read input and is retried every 3 s for up to 15 minutes; a scheduled task's run ends Succeeded with "delivered to the bot terminal" or Failed with the reason. No Stop hook or chat turn is involved.
- Worker prompts: a bot always answers its workers' trust, permission, login and question or choice prompts with `send_keys`, and a worker it creates with `create_agent` has its workspace folder trusted ahead of time; there is no setting for either.
- Workers: a session the bot creates belongs to it and sits directly under it; workers cannot start sessions of their own (see Sessions and agents). The bot sees and acts only on its workers: `agents` lists only them, and `prompt_agent`, `read_agent`, `wait_agent` and `close_agent` refuse any other session, including the bot's own terminal. `create_agent` takes no parent. A worker may `mango report` to its bot without being delegated work first; a report from any other session, or from the bot terminal itself, is refused. A bot has at most 8 live workers (sessions of it whose process runs); `max_workers` in the `[bots]` table of `~/.config/mango/config.toml` changes the limit, read when the daemon starts. The owner creates a worker for a bot with the bots family request `CreateWorker` (New worker in the app), under the same limit. Deleting a bot closes all its workers; restarting its terminal leaves them running.
- A bot has a name, an avatar (one of the nine BoardUI agent-avatar silhouettes, a hex color and optional eyes, one of the sixteen BoardUI expressions shown while the bot is idle, neutral when unset or unknown, while the working, thinking, waiting, blocked and done states keep their own expressions; a shape stored before the BoardUI avatar maps deterministically onto a silhouette and a stored hex color is kept), a provider, an optional effort level, a soul (its character), instructions (empty by default, never edited by the bot dialog), an optional project folder, additional parameters and a memory (short facts it or the owner saved, changed only through the bot tools). Instructions and memory stored before keep reaching the bot at every spawn. The bot dialog edits the name, avatar, provider, soul, project folder and additional parameters. Additional parameters are extra command line arguments stored per bot (empty by default), split like a shell line with quotes respected, never run through a shell, and appended after the profile arguments; the profile still adds its own flags, permission bypass included. Every `--settings` among them (also `--settings=`, inline JSON or a JSON file path, a relative path read from the bot's folder) is merged into one private settings file in the spawn directory that replaces the `--settings` the claude profile passes, so values never appear in the process arguments, the later owner file wins over an earlier one and the profile keys win over all of them, so the profile's permission settings stay; any other flag that repeats a profile flag is decided by the CLI, which usually takes the last one. Bots live in the daemon of one place and are listed per place. The chat history of bots from before terminals stays in the database; nothing shows or adds to it.
- Providers are data: a bundled `providers.toml` in the daemon, merged key by key with `~/.config/mango/providers.toml`. An entry names the command, its profile, its environment, vault entries passed as environment variables (`vault_env`, required; `optional_vault_env`, passed only when the entry exists) and an `install` line. The daemon knows no provider by name outside the profiles. A provider is usable when it is `enabled`, its command is on the `PATH` of the owner's login shell (or is a full path) and its required vault entries exist; its status is ready, turned off, not found (with the command and the install line), needs the vault entry (with its name) or the vault cannot be read. `CheckProviders` reads the login shell environment again, so a program installed into a new PATH directory is found without a daemon restart. The owner turns a provider on or off with the bots family request `SetProviderEnabled`; only the owner may send it (sessions and bots are refused). It writes `enabled` for that id into the owner's providers file and keeps the rest of the file, comments included. The New persistent agent dialog lists only ready providers (plus the provider of the bot being edited) and a Manage providers line that opens Settings.
- Bot tools (an MCP server the daemon passes to the agent): list its workers, create a worker, prompt a worker (types the text into its terminal as a paste and presses Enter; only workers that reported a status with `mango status` or are running a recognized coding agent CLI (a state read from terminal output does not count), never plain terminals; a worker whose terminal holder started before this feature must be restarted first), read a worker's last lines, wait until a worker's screen settles, close a worker, remember and forget facts, open a web page, take a screenshot, and act on the screen (click, move, type, key, scroll). Knowledge tools: `knowledge_for` (memory and wiki entries matching a path) and `knowledge_search` return summaries (id, description, type, paths, scope) and `knowledge_get` returns the full entry, `knowledge_get` (id, optionally `memory:`/`wiki:` prefixed), and `knowledge_save` (kind `memory` or `wiki`, with description, path globs and a markdown body). All four tools take a required absolute `path` (project directory or a file in it) that scopes the lookup or save; relative paths and values starting with `-` are refused, and positionals are passed after `--`. The daemon runs `mango-mem` and `mango-wiki` from the owner's login-shell PATH with `--json`, with a 30 s timeout and an output cap; a missing CLI is a clear tool error, and `knowledge_for`/`knowledge_search` still return the store that is available when only one CLI is installed. The tools are a mango MCP server (`mango bot-tools`) the CLI starts; the daemon knows the caller by its process and serves a call only from a bot's own terminal, so the owner, other sessions and workers are refused. The profiles only add that server and never block the CLI's own MCP configuration: claude gets it through `--mcp-config` without `--strict-mcp-config`, codex through dotted `-c mcp_servers.mango.*` overrides, vibe through `VIBE_MCP_SERVERS`, which vibe merges by server name with the servers of its config files.
- Browser (Host only): each bot gets its own display and a disposable Chrome profile. `browser_open` accepts only `http` and `https` addresses whose host resolves to public addresses; loopback, private, link-local and `.local` hosts are refused. Typing into the address bar, redirects and DNS rebinding are not blocked yet.

## Vault

- Purpose: an agent can use a password without the value entering its context. Nothing more.
- Entry: name, user, password, note. One vault per place, with "copy to the other place".
- `mango secret fill <name>` types the value into the agent's display. `mango secret run` injects it as an environment variable. `mango secret rm <name>...` (alias `delete`) deletes entries in order for the owner and bots, stopping at the first unknown name; a worker session is refused. No command returns the value to an agent. The daemon still answers a session's hand-built reveal request, because `mango secret run` reads the value from inside the session.
- The owner sees and edits entries in the Vault screen.
- Storage: encrypted file plus key file readable only by the owner's user. Always unlocked. This keeps secrets out of agent context; it does not stop a process running as the same user.

## Mods

- Config in `~/.config/mango/config.toml`: theme, fonts, key bindings, sidebar sections. Reloaded on save.
- UI mods in `~/.config/mango/mods/<name>/` (JS or TS). No limits: a mod may replace any view, including the terminal renderer. Performance of a mod is the user's responsibility. Reloaded on save; `mango mod check` validates.
- Daemon hooks: executables in any language run on events.
- Built-in views use the same mod API.
- The desktop app started with `--no-mods` runs without mods.
- Bundled mods: host usage (CPU, RAM, disk, per agent) and subscription usage (footer).
- Config, mods and templates are plain files that can be versioned.
- Launch aliases: the `[launch]` table of `config.toml` has one entry per program file name, `[launch.<program>]` with `args` (added right after the program; an argument already in the command is not added twice) and `env` (set for the session; mango's own session variables and PATH take precedence). The daemon of each place reads its own file at every session launch (create and relaunch), so an edit applies to the next launch without a restart; the stored and listed command stays what the caller sent. Only the program matches (`/usr/bin/x` matches `x`); a command run through a shell wrapper (`sh -c "..."`) is left alone. A missing file or table changes nothing; a malformed table starts sessions unchanged, is logged by the daemon and is shown by `mango doctor`. No entry ships with mango. `env` is for mode switches, not secrets (secrets go to the vault).
- Mod API: a mod folder holds `index.js`, an ES module whose default export is a function that receives the `mango` object (React, the mod's `[mods.<name>]` table from `config.toml`, `run`, host stats and details, settings) and returns its contributions: a filler for the footer zone or the machines zone (the last mod loaded wins a zone), usage providers and program icons (merged by key). Bundled mods load first, then user mods by name; a user mod with a bundled mod's name replaces it. User mods are served to the app from the mods folder through the `mod://` scheme, without a rebuild. A mod that fails to load, throws, returns unknown contributions or fails to render is listed with its error in Settings > Mods and counted in the footer ("1 mod failed", which opens that list); the rest of the app keeps working. Not built yet: TS mods, `mango mod check`, `--no-mods`, daemon hooks, per-agent usage.
- `run` asks a place's daemon to run a program (`HostRequest::Run`) with the session PATH, the home folder as working folder and no stdin, in its own process group, which is killed when the run ends; a run past 60 s or printing more than 1 MiB on a stream fails. It grants nothing a session does not.
- Subscription usage mod: `[[mods.subscription-usage.providers]]` entries with `id`, `place` (`host` or `local`) and optional `command` (list of words) and `name`. The ids `claude`, `antigravity`, `vibe`, `fal`, `daytona` and `zai` have a default command (vibe, fal, Daytona and Z.ai read their keys with `mango secret run` from the vault entries `mistral-api-key`, `fal`, `daytona` and `zai-api-key` of that place; vibe reads the Vibe plan allowance from the Mistral billing API); any other id needs a `command`, and an unknown id's command prints `{"items": [{"label", "text", "percent", "detail"}]}` (only `label` required). Read every 5 minutes while the window is visible; a value at 70% or more is amber, at 90% or more red. The footer is hidden when no provider is configured and no mod failed.
- A second icon exception: the provider marks of the subscription usage mod. Claude, Gemini (for Antigravity) and Mistral (for Vibe) come from Simple Icons (CC0), fal from LobeHub Icons (MIT); a provider without a licensed mark uses the dashboard icon from Remix Icon.
- Subscription usage sets itself up: each place is scanned when it connects, when Settings > Usage opens and on "Check again", through that place's daemon only: `run` with `command -v` for the known programs on the session PATH, and the names of the place's vault entries. Nothing runs while idle and no scan sends a paid request. A known provider is ready on a place when its program is there (`claude` for Claude, `agy` for Antigravity, `vibe` for Vibe, `curl` for fal, Daytona and Z.ai) and, for Vibe, fal, Daytona and Z.ai, the vault entry `mistral-api-key`, `fal`, `daytona` or `zai-api-key` exists on the same place. A ready provider is shown in the footer with no setup step (on by default). It reads on the first place where it is ready, Host before Local; when that read fails it reads on the next ready place, and Settings says where the shown reading came from.
- Settings > Usage: one row per known provider (icon, name, status, switch): "Showing from <place>", "<program> is not installed on <places>", "add the vault entry <name> on <place>" with an action that opens the Vault on that place with a new entry of that name, "Failed: <last error line>". Rows for hand-written providers and for custom commands, a form to add a custom command (name, place, one shell line run with `sh -c`, printing the `{"items": [...]}` format), and "Check again". The app writes `hidden = [<ids>]` (switched off; applies to every id) and `[mods.subscription-usage.commands]` `<name> = { place, command }` into `config.toml`, keeping comments and every other table. A hand-written `[[mods.subscription-usage.providers]]` entry wins over a command and over detection for its id. The footer is hidden when no provider is shown and no mod failed.
- Mod API: `mango.reload()` asks the app to load the mods again (the subscription usage mod calls it after a scan).

## Releases

- Every Mango version is published as a GitHub Release via a `v*` tag matching the workspace version. Pushing a `v*` tag runs `.github/workflows/release.yml` to verify the tag and publish the Linux and macOS CLI binaries (`mango-linux-x86_64`, `mango-macos-aarch64`), the macOS desktop app bundle (`Mango-macos-aarch64.app.zip`), and `SKILL.md`.

## Quality

- Automated measurements on every change, with limits: key-to-screen latency, app RAM with four visible terminals, idle CPU.
- One-line installer, `mango update`, `mango doctor`.

## Build stages

0. Repository skeleton and protocol. Done.
1. In parallel, one crate each, none touching the `mango` binary crate: sessions with holder; bus; displays and computer use; file service; vault; desktop app with Agents, terminal and tiling.
1b. One task: CLI commands for every service, composition of the services into `mango daemon`, the agent skill, and the app starting the Local daemon.
2. In parallel: Files UI; Vault UI; display video stream; mod API with the usage mods and footer; notifications and timeline; installer, doctor, measurements and MCP server.
3. iOS app.

Every service takes its state directory from the composer and keeps its own files there.

Later: per-agent changes view, port preview, agent templates, global search, resource limits per agent, computer use on Local.
