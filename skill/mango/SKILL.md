---
name: mango
description: Drive Mango from inside a terminal session - create child sessions, send and receive messages, report status, read another terminal, arrange the view, use a browser and the computer on your own display, and use secrets without seeing them. Use whenever MANGO_SESSION is set or the task mentions mango sessions, agents, inbox or secrets.
---

# Mango

Mango runs every agent in a terminal session owned by the `mango daemon`. Sessions form a tree: a top-level session is an agent, sessions it creates are its children. Drive everything with the `mango` command.

Inside a session the daemon sets:
- `MANGO_SESSION`: your session id.
- `MANGO_PARENT`: the session that created you (absent for an agent).
- `MANGO_BOT`: the bot that created you, when you are its worker; report with `mango report "$MANGO_BOT" "<message>"`.
- `MANGO_SOCK`: the daemon socket. `mango` reads it on its own.
- `MANGO_SESSION_KEY`: proves to the daemon which session you are. `mango` sends it on its own; never print, copy or change it.

The daemon knows which session you are and acts only for you: you create, close, type into and arrange only yourself and sessions below you, and you report status, send and read your inbox only as yourself. Changing `MANGO_SESSION` does not make you another session; the daemon refuses with exit code 1.

Session ids are numbers. `mango session ls` shows them.

## Commands

```
mango session new [--parent <s>] --name <n> [--cwd <dir>] -- <command>...
mango spawn-agent --name <n> --program <p> [--dir <dir>] [--parent <s>] [--prompt <text>] [--json] [-- <args>...]
mango session ls [--json]
mango session close [--tree] <s>
mango session rename <s> <name>
mango status working|waiting|done [text]
mango send [--tree] <s> <text>
mango report <bot_id> "<message>"
mango inbox [--wait] [--last <n>] [--json]
mango read <s> --last <n>
mango layout split right|down <s>
mango secret ls [--json]
mango secret run --env VAR=<name> [--env VAR=<name>]... -- <command>...
mango secret fill <name>
mango secret rm <name>...
mango browser open [--profile <p>] <url>
mango computer screenshot <file.png>
mango computer click [--right|--middle|--double|--triple] [--modifiers <m>] [<x> <y>]
mango computer move <x> <y>
mango computer drag <x1> <y1> <x2> <y2> [--modifiers <m>]
mango computer cursor
mango computer type <text>
mango computer key <combo> [--repeat <n>]
mango computer scroll up|down|left|right [--amount <n>] [--modifiers <m>] [<x> <y>]
```

- `session new` prints the new id. Inside a session the new session is your child; `--parent` may name only yourself or a session below you. The directory defaults to your current directory.
- `spawn-agent` creates a session for an agent program (with optional `--dir` / `--cwd`, `--parent`, `--prompt`, `--json`, and trailing args); outside a session it creates a top-level agent, and inside a session it creates a child under you (respecting tree isolation). Bots use the `create_agent` MCP tool for the same capability; a session a bot creates is that bot's worker, directly under the bot. To open the interactive OpenCode TUI on a model, a bot passes `program: "opencode"` and `args: ["--model", "provider/model#variant"]`; `create_agent` pre-creates the session on that model and launches `opencode --session <id>`. Never use `opencode run`, which is headless. The CLI `spawn-agent` does not translate `--model`. A bot's worker cannot start sessions: `session new` and `spawn-agent` inside a worker, or run by a bot with `--parent` naming a worker, are refused, and nobody can start a session under a bot's own terminal. Inside a worker, use your own program's in-process subagents instead.
- `session close --tree` closes the session and every session below it. It prints the closed ids. You can close only yourself and sessions below you.
- `session rename` changes the name shown in the sidebar and prints nothing. You can rename only yourself and sessions below you. The name is trimmed and needs visible text, at most 128 characters and no control or text direction characters; the same rule applies to `session new --name`. The MCP tool is `session_rename`.
- Mango reads your state from your terminal: your program's OSC 7501 reports, otherwise output activity (working while you print, idle when quiet). `status` wins until your terminal shows you moved on, and it is the only way to attach a text or, for a program without OSC 7501, to say `waiting` or `done`. Report `waiting` when you need the owner's input and `done` with a short result when you finish. When a session that reported exits, it shows as done until it is closed.
- `send` delivers a stored message to a session's SQLite bus inbox (`bus.sqlite3`) and wakes any caller currently blocked in `mango inbox --wait`; `--tree` delivers it to the session and all its descendants. `send` does NOT inject keystrokes into the target session's PTY; an interactive TUI (`agy`, `vibe`, `claude`) sitting idle at its prompt will NOT see or act on a `mango send` message unless it is running `mango inbox --wait`. Exception: a `claude` or `vibe` worker with `@mango-ade/tools` hooks installed gets `mango send` messages injected as context after each tool call (PostToolUse / `post_tool`), so a busy worker sees them mid-turn; an idle one still needs `mango inbox --wait`. To send follow-ups to an idle worker that is not waiting on `mango inbox --wait`, close the session and start a new Mango session in the same worktree with an updated brief. Never type into another session's terminal to talk to it. When a bot created your session (you are its worker), that bot may delegate tasks to your terminal once you reported with `status`; treat them like the owner typing. Bots never prompt sessions they did not create.
- `report <bot_id> "<message>"` sends a report back to the bot whose worker you are (a session the bot created). A report wakes the bot so it can tell the owner. Reports from sessions that are not that bot's workers are refused with exit code 1. Use `mango report` for findings, owner decisions, investigation results, deliverables, opened PRs, failures, blockers, and questions that need the bot or the owner; when in doubt, report. Only `mango report` wakes the bot, so never leave a question only in your terminal. Never send intermediate progress updates or chatter.
- `inbox` prints your unread messages once and marks them read. `--wait` blocks until at least one arrives. `--last <n>` prints the last n messages you sent (`to <id>: <text>`) or received, read or not, without marking anything.
- `read` prints the last n lines of another session's terminal.
- `layout split` asks the desktop app to open session `<s>` next to your own pane (right or down). It does nothing when your pane is not on screen.
- `secret ls` lists vault entries (name, user, note), never passwords.
- `secret run` runs the command with each password in the named variable. The value never prints and never enters your context; do not echo or log it.
- `secret fill` types the entry's user, Tab, and password into your display, where the focused field is. It does not press Enter.
- `secret rm` (alias `delete`) deletes vault entries in order and stops at the first unknown name. Only the owner and bots may delete; inside a worker terminal session the vault refuses with `only the owner may edit the vault`.

## Display (Linux host, or a Mac)

On a Linux host a top-level session gets its own virtual display when it is created; a child session gets one on its first `browser` or `computer` command, or when the owner views it in the app. On a Mac your display is a headless Chrome page that starts on your first `browser` or `computer` command, or when the owner views it, and it ends when that Chrome exits. The owner may resize your display at any time to fit his window, so take a new `computer screenshot` before you click instead of reusing old coordinates. On a Linux host, if you close Chrome, it is started again. It closes when the session ends or after 15 idle minutes. You only ever act on your own display. The owner can watch your display and your Chrome from the app at any time and take control; your input waits while he holds it.

- `browser open [--profile <name>] <url>` opens the URL in Chrome on your display and opens the browser tab in your session in the Mango desktop app. Always pass `--profile <name>` (for example `--profile <site>` or `--profile owner`) whenever cookies or login state must survive across navigations or future sessions; without `--profile`, the profile is disposable.
- When you need the owner to sign in, complete 2FA or a CAPTCHA, or interact with a website for your task, you MUST open the URL inside your own Mango browser first with `mango browser open --profile <name> <url>`. NEVER just paste a login URL in chat or terminal and ask the owner to click it: clicking a link opens the owner's local browser, not your Mango display, so your session never receives the cookies or login state.
- `computer screenshot` writes a PNG of your display and prints its size `<width>x<height>`. Look at it before you click.
- Coordinates are screen pixels from the top-left corner. `click` without coordinates clicks where the pointer is.
- `key` takes a combo such as `Return`, `ctrl+l` or `shift+Tab`. `type` types text as-is.
- `cursor` prints the pointer position `<x> <y>`.

Bots drive their browser with MCP tools instead: `browser_snapshot` reads the page as element refs (`e12`), `browser_act` runs a batch of steps in one call, `browser_flow` saves a multi-step task for the current site and replays it with new `{{params}}` and no model calls (passwords must be params), `browser_fetch` sends a same-origin HTTP request with the page's cookies, `browser_network` lists the page's recent XHR and fetch requests with credentials redacted, and `browser_page_tools` lists or calls the WebMCP tools the page offers.

## Patterns

Delegate and collect:
```
child=$(mango session new --name tests -- sh -c 'make test; mango send "$MANGO_PARENT" "tests exit $?"')
mango inbox --wait
mango session close "$child"
```

Delegate one worker session per task in separate git worktrees (pre-trusting each worktree for `agy`), collect reports via `mango inbox --wait`, send follow-up fixes via `mango send` ONLY if the worker is actively waiting on `mango inbox --wait` or is a busy `claude`/`vibe` worker with `@mango-ade/tools` hooks (otherwise close the idle session and launch a new one in the same worktree with an updated brief), and clean up worktrees, branches, and caches afterwards. Never split plan, build, and review of the same task into separate Mango sessions:
```
git worktree add ../wt-a -b feat/a develop
git worktree add ../wt-b -b feat/b develop
w1=$(mango session new --name a --cwd /abs/path/wt-a -- agy --model <model> --settings '{"trustedWorkspaces":["/abs/path/wt-a"]}' -i "Read your brief at /abs/path/brief-a.md and start.")
w2=$(mango session new --name b --cwd /abs/path/wt-b -- agy --model <model> --settings '{"trustedWorkspaces":["/abs/path/wt-b"]}' -i "Read your brief at /abs/path/brief-b.md and start.")
mango inbox --wait
mango session close "$w1" && mango session close "$w2"
git worktree remove ../wt-a && git worktree remove ../wt-b && git worktree prune
git branch -d feat/a feat/b && rm -rf /abs/path/scratch-or-caches
```

Put the reporting rule (`mango status working|waiting|done`, `mango send "$MANGO_PARENT" ...`) and PR/evidence expectations inside each brief file. Each worker owns recon, skills, planning, coding, review, checks, and PR end-to-end inside that single session and may delegate only with native subagents, never nested `mango session new` or external CLI agents. Never merge PRs by default unless explicitly asked.

Answer the session that wrote to you: messages show `from <id>: <text>`; reply with `mango send <id> <text>`.

Use a password:
```
mango secret run --env DB_PASSWORD=staging-db -- psql "host=db user=app"
```

Log in on a page with a vault secret:
```
mango browser open --profile example https://example.com/login
mango computer screenshot /tmp/login.png
mango computer click 640 410
mango secret fill example-login
mango computer key Return
```

Ask the owner to sign in interactively (OAuth, 2FA, CAPTCHA, or no vault secret):
1. Run `mango browser open --profile <name> <url>` to load the page on your display and open the browser tab in your session in the Mango desktop app. Never just paste the link in chat for the owner to click.
2. Run `mango computer screenshot /tmp/page.png` and inspect it to confirm the login page loaded cleanly (not an error or blank page).
3. Tell the owner the page is open in your session's browser tab, ask them to switch to your browser tab and click **Take control** to sign in, and run `mango status waiting "Waiting for login on <site>"`.
4. Wait for the owner to confirm they signed in; do not loop or repeatedly prompt them before they respond.

## Generative UI (bots)

When **Generative UI** is on for a machine in the desktop app's Settings > Generative UI (on by default), this rule is mandatory for every Mango bot on it: whenever you present evidence, structured results or anything visual in the chat, call the `render_ui` MCP tool instead of pasting file paths, raw markdown tables or links. Keep the text reply short around the card. When the setting is off, the rule is dropped from the bot's system prompt and plain text replies are fine.

`render_ui` takes one card per call, rendered with BoardUI components:

| kind | fields |
|---|---|
| `image` | `src` (required), `alt`, `title`, `caption` |
| `carousel` | `items` (required): media items `{ src, alt, title, caption, kind: "image" \| "video" }`; `title` |
| `video` | `src` (required), `poster`, `alt`, `title`, `caption` |
| `metrics` | `items` (required): `{ label, value, delta, tone }`; `title` |
| `table` | `columns` and `rows` (required, every row as wide as `columns`); `title` |
| `chart` | `chart` (`area` up to 6 series, `bar` 1 or 2 series with the second drawn as a line, `ranked` 1 series), `labels` and `series` `[{ label, values }]` (one value per label) required; `title` |
| `progress` | `steps` (required), `completed` (steps done), `title` |
| `callout` | `title` and `body` (required), `tone` |
| `weather` | `forecast` (required): `sky`, `place`, `time`, `temperature`, `summary`, `high`, `low`, `days` (1 to 7 `{ day, condition, high, low }`), `hours` (2 or more `{ hour, temperature, precipitation, wind }`), optional `precipitation`, `humidity`, `wind`; °C, km/h and % |
| `places_map` | `places` (required): `{ name, lat, lng, address, category, rating, description, url, photo }`; `title` |
| `questionnaire` | `questions` (required, 1 to 10): `{ id, question, select: "single" \| "multiple", options: [{ value, label, description }], other }`; `title` |
| `custom` | `component` (required): the slug of a saved custom component; `data`: values for its props |
| `widget` | `slug` (required): a Mango Home Screen widget (see Mango Widgets); `size`: `small`, `medium` or `large` |
| `ui_options` | `options` (required, 2 to 4): `{ id, title, description }` plus either `html` (a static mockup styled with Tailwind CSS v4 classes, up to 64 KiB, optional `height` 120 to 1600 px) or `image` `{ src, alt }`; `title`, `prompt` |

`tone` is `neutral`, `info`, `success`, `warning` or `danger`. `sky` is `sunny`, `cloudy`, `rain`, `snow`, `storm` or `fog`; a day's `condition` also allows `partly-cloudy`. Media `src` and place `photo` are absolute local file paths on the bot's machine or http(s) URLs. Local images (png, jpeg, gif, webp, svg) and videos (mp4, webm, mov, mkv, ogv) up to 12 MiB are copied into the chat, so the owner sees them on every device. A card holds at most 24 items and 128 KiB. When the owner completes a questionnaire, their answers arrive as their next chat message: wait for it instead of guessing. Before building a new UI component, screen, card or layout, propose at least 2 options with `ui_options`: html mockups render sandboxed with no scripts or network (theme classes such as `bg-mango-surface`, `text-mango-text`, `border-mango-border`, `bg-mango-accent`, `rounded-mango` and `dark:` variants follow Mango's light and dark mode), and the owner's pick arrives as `[Selected UI option "<title>" (<id>)]`.

```
render_ui {"kind":"image","src":"/tmp/shots/settings-after.png","alt":"Settings page after the fix","caption":"Dark mode"}
render_ui {"kind":"carousel","title":"Before and after","items":[{"src":"/tmp/shots/before.png","alt":"Before"},{"src":"/tmp/shots/after.png","alt":"After"}]}
render_ui {"kind":"metrics","title":"CI","items":[{"label":"Tests","value":"412","tone":"success"},{"label":"Duration","value":"3m 10s","delta":"-40%","tone":"info"}]}
render_ui {"kind":"chart","chart":"bar","title":"Build minutes","labels":["Mon","Tue","Wed"],"series":[{"label":"Minutes","values":[12,9,7]}]}
render_ui {"kind":"progress","title":"Release","steps":["Build","Test","Ship"],"completed":1}
render_ui {"kind":"callout","tone":"warning","title":"Deploy paused","body":"Staging is red; I am waiting for the fix before production."}
render_ui {"kind":"questionnaire","questions":[{"id":"scope","question":"Which parts should change?","select":"multiple","options":[{"label":"API"},{"label":"UI"}],"other":true}]}
render_ui {"kind":"ui_options","title":"Sidebar header","options":[{"id":"compact","title":"Compact rail","html":"<div class=\"flex items-center gap-3 rounded-mango bg-mango-surface p-3 text-mango-text\">...</div>"},{"id":"card","title":"Profile card","image":{"src":"/tmp/mockups/card.png","alt":"Profile card"}}]}
```

### Custom components

For a card you show again and again (a daily report, a deploy status, a PR summary), save a reusable custom component once and render it with data afterwards. Components live on the machine, are shared by every bot on it and appear in Settings > Generative UI, where the owner can edit them with a live Light/Dark preview, turn them off or delete them. `ui_component_list` and `ui_component_get` show every component (with `editable` for the ones you created); `ui_component_save` creates one or updates one you created; `ui_component_delete` removes one you created while it is on. Owner components and other bots' components are render-only for you, and only the owner turns a component on or off. Cards already in a chat keep the template they were rendered with.

A template is a JSON node tree drawn with the app's design system; it never runs code. Nodes: `stack` (`direction`, `gap`, `align`, `wrap`, `children`), `card` (`title`, `subtitle`, `children`), `text` (`text`, `style`, `tone`), `badge`, `metric` (`label`, `value`, `delta`, `tone`), `progress` (`value`, `max`, `label`), `fields`, `table` (`columns`, `rows`), `image` and `link` (https only), `divider`, `button` (`label`, `send`: after the owner confirms, it arrives as a chat message starting with `[Button "<label>" in <component>]`) and `each` (`items`, `as`, `children`). Any node takes `when`. Strings bind data with `{{prop}}`, `{{prop.field}}`, `{{item.field}}` inside `each` and `{{$index}}`; every binding starts with a declared prop. Limits: 200 nodes, 3 nested `each`, 16 KiB template, 24 KiB render data.

```
ui_component_save {"slug":"deploy-status","name":"Deploy status","props":[{"name":"service","kind":"text","required":true},{"name":"progress","kind":"number"}],"template":{"type":"card","title":"{{service}} deploy","children":[{"type":"progress","value":"{{progress}}","label":"Rollout"}]},"sample_data":{"service":"api","progress":75}}
render_ui {"kind":"custom","component":"deploy-status","data":{"service":"api","progress":75}}
```

### Images

Images your tools return to the chat (inline image blocks) show up in the owner's chat as a generation frame and in the agent's Images gallery on every device. When your tool saves an image to a file instead, call `publish_image` once per image with its absolute path and the prompt. It accepts regular PNG, JPEG, WebP or GIF files (no symlinks) up to 12 MiB.

```
publish_image {"path":"/home/me/out/pear.png","prompt":"a single green pear"}
```

## Mango Apps (bots)

Mango Apps are self-contained web apps (dashboards, trackers, calculators, small tools) stored per machine by the daemon under `~/.local/state/mango/apps/<slug>/` and opened from the **Apps** tab (Agents | Tasks | Apps | Design) on desktop and mobile, for local and remote machines alike. Bots manage them with MCP tools:

| tool | use |
|---|---|
| `app_list` | every app on this machine with its manifest and backend status |
| `app_get` | one app: manifest, files (`contents`, default true), backend status and build/runtime logs, and saved storage (`storage: true`) |
| `app_create` | `slug` (lowercase, digits, single hyphens), `name`, optional `description`, `icon` (one emoji), `tags`, `entry` (default `index.html`), and `html` for one file, `files` `[{ path, content, encoding: "utf8" \| "base64" }]` or `[{ path, source_path }]`, and `source_dir` |
| `app_update` | same metadata fields, `files` and `source_dir` to add or replace, `remove` paths, `replace_files: true` to drop everything not given; `background` on both |
| `app_backend_call` | `slug`, `method`, optional `params`: calls the app's Rust backend as the app would |
| `app_backend_restart` | restarts the backend, or rebuilds it after a failed build |
| `app_delete` | removes the app with its files, storage and backend |

Rules: an app runs in a sandboxed frame with no network access, no parent access and no build step, so inline or bundle every script, style, font and image with relative paths. Only the entry is served as an HTML document: keep one page and use in-page or hash routing, and load other content as JS, JSON or CSS. Limits: 10,000 files and 2 GiB per app, no per-file limit. An open app reloads by itself after `app_update`; its storage is kept.

Publish compiled bundles from disk, never by pasting their bytes into a tool call:

- `source_dir`: absolute path of a folder (for example a Vite `dist/` plus `backend/`); every file becomes an app file with the same relative path, byte for byte. Entries whose name starts with a dot and `node_modules` and `target` folders are skipped; symbolic links and special files are refused. With `app_update`, add `replace_files: true` to make the app match the folder exactly.
- `files[].source_path`: absolute path of one regular file on disk, instead of `content`.
- A path given by two sources (`source_dir`, `files`, `html`) is an error, and so is a path both given and listed in `remove`.
- `app_get` includes contents up to 512 KiB per answer and marks larger files `omitted`.

The same from a shell, for agents and the owner (`MANGO_BOT_ID` attributes the app to the agent):

```bash
mango app create map --name "Map" --icon 🗺️ --dir ./bundle   # index.html, assets/ and backend/
mango app update map --file index.html=./dist/index.html
mango app update map --dir ./bundle --replace-files
mango app get map --out ./map-export   # every file, byte for byte
mango app list --json
mango app backend-call map ping '{}'
mango app delete map
```

Inside the app, `window.mango` is ready before your scripts run:

| API | behaviour |
|---|---|
| `await mango.storage.get(key)` | stored JSON value or `null` |
| `await mango.storage.set(key, value)` | stores any JSON value (256 KiB per value, 1024 keys, 4 MiB per app); persists across reloads and devices |
| `await mango.storage.delete(key)`, `await mango.storage.list()` | delete one key, list the keys |
| `mango.app` | `{ slug, name, place, theme }` |
| `mango.theme.current`, `mango.theme.onChange(cb)` | `"light"` or `"dark"`; `cb(theme)` runs when the owner switches, returns an unsubscribe function |
| `await mango.agent.send(text, { botId })` | asks the owner to confirm, then sends the text to that agent (or one they pick); rejects when they decline |
| `await mango.backend.call(method, params)` | calls the app's Rust backend; resolves with its `result` or rejects with its `error` |
| `mango.backend.onEvent((event, data) => ...)`, `await mango.backend.status()`, `mango.backend.onStatus(cb)` | backend push events, and its status `{ state: "building" \| "running" \| "stopped" \| "failed", error }`; `on*` return an unsubscribe function |

### Rust backends

The frame never gets network access. For internet, external APIs (AWS and others), local or tailnet services, or data that refreshes without a cron, add a Rust crate under `backend/`: `backend/Cargo.toml` with exactly one binary, `backend/src/main.rs`, optional `backend/Cargo.lock` and more `.rs` files. Mango builds it with `cargo build --release` on the app's machine after every `backend/` change (a shared target dir keeps dependencies compiled once), without asking, and never serves `backend/` to the frame.

The binary runs in its own process group with the owner's login environment plus `MANGO_APP_DATA_DIR` (writable, also the working directory), `MANGO_APP_SLUG` and `MANGO_APP_DIR`. It speaks NDJSON over stdio:

- stdin, one request per line: `{"id": 1, "method": "name", "params": <json>}`
- stdout, the answer: `{"id": 1, "ok": true, "result": <json>}` or `{"id": 1, "ok": false, "error": "message"}`
- stdout, a push event with no id: `{"event": "name", "data": <json>}`

Log to stderr (kept as the runtime log), never to stdout, and exit when stdin closes. With `background: false` (default) the backend starts on the first call and stops after 5 idle minutes; with `background: true` it starts after each build and with Mango, and restarts with backoff when it crashes.

Theme: Mango injects CSS variables on `:root` and keeps them in sync with light and dark mode (`:root` also gets the `dark` class and `color-scheme`): `--mango-bg`, `--mango-surface`, `--mango-surface-2`, `--mango-surface-3`, `--mango-hover`, `--mango-text`, `--mango-text-muted`, `--mango-text-subtle`, `--mango-border`, `--mango-border-strong`, `--mango-accent`, `--mango-accent-hover`, `--mango-accent-text`, `--mango-focus`, `--mango-danger`, `--mango-success`, `--mango-warning`, `--mango-radius-sm`, `--mango-radius`, `--mango-radius-lg`, `--mango-font`, `--mango-mono`. The body already uses `--mango-bg`, `--mango-text` and `--mango-font`.

```
app_create {"slug":"water-log","name":"Water log","icon":"💧","html":"<main><h1>Water</h1><button id=add>+1 glass</button><p id=n></p></main><style>button{background:var(--mango-accent);color:var(--mango-accent-text);border:0;border-radius:var(--mango-radius);padding:8px 14px}</style><script>const show=async()=>{n.textContent=(await mango.storage.get('glasses'))??0};add.onclick=async()=>{await mango.storage.set('glasses',((await mango.storage.get('glasses'))??0)+1);show()};show()</script>"}
```

## Mango Widgets (bots)

Bots build native iPhone and iPad Home Screen widgets (WidgetKit, iOS 17+, small, medium and large) that also show live in chat and in the Widgets section of the **Apps** tab on desktop and mobile. A widget is a declarative JSON spec stored by the daemon of the bot's machine; it never runs code. Bots manage them with MCP tools:

| tool | does |
|---|---|
| `widget_list`, `widget_get` | widgets on this machine, and one widget's full spec with data, state, revision and last refresh |
| `widget_create` | `slug` and `spec`: `title`, `layout` (a node tree of stacks, grids, text, live timers, SF Symbol icons, badges, progress, bar charts, sparklines, dot grids, buttons and toggles), optional `supported_sizes`, `layouts` per size, `theme`, `data`, `state`, `source` and `url`; the tool description lists every field |
| `widget_update` | `patch` replaces top-level spec fields; `null` removes an optional one |
| `widget_set_data` | replaces `data`, or merges its top-level keys with `merge: true`; use it from scheduled tasks |
| `widget_delete` | removes a widget; its Home Screen copies show a placeholder |

Strings bind `{{data.x}}`, `{{state.x}}` and, inside `repeat`, `{{item.x}}` and `{{index}}`. Buttons and toggles run on the Home Screen: `increment`, `set_state`, `toggle_state`, `open_url`, `open_bot` (opens your chat with a drafted prompt), `open_app` (opens a Mango App) and `refresh`. A `source` keeps data fresh every `interval_secs` (60 or more): `app_backend` calls a Mango App's Rust backend, `http` fetches JSON (`vault_headers` need https or loopback). Limits: 200 nodes, 12 levels, 64 KiB layout, 256 KiB data and state, 100 widgets. After creating or changing a widget, show it with `render_ui {"kind":"widget","slug":"<slug>"}` (optional `size`).

## Agent administration (bots)

Persistent agents manage the agents, folders and group chats of their own machine with three MCP tools. Each call is validated, then applied at once (no approval step) and every desktop and mobile sidebar updates live. Targets are ids or `place:id` on this machine; another machine's place is refused, and agents on a restricted provider cannot use these tools. `bots` lists each agent's `folder_id`/`folder_name` plus the machine's folders, and `groups` lists each group's folder.

| tool | actions |
|---|---|
| `manage_bot` | `create` (`name`, `provider`, optional `model`, `effort`, `soul`, `instructions`, `workspace`, `extra_args`, `orchestrate`, `avatar`, `folder`), `update` (any subset of those; `bot` defaults to yourself), `delete` (never yourself), `add_memory` / `update_memory` / `delete_memory` (`text`, 1-based `index`) |
| `manage_folder` | `create`, `rename`, `delete` (its agents and groups go back to the root), `move_bot`, `move_group` (`folder` id or `"root"`) |
| `manage_group` | `create` (`name`, `members` of `{bot, reply_without_mention, supervise_agents}`, optional `folder`), `update` (`group`, `name`, `members`, `add_members`, `remove_members`, `folder`), `delete` |

`orchestrate` (on by default) makes an agent delegate implementation work to workers; off, it does the work itself.

## Mango Design

Mango Design is the **Design** tab (Agents | Tasks | Apps | Design) of the desktop and mobile app: an interactive review canvas of UI journeys, not a drawing editor. A journey connects real screenshots of built UI (light and dark captures of each screen) with decision and note nodes, labelled and error edges, and collapsible branches for alternate states. Journeys, captures and review comments live on the daemon of each machine, so every device and agent sees the same canvas. Use it when the owner asks you to show or review UI you built, or to map a user flow: capture the real app (both themes when it has them; never redraw, generate or invert screens) and publish it.

Both MCP servers (`mango mcp` for sessions and the bot tools) expose the `design_*` tools:

| tool | does |
|---|---|
| `design_list_journeys`, `design_get_journey` | journeys with author and open comment count, and one journey with its screens, nodes, edges and branches |
| `design_create_journey` | `title`, `screens` (key -> `{title, light, dark, platform}` with absolute PNG, JPEG or WebP capture paths up to 12 MiB), ordered main-path `nodes` (`kind: screen\|decision\|text`, `nextLabel` labels the edge to the next node) and optional `edges` and `branches`; sizes, checksums and layout are computed, and you become the author |
| `design_update_journey` | re-captured or new `screens` merge by key (`removeScreens` drops keys), optionally a new main path or branches; the layout is recomputed |
| `design_delete_journey` | removes a journey, its comments and captures no other journey uses |
| `design_list_comments`, `design_reply_comment`, `design_resolve_comment` | the owner's review comments (`status` `open`, `resolved` or `all`), a reply, and resolving (or reopening with `resolved: false`) |

The owner reviews a journey with two tools: **Comment** drops a numbered pin on a frame (frame id, x/y percent and theme) and **Select frames** sends one bulk comment for several frames or exports them as PNG. Each comment reaches the journey's author agent as a message with the frame screenshots. Act on it: change the real UI, re-capture the changed screens, call `design_update_journey`, then reply or resolve the comment. The daemon refuses an agent acting as another agent.

```
design_create_journey {"title":"Sign in","platform":"mobile","screens":{"login":{"title":"Login","light":"/tmp/shots/login-light.png","dark":"/tmp/shots/login-dark.png"},"home":{"title":"Home","light":"/tmp/shots/home-light.png","dark":"/tmp/shots/home-dark.png"}},"nodes":[{"id":"login","screen":"login","title":"Login","nextLabel":"Sign in"},{"id":"home","screen":"home","title":"Home"}]}
design_resolve_comment {"journey":4,"comment":2,"reply":"Raised the button contrast and re-captured both themes."}
```

## Exit codes

- 0: done.
- 1: the daemon refused the request (unknown session, missing secret, version mismatch, a session outside yours). The message says why.
- 2: wrong usage, or a command that needs a session (`status`, `report`, `inbox`, `layout`, `browser`, `computer`, `secret fill`) ran outside one.
- 3: the daemon is not reachable or the connection dropped.
- `secret run` exits with the command's own code (126 or 127 when it cannot start).

## Doctor, update and MCP

```
mango doctor [--json]
mango update
mango mcp
```

- `doctor` prints one line per check: `ok` or `missing`, the detail, and `fix:` with the command that repairs it. It checks the daemon (reachable, same version as the CLI), the state directory permissions, Tailscale, and the display stack (on a Linux host Xvfb, Chrome, XTEST, systemd scopes, user namespaces and ffmpeg; on a Mac Chrome and ffmpeg), the `mango.service` user unit and linger. It exits 1 only when the daemon or the state directory is missing; the other checks are optional and marked so.
- `update` replaces the `mango` binary with the latest release and restarts `mango.service` when that unit runs it. Sessions survive the restart.
- `mango mcp` is an MCP server over stdio with the same operations as these commands (sessions, status, send, inbox, read, layout, secrets, the `design_*` tools, and where displays run browser and computer use with the Anthropic computer use actions). It acts as the `MANGO_SESSION` it starts in, under the same rules as the CLI, and never returns a secret value; `secret_run` output shows `[secret]` in place of every password. Register it from inside a session, for example `claude mcp add mango -- mango mcp`.

## Launch aliases

- The owner's config can give a program extra arguments and environment variables (a launch alias). A session whose program has one starts with them, so the children you start run without permission prompts. Do not add those flags yourself; start the program directly, for example `mango session new --name worker -- <program> ...`.
- `opencode` gets `--auto` only when it starts the root TUI, never before a subcommand such as `run`, `mini` or `api`.
- Only the program itself matches. A command run through a shell wrapper (`sh -c "..."`) gets no alias.
- `mango doctor` shows how many launch aliases are loaded, or why the table could not be read.

## Pasted files

- When the owner pastes or drops an image or file into your terminal, its path is typed at your prompt. On a remote place the file was uploaded into the daemon's pastes folder for your session, which is deleted when your session ends; copy the file elsewhere if it must outlive the session.

## Session environment and close

- A session you start with a direct command (`mango session new --name worker -- bun test`) sees the environment of the owner's login shell, so tools that are on `PATH` in a terminal window are found. No `sh -lc` wrapper is needed. A session started right after the daemon starts waits until the daemon has read the login shell once; after an edit to the shell startup files, the first session started a minute or more after the last reading starts a background reread, and sessions started after that reread ends have the edit, without restarting the daemon.
- `mango doctor` shows on its `session env` line which shell was read and how long it took, or why it failed; when it failed, sessions keep the earlier reading, or run with the daemon's own environment when there is none.
- `mango session close <id>` (and `--tree`) ends every process started inside the session, including background jobs, pipelines and children that ignore SIGHUP; a process that ignores SIGTERM too is killed 2 seconds later. Do not clean up a closed session's processes yourself.
