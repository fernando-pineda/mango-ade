import { execFileSync, spawn } from "node:child_process"
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import net from "node:net"
import os from "node:os"
import path from "node:path"
import { fileURLToPath } from "node:url"
import { chromium } from "playwright-core"

const LAUNCH_VIDEO_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..")
const REPO_ROOT = path.resolve(LAUNCH_VIDEO_DIR, "../..")
const DESKTOP_DIR = path.join(REPO_ROOT, "apps/desktop")
const WEB_DIR = path.join(REPO_ROOT, "apps/web")
const CAPTURES_DIR = path.join(LAUNCH_VIDEO_DIR, "public/captures")
const MANIFEST_PATH = path.join(LAUNCH_VIDEO_DIR, "src/captures/manifest.json")

const DESKTOP = { width: 1440, height: 900, scale: 2 }
const MOBILE = { width: 390, height: 844, scale: 3 }
const PREVIEW = { width: 1280, height: 720 }
const AVATAR_FRAMES = 36
const AVATAR_INTERVAL_MS = 66
const WEBGL_FALLBACK = "Error: WebGL2 not supported"
const XTERM_DISPOSED_REFRESH = "TypeError: Cannot read properties of undefined (reading 'dimensions')"
const MAC_UA = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.2 Safari/605.1.15"
const IPHONE_UA = "Mozilla/5.0 (iPhone; CPU iPhone OS 18_2 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.2 Mobile/15E148 Safari/604.1"

function freePort() {
  return new Promise((resolve, reject) => {
    const server = net.createServer()
    server.unref()
    server.on("error", reject)
    server.listen(0, "127.0.0.1", () => {
      const address = server.address()
      server.close((error) => (error ? reject(error) : resolve(address.port)))
    })
  })
}

async function startVite(dir) {
  const port = await freePort()
  const url = "http://127.0.0.1:" + String(port) + "/"
  const child = spawn("pnpm", ["--dir", dir, "exec", "vite", "--host", "127.0.0.1", "--port", String(port), "--strictPort"], {
    stdio: "ignore",
    detached: true,
  })
  const stop = async () => {
    try {
      process.kill(-child.pid, "SIGTERM")
    } catch {
      return
    }
    await new Promise((resolve) => setTimeout(resolve, 300))
    try {
      process.kill(-child.pid, "SIGKILL")
    } catch {
      return
    }
  }
  const deadline = Date.now() + 60000
  while (Date.now() < deadline) {
    const ready = await fetch(url).then((response) => response.ok, () => false)
    if (ready) return { url, stop }
    await new Promise((resolve) => setTimeout(resolve, 250))
  }
  await stop()
  throw new Error("Vite did not start for " + dir)
}

async function previewKeyFrame(browser) {
  const web = await startVite(WEB_DIR)
  const scratch = mkdtempSync(path.join(os.tmpdir(), "mango-preview-"))
  const png = path.join(scratch, "preview.png")
  const h264 = path.join(scratch, "preview.h264")
  const page = await browser.newPage({ viewport: PREVIEW, deviceScaleFactor: 1, colorScheme: "dark" })
  try {
    await page.goto(web.url, { waitUntil: "networkidle" })
    await page.waitForTimeout(1200)
    const title = await page.title()
    await page.screenshot({ path: png })
    execFileSync("ffmpeg", [
      "-y", "-i", png,
      "-c:v", "libx264", "-profile:v", "baseline", "-tune", "zerolatency", "-bf", "0",
      "-pix_fmt", "yuv420p", "-crf", "16", "-frames:v", "1",
      "-bsf:v", "h264_mp4toannexb", "-f", "h264", h264,
    ], { stdio: "pipe" })
    return { bytes: Array.from(readFileSync(h264)), title, url: "http://localhost:5173/" }
  } finally {
    await page.close()
    await web.stop()
    rmSync(scratch, { recursive: true, force: true })
  }
}

const ESC = "\x1b["
const RESET = ESC + "0m"
const DIM = ESC + "2m"
const BOLD = ESC + "1m"
const GREEN = ESC + "38;2;74;222;128m"
const AMBER = ESC + "38;2;251;191;36m"
const CYAN = ESC + "38;2;103;232;249m"
const VIOLET = ESC + "38;2;196;181;253m"
const ORANGE = ESC + "38;2;253;186;116m"

function prompt(machine, cwd, branch) {
  return CYAN + machine + RESET + " " + DIM + cwd + RESET + " " + AMBER + branch + RESET
}

function screen(lines) {
  return lines.join("\r\n")
}

function terminals(mobile) {
  const atlas = mobile
    ? screen([
        BOLD + ORANGE + "Atlas" + RESET + DIM + " · orchestrator · vps" + RESET,
        "",
        BOLD + "> " + RESET + "Ship the v2.0 landing and video",
        "",
        "Split into tasks, one worker each:",
        GREEN + "✓" + RESET + " #41 Landing refresh  " + DIM + "web-landing" + RESET,
        GREEN + "✓" + RESET + " #42 Meet Mango video " + DIM + "promo-video" + RESET,
        GREEN + "✓" + RESET + " #43 QUIC regression  " + DIM + "api-tests" + RESET,
        "",
        "Watching the preview in my browser.",
        AMBER + "▸" + RESET + " I'll ping your iPhone at Review.",
        "",
        DIM + "worker       task  status" + RESET,
        "web-landing  #41   " + GREEN + "checks green" + RESET,
        "promo-video  #42   " + AMBER + "rendering" + RESET,
        "api-tests    #43   " + AMBER + "needs approval" + RESET,
        "",
        BOLD + "> " + RESET + "Approve the PR for api-tests",
        "",
        GREEN + "✓" + RESET + " Opened PR #208 against develop",
        GREEN + "✓" + RESET + " Moved #43 to Done",
        "",
        BOLD + "> " + RESET,
      ])
    : screen([
        BOLD + ORANGE + "Atlas" + RESET + DIM + "  persistent orchestrator agent · vps · ~/mango-ade" + RESET,
        "",
        BOLD + "> " + RESET + "Ship the v2.0 landing refresh and the Meet Mango video tonight.",
        "",
        "I'll split this into tasks and give each one its own worker.",
        "",
        GREEN + "✓" + RESET + " Created task #41  Refresh landing page for v2.0     " + DIM + "→ web-landing · In Progress" + RESET,
        GREEN + "✓" + RESET + " Created task #42  Render the Meet Mango video        " + DIM + "→ promo-video · In Progress" + RESET,
        GREEN + "✓" + RESET + " Created task #43  QUIC reconnect regression tests    " + DIM + "→ api-tests · Review" + RESET,
        "",
        "Opening the landing preview in my browser to check the hero section.",
        DIM + "  localhost:5173 · Meet Mango section renders, video poster loads" + RESET,
        "",
        AMBER + "▸" + RESET + " 3 workers live. I'll ping your iPhone when everything reaches Review.",
        "",
        DIM + "  worker        cli       task                         status" + RESET,
        "  web-landing   claude    #41 Landing refresh          " + GREEN + "checks green" + RESET,
        "  promo-video   codex     #42 Meet Mango video         " + AMBER + "rendering 1080p" + RESET,
        "  api-tests     claude    #43 QUIC regression tests    " + AMBER + "waiting for PR approval" + RESET,
        "",
        BOLD + "> " + RESET,
      ])
  const landing = mobile
    ? screen([
        prompt("vps", "~/wt/web-landing", "landing-v2"),
        "❯ pnpm --dir apps/web check",
        GREEN + "✓" + RESET + " typecheck   " + DIM + "1.9s" + RESET,
        GREEN + "✓" + RESET + " lint        " + DIM + "2.4s" + RESET,
        GREEN + "✓" + RESET + " build       " + DIM + "3.1s" + RESET,
        "",
        "❯ git commit -m \"feat(web): v2.0\"",
        DIM + " 14 files changed, 612 insertions" + RESET,
        "",
        AMBER + "▸" + RESET + " Moved #41 to Review",
        "",
        "❯ pnpm --dir apps/web preview",
        DIM + "  ➜ Local: http://localhost:4173/" + RESET,
        GREEN + "✓" + RESET + " Hero, Meet Mango, Tasks",
        GREEN + "✓" + RESET + " Mobile layout 390 px",
        "",
        "❯ git push -u origin landing-v2",
        DIM + " * [new branch] landing-v2" + RESET,
        GREEN + "✓" + RESET + " Ready for review",
        "",
        prompt("vps", "~/wt/web-landing", "landing-v2"),
        "❯ ",
      ])
    : screen([
        prompt("vps", "~/wt/web-landing", "feat/landing-v2"),
        "❯ pnpm --dir apps/web check",
        GREEN + "✓" + RESET + " typecheck            " + DIM + "1.9s" + RESET,
        GREEN + "✓" + RESET + " lint                 " + DIM + "2.4s" + RESET,
        GREEN + "✓" + RESET + " build  dist/ 412 kB  " + DIM + "3.1s" + RESET,
        "",
        "❯ git commit -m \"feat(web): refresh landing for Mango 2.0\"",
        "[feat/landing-v2 8c41d2e] feat(web): refresh landing for Mango 2.0",
        DIM + " 14 files changed, 612 insertions(+), 298 deletions(-)" + RESET,
        "",
        AMBER + "▸" + RESET + " Moved task #41 to Review",
        "",
        prompt("vps", "~/wt/web-landing", "feat/landing-v2"),
        "❯ ",
      ])
  const video = screen([
    prompt("vps", "~/wt/promo-video", "feat/meet-mango"),
    "❯ bun run voiceover",
    DIM + "hook 6.0 s · workspace 7.6 s · tasks 9.7 s" + RESET,
    DIM + "browser 7.1 s · mobile 6.9 s · outro 8.2 s" + RESET,
    GREEN + "✓" + RESET + " Narration normalized to -16 LUFS",
    "",
    "❯ bun run render",
    "Rendered 1650/1650 frames · 1920×1080 · 30 fps",
    GREEN + "✓" + RESET + " out/meet-mango.mp4  H.264 + AAC",
    "",
    prompt("vps", "~/wt/promo-video", "feat/meet-mango"),
    "❯ ",
  ])
  const tests = screen([
    prompt("vps", "~/wt/api-tests", "fix/quic-reconnect"),
    "❯ cargo nextest run -p mango-transport",
    GREEN + "    PASS" + RESET + " [0.41s] quic::reconnects_after_network_change",
    GREEN + "    PASS" + RESET + " [0.38s] quic::resumes_attached_sessions",
    GREEN + "    PASS" + RESET + " [0.29s] auth::rejects_unknown_tailnet_peer",
    "     Summary 48 tests run: " + GREEN + "48 passed" + RESET,
    "",
    AMBER + "?" + RESET + " Open a pull request against develop? " + DIM + "[Y/n]" + RESET + " ",
  ])
  const docs = screen([
    prompt("vps", "~/wt/docs-sync", "docs/tasks-api"),
    "❯ pnpm docs:build",
    GREEN + "✓" + RESET + " Docs synced for the Tasks API",
    "",
    "❯ ",
  ])
  const nova = screen([
    BOLD + VIOLET + "Nova" + RESET + DIM + "  reviewer agent · vps" + RESET,
    "",
    GREEN + "✓" + RESET + " Reviewed docs-sync: no findings",
    "",
    BOLD + "> " + RESET,
  ])
  const pixel = screen([
    BOLD + CYAN + "Pixel" + RESET + DIM + "  iOS agent · mac" + RESET,
    "",
    AMBER + "▸" + RESET + " ios-build is archiving Mango 2.0 (19)",
    "",
    BOLD + "> " + RESET,
  ])
  const ios = screen([
    prompt("mac", "~/mango-ade", "release/2.0.0"),
    "❯ pnpm --dir apps/desktop ios:build",
    DIM + "Archiving Mango.app for iOS..." + RESET,
    GREEN + "✓" + RESET + " Build 2.0.0 (19) ready",
    "",
    "❯ ",
  ])
  const notes = screen([prompt("mac", "~/mango-ade", "develop"), "❯ git log --oneline -3", DIM + "1552be4 chore(release): bump version to 2.0.0" + RESET, "", "❯ "])
  return {
    "host:100": atlas,
    "host:101": landing,
    "host:102": video,
    "host:103": tests,
    "host:110": nova,
    "host:111": docs,
    "local:200": pixel,
    "local:201": ios,
    "local:210": notes,
  }
}

function mockTauri(config) {
  const encoder = new TextEncoder()
  const callbacks = new Map()
  const channelIndex = new Map()
  const listeners = new Map()
  const unknown = new Set()
  let nextCallback = 1
  let nextEvent = 1
  let nextAttachment = 1
  let nextViewer = 1
  const now = Date.now()

  const HexColors = config.colors
  const spec = (name, shape, color, provider) => ({
    name,
    avatar: { shape, color },
    provider,
    effort: null,
    soul: "",
    instructions: "",
    workspace: null,
    extra_args: "",
  })
  const session = (id, parent, name, cwd, state, statusText, program, ownerBot, ago) => ({
    id,
    parent,
    name,
    cwd,
    state,
    statusText,
    lastActivityMs: now - ago,
    program,
    running: true,
    mobileViewing: false,
    ownerBot,
  })
  const places = [
    {
      place: "host",
      label: "vps",
      status: { kind: "connected", daemonVersion: "2.0.0", display: true },
      protocolWarning: null,
      sessions: [
        session(100, null, "Atlas", "/home/dev/mango-ade", "working", "Coordinating 3 workers", "claude", 1, 4000),
        session(101, null, "web-landing", "/home/dev/wt/web-landing", "working", "Running pnpm check", "claude", 1, 9000),
        session(102, null, "promo-video", "/home/dev/wt/promo-video", "working", "Rendering Meet Mango", "codex", 1, 15000),
        session(103, null, "api-tests", "/home/dev/wt/api-tests", "waiting", "48/48 passed, open PR?", "claude", 1, 42000),
        session(110, null, "Nova", "/home/dev/mango-ade", null, null, "claude", 2, 600000),
        session(111, null, "docs-sync", "/home/dev/wt/docs-sync", "done", "Docs synced", "agy", 2, 380000),
      ],
    },
    {
      place: "local",
      label: "mac",
      status: { kind: "connected", daemonVersion: "2.0.0", display: false },
      protocolWarning: null,
      sessions: [
        session(200, null, "Pixel", "/Users/dev/mango-ade", "working", "Archiving iOS build", "claude", 3, 7000),
        session(201, null, "ios-build", "/Users/dev/mango-ade", "working", "Build 2.0.0 (19)", "claude", 3, 11000),
        session(210, null, "release-notes", "/Users/dev/mango-ade", "done", "Changelog ready", "claude", null, 900000),
      ],
    },
  ]
  const bots = {
    host: [
      { bot: { id: 1, spec: spec("Atlas", "star", HexColors.orange, "claude") }, terminal: 100 },
      { bot: { id: 2, spec: spec("Nova", "cloud", HexColors.violet, "claude") }, terminal: 110 },
    ],
    local: [{ bot: { id: 3, spec: spec("Pixel", "petal", HexColors.teal, "claude") }, terminal: 200 }],
  }
  const labels = { host: "vps", local: "mac" }
  const providers = [
    { id: "claude", label: "Claude Code", status: { state: "ready" }, efforts: [] },
    { id: "codex", label: "Codex", status: { state: "ready" }, efforts: [] },
    { id: "agy", label: "Antigravity", status: { state: "ready" }, efforts: [] },
  ]
  const task = (id, title, description, status, priority, botId, workerSessionId, workerName, position, ago) => ({
    id,
    title,
    description,
    status,
    priority,
    botId,
    workerSessionId,
    workerName,
    position,
    createdAtMs: now - ago,
    updatedAtMs: now - ago / 3,
  })
  const workTasks = {
    host: [
      task(44, "Add Kanban filters to iOS", "Filter the mobile board by agent and priority.", "backlog", "low", 2, null, null, 0, 7200000),
      task(45, "Audit Vault access logs", "Review which agents revealed secrets this week.", "backlog", "medium", null, null, null, 1, 5400000),
      task(46, "Polish light theme contrast", "Check BoardUI tokens on every screen in light mode.", "backlog", "medium", 1, null, null, 2, 3600000),
      task(41, "Refresh landing page for v2.0", "New screenshots, Meet Mango video section, install fix.", "in_progress", "high", 1, 101, "web-landing", 0, 2400000),
      task(42, "Render the Meet Mango video", "Real captures, Chirp 3 HD voiceover, 1080p H.264.", "in_progress", "high", 1, 102, "promo-video", 1, 2100000),
      task(43, "QUIC reconnect regression tests", "Cover network changes while sessions are attached.", "review", "medium", 1, 103, "api-tests", 0, 1800000),
      task(40, "Sync docs for the Tasks API", "task_list, task_create, task_update, task_delete.", "done", "low", 2, 111, "docs-sync", 0, 9000000),
      task(39, "Ship Mango v2.0.0", "GitHub Release and TestFlight build 19.", "done", "high", 1, null, "release-2-0", 1, 12000000),
    ],
    local: [],
  }
  const scheduled = {
    "host:1": [
      { id: 7, botId: 1, name: "Nightly dependency audit", prompt: "Check outdated crates and packages.", schedule: { kind: "cron", expression: "0 3 * * *" }, enabled: true, lastRunMs: now - 64800000, nextRunMs: now + 21600000, lastStatus: "succeeded", lastOutput: "No vulnerable dependencies." },
      { id: 8, botId: 1, name: "Triage new GitHub issues", prompt: "Label and summarize new issues.", schedule: { kind: "every", secs: 3600 }, enabled: true, lastRunMs: now - 120000, nextRunMs: now + 3480000, lastStatus: "running", lastOutput: null },
    ],
    "host:2": [
      { id: 9, botId: 2, name: "Weekly docs freshness check", prompt: "Find stale docs pages.", schedule: { kind: "every", secs: 604800 }, enabled: true, lastRunMs: now - 259200000, nextRunMs: now + 345600000, lastStatus: "succeeded", lastOutput: "2 pages updated." },
    ],
    "local:3": [],
  }

  const deliver = (channel, message) => {
    const id = typeof channel === "string" && channel.startsWith("__CHANNEL__:") ? Number(channel.slice(12)) : channel && channel.id
    const callback = callbacks.get(id)
    if (!callback) return
    const index = channelIndex.get(id) ?? 0
    channelIndex.set(id, index + 1)
    callback({ index, message })
  }
  const frame = (tag, payload) => {
    const out = new Uint8Array(1 + payload.length)
    out[0] = tag
    out.set(payload, 1)
    return out.buffer
  }
  const pageFrame = (title, url) => {
    const titleBytes = encoder.encode(title)
    const urlBytes = encoder.encode(url)
    const body = new Uint8Array(4 + titleBytes.length + 1 + urlBytes.length)
    new DataView(body.buffer).setUint32(0, titleBytes.length, false)
    body.set(titleBytes, 4)
    body[4 + titleBytes.length] = 1
    body.set(urlBytes, 5 + titleBytes.length)
    return frame(6, body)
  }
  const emit = (event, payload) => {
    for (const entry of listeners.get(event) ?? []) {
      const callback = callbacks.get(entry.handler)
      if (callback) callback({ event, id: entry.id, payload })
    }
  }
  const placeOf = (id) => places.find((snapshot) => snapshot.place === id)
  const sessionOf = (place, id) => placeOf(place)?.sessions.find((entry) => entry.id === id)

  window.__MANGO_CAPTURE__ = {
    emit,
    unknown: () => [...unknown],
  }
  window.__TAURI_EVENT_PLUGIN_INTERNALS__ = {
    unregisterListener(event, id) {
      listeners.set(event, (listeners.get(event) ?? []).filter((entry) => entry.id !== id))
    },
  }
  window.__TAURI_INTERNALS__ = {
    metadata: { currentWindow: { label: "main" }, currentWebview: { label: "main", windowLabel: "main" } },
    transformCallback(callback, once = false) {
      const id = nextCallback++
      callbacks.set(id, (arg) => {
        if (once) callbacks.delete(id)
        return callback(arg)
      })
      return id
    },
    unregisterCallback(id) {
      callbacks.delete(id)
      channelIndex.delete(id)
    },
    convertFileSrc(file, protocol = "asset") {
      return protocol + "://localhost/" + encodeURIComponent(file)
    },
    async invoke(cmd, args = {}) {
      switch (cmd) {
        case "plugin:event|listen": {
          const id = nextEvent++
          listeners.set(args.event, [...(listeners.get(args.event) ?? []), { id, handler: args.handler }])
          return id
        }
        case "plugin:event|unlisten":
        case "plugin:window|internal_on_resized":
        case "plugin:window|internal_on_focus_changed":
        case "plugin:window|show":
        case "plugin:window|unminimize":
        case "plugin:window|set_focus":
        case "plugin:notification|register_action_types":
        case "plugin:notification|register_listener":
        case "plugin:notification|registerListener":
        case "plugin:notification|notify":
        case "set_app_foreground":
        case "detach":
        case "resize":
        case "send_input":
        case "display_unwatch":
        case "display_resize":
        case "local_daemon_issue":
          return null
        case "plugin:window|is_fullscreen":
          return false
        case "plugin:window|is_focused":
        case "plugin:notification|is_permission_granted":
          return true
        case "notification_permission_status":
          return "granted"
        case "places":
          return structuredClone(places)
        case "settings":
          return {
            host: { address: "vps.tail0c4f.ts.net", name: "vps" },
            hosts: [{ id: "host", address: "vps.tail0c4f.ts.net", name: "vps" }],
            hostError: null,
            localRemoteAccess: true,
            skillFolders: ["~/.claude/skills"],
            appVersion: "2.0.0",
            protocolVersion: 12,
          }
        case "zoom":
        case "zoom_level":
          return 100
        case "all_bots":
          return Object.entries(bots).flatMap(([place, listed]) =>
            config.mobile && place === "local" ? [] : listed.map((entry) => ({ place, placeLabel: labels[place], ...structuredClone(entry) })),
          )
        case "bots":
          return structuredClone(bots[args.place] ?? [])
        case "bot_providers":
        case "check_bot_providers":
          return structuredClone(providers)
        case "bot_terminal": {
          const listed = (bots[args.place] ?? []).find((entry) => entry.bot.id === args.bot)
          return structuredClone(sessionOf(args.place, listed.terminal))
        }
        case "work_tasks":
          return structuredClone(workTasks[args.place] ?? [])
        case "bot_tasks":
          return structuredClone(scheduled[args.place + ":" + String(args.bot)] ?? [])
        case "attach": {
          const id = nextAttachment++
          const text = config.terminals[args.place + ":" + String(args.session)] ?? ""
          setTimeout(() => {
            deliver(args.output, frame(0, encoder.encode(text)))
          }, 30)
          return id
        }
        case "display_is_active":
          return args.target.kind === "bot" && args.target.place === "host" && args.target.bot === 1
        case "display_watch": {
          const id = nextViewer++
          const key = new Uint8Array(config.preview.bytes)
          setTimeout(() => {
            deliver(args.output, frame(0, key))
            deliver(args.output, pageFrame(config.preview.title, config.preview.url))
          }, 40)
          setTimeout(() => {
            deliver(args.output, frame(0, key))
          }, 400)
          return id
        }
        case "display_is_page_only":
          return true
        case "display_control":
          return args.take ? "controlled" : "released"
        case "host_stats":
          return args.place === "host"
            ? { cpuPercent: 38, cores: 8, ramPercent: 54, diskPercent: 41 }
            : { cpuPercent: 21, cores: 14, ramPercent: 47, diskPercent: 62 }
        case "host_details":
          return {
            hostname: args.place === "host" ? "vps" : "macbook-pro",
            os: args.place === "host" ? "Ubuntu 24.04 LTS" : "macOS 15.2",
            uptimeSecs: 412800,
            cores: args.place === "host" ? 8 : 14,
            load: [1.4, 1.2, 1.0],
            ramUsed: 9_200_000_000,
            ramTotal: 17_179_869_184,
            diskUsed: 82_000_000_000,
            diskTotal: 200_000_000_000,
          }
        case "home_dir":
          return args.place === "host" ? "/home/dev" : "/Users/dev"
        case "list_folders":
          return ["mango-ade", "wt"]
        case "skill_status":
          return [{ folder: "~/.claude/skills", path: "~/.claude/skills/mango", state: "current" }]
        case "vault_entries":
          return [
            { name: "github", user: "mango-ci", note: "Release token" },
            { name: "apple", user: "dev@example.com", note: "App Store Connect" },
          ]
        case "push_status":
          return { supported: true, configured: true, deviceCount: 1 }
        case "session_timeline":
          return []
        case "local_tailscale_address":
          return "100.88.12.4"
        case "agent_providers":
          return []
        case "mods":
          return {
            folder: "~/.config/mango/mods",
            entries: [],
            configs: { "subscription-usage": { providers: [{ id: "claude", place: "host" }], hidden: [], commands: {} } },
            configError: null,
          }
        case "run_command":
          return {
            code: 0,
            stdout: JSON.stringify({
              type: "control_response",
              response: { subtype: "success", response: { rate_limits: { five_hour: { utilization: 31, resets_at: null }, seven_day: { utilization: 46, resets_at: null } } } },
            }),
            stderr: "",
          }
        default:
          unknown.add(cmd)
          return null
      }
    },
  }
}

async function newPage(browser, { mobile, theme, preview }) {
  const context = await browser.newContext({
    viewport: mobile ? { width: MOBILE.width, height: MOBILE.height } : { width: DESKTOP.width, height: DESKTOP.height },
    deviceScaleFactor: mobile ? MOBILE.scale : DESKTOP.scale,
    isMobile: mobile,
    hasTouch: mobile,
    userAgent: mobile ? IPHONE_UA : MAC_UA,
    colorScheme: theme,
    reducedMotion: "reduce",
  })
  await context.route("https://api.github.com/**", (route) => route.fulfill({ json: { tag_name: "v2.0.0" } }))
  const page = await context.newPage()
  const problems = []
  page.on("pageerror", (error) => {
    if (!String(error.stack).startsWith(XTERM_DISPOSED_REFRESH)) problems.push("pageerror: " + (error.stack ?? error.message))
  })
  page.on("console", (message) => {
    if (message.type() === "error" && !message.text().startsWith(WEBGL_FALLBACK)) problems.push("console.error: " + message.text())
  })
  await page.addInitScript(
    ([storedTheme]) => {
      localStorage.setItem("mango.theme", JSON.stringify(storedTheme))
      const getContext = HTMLCanvasElement.prototype.getContext
      HTMLCanvasElement.prototype.getContext = function (type, ...rest) {
        if (type === "webgl" || type === "webgl2") return null
        return getContext.call(this, type, ...rest)
      }
    },
    [theme],
  )
  await page.addInitScript(mockTauri, {
    mobile,
    preview,
    colors: { orange: "#f8c48b", violet: "#b194f0", teal: "#a4dfe0" },
    terminals: terminals(mobile),
  })
  return { context, page, problems }
}

function box(rect) {
  return { x: Math.round(rect.x), y: Math.round(rect.y), width: Math.round(rect.width), height: Math.round(rect.height) }
}

async function boxOf(locator) {
  await locator.waitFor({ state: "visible", timeout: 15000 })
  const rect = await locator.boundingBox()
  if (!rect) throw new Error("No bounding box")
  return box(rect)
}

async function settle(page, ms = 700) {
  await page.evaluate(() => document.fonts.ready)
  await page.waitForTimeout(ms)
}

async function assertTheme(page, theme) {
  const dark = await page.evaluate(() => document.documentElement.classList.contains("dark"))
  if (dark !== (theme === "dark")) throw new Error("Theme " + theme + " was not applied")
}

async function finish(page, context, problems, label) {
  const unknown = await page.evaluate(() => window.__MANGO_CAPTURE__.unknown())
  await context.close()
  const issues = [...problems, ...unknown.map((cmd) => "unmocked invoke: " + cmd)]
  if (issues.length > 0) throw new Error(label + " capture problems:\n" + issues.join("\n"))
}

async function avatarBurst(page, clip, dir) {
  mkdirSync(dir, { recursive: true })
  await page.emulateMedia({ reducedMotion: "no-preference" })
  await page.waitForTimeout(1500)
  const started = Date.now()
  for (let index = 0; index < AVATAR_FRAMES; index++) {
    const wait = started + index * AVATAR_INTERVAL_MS - Date.now()
    if (wait > 0) await page.waitForTimeout(wait)
    await page.screenshot({ path: path.join(dir, String(index).padStart(2, "0") + ".jpg"), clip, type: "jpeg", quality: 90 })
  }
  await page.emulateMedia({ reducedMotion: "reduce" })
}

async function captureDesktop(browser, baseUrl, preview, theme) {
  const dir = path.join(CAPTURES_DIR, "desktop")
  mkdirSync(dir, { recursive: true })
  const shot = (name) => path.join(dir, name + "-" + theme + ".png")
  const { context, page, problems } = await newPage(browser, { mobile: false, theme, preview })
  const coords = {}
  await page.goto(baseUrl, { waitUntil: "networkidle" })
  await page.waitForSelector('[data-brand="mango"]')
  await assertTheme(page, theme)

  const atlas = page.locator('[data-bot="host:1"]').first()
  await atlas.click()
  await page.waitForSelector('[data-screen="bots"] .xterm')
  await page.waitForSelector('[data-bot-browser-pip="live"]', { timeout: 20000 })
  await settle(page, 1200)
  coords.pip = await boxOf(page.locator('[data-bot-browser-pip="live"]'))
  await page.screenshot({ path: shot("agent") })
  if (theme === "dark") {
    const list = await boxOf(page.locator("[data-agents-list]"))
    coords.avatarClip = { x: list.x, y: list.y, width: list.width, height: Math.min(list.height, 330) }
    await avatarBurst(page, coords.avatarClip, path.join(dir, "avatars"))
  }

  await page.locator('[data-bot-browser-pip="live"]').click()
  const takeControl = page.getByRole("button", { name: "Take control" })
  await takeControl.and(page.locator(":enabled")).waitFor({ timeout: 20000 })
  await settle(page, 900)
  coords.takeControl = await boxOf(takeControl)
  await page.screenshot({ path: shot("browser") })
  await takeControl.click()
  await page.getByRole("button", { name: "Release control" }).waitFor()
  await settle(page, 500)
  await page.screenshot({ path: shot("browser-control") })
  await page.getByRole("button", { name: "Release control" }).click()
  await takeControl.waitFor()
  await page.keyboard.press("Escape")
  await takeControl.waitFor({ state: "detached" })

  await page.locator('[data-session="host:101"]').first().click()
  await page.waitForSelector("main .xterm")
  await page.evaluate(() => window.__MANGO_CAPTURE__.emit("split", { place: "host", origin: 101, session: 102, edge: "right" }))
  await page.waitForFunction(() => document.querySelectorAll("main .xterm").length >= 2)
  await settle(page, 900)
  await page.screenshot({ path: shot("split") })

  await page.locator('[data-sidebar-tab="tasks"]').first().click()
  await page.waitForSelector("[data-kanban-board]")
  await page.waitForFunction(() => document.querySelectorAll("[data-kanban-column]").length === 4 && document.querySelectorAll("[data-task-id]").length >= 8)
  await page.waitForSelector('[data-task-worker="live"]')
  await settle(page)
  coords.columns = {}
  for (const status of ["backlog", "in_progress", "review", "done"]) {
    coords.columns[status] = await boxOf(page.locator('[data-kanban-column="' + status + '"]'))
  }
  await page.screenshot({ path: shot("tasks") })

  const scheduledToggle = page.locator('[aria-controls="tasks-scheduled"]')
  if ((await scheduledToggle.getAttribute("aria-expanded")) !== "true") await scheduledToggle.click()
  await page.waitForFunction(() => document.querySelectorAll("[data-scheduled-task]").length >= 3)
  await page.locator("[data-scheduled-panel]").scrollIntoViewIfNeeded()
  await settle(page)
  coords.scheduled = await boxOf(page.locator("[data-scheduled-panel]"))
  await page.screenshot({ path: shot("scheduled") })

  await page.locator('[data-nav="settings"]').first().click()
  await page.waitForSelector('[role="dialog"]')
  await settle(page)
  await page.locator('[role="dialog"]').first().waitFor()
  await page.screenshot({ path: shot("settings") })

  await finish(page, context, problems, "desktop " + theme)
  return coords
}

async function captureMobile(browser, baseUrl, preview, theme) {
  const dir = path.join(CAPTURES_DIR, "mobile")
  mkdirSync(dir, { recursive: true })
  const shot = (name) => path.join(dir, name + "-" + theme + ".png")
  const { context, page, problems } = await newPage(browser, { mobile: true, theme, preview })
  await page.goto(baseUrl, { waitUntil: "networkidle" })
  await page.addStyleTag({ content: ".mobile-safe-top { padding-top: 54px !important; } .mobile-safe-bottom { padding-bottom: 24px !important; }" })
  await page.waitForSelector("[data-mobile-app]")
  await assertTheme(page, theme)
  const toggle = page.locator("[data-mobile-drawer-toggle]").first()

  const openDrawer = async () => {
    await toggle.click()
    await page.waitForSelector("[data-mobile-drawer-panel]")
    await settle(page, 600)
  }

  await openDrawer()
  await page.locator('[data-mobile-session="host:101"]').first().click()
  await page.waitForSelector("[data-mobile-app] .xterm")
  await settle(page, 900)
  await page.screenshot({ path: shot("terminal") })

  await openDrawer()
  await page.screenshot({ path: shot("drawer") })

  await page.locator('[data-mobile-bot="host:1"]').first().click()
  await page.waitForSelector("[data-mobile-app] .xterm")
  await settle(page, 900)
  await page.screenshot({ path: shot("agent") })

  await openDrawer()
  await page.locator('[data-mobile-drawer-panel] [data-sidebar-tab="tasks"]').first().click()
  await page.locator('[aria-label="Close drawer"]').first().click()
  await page.waitForSelector("[data-mobile-drawer-panel]", { state: "detached" })
  await page.waitForSelector("[data-mobile-tasks]")
  await page.locator('[data-mobile-task-tab="in_progress"]').click()
  await page.waitForSelector('[data-task-worker="live"]')
  await settle(page, 900)
  await page.screenshot({ path: shot("tasks") })

  await finish(page, context, problems, "mobile " + theme)
}

async function main() {
  const browser = await chromium.launch({ channel: "chrome", headless: true })
  try {
    const preview = await previewKeyFrame(browser)
    const desktop = await startVite(DESKTOP_DIR)
    try {
      const coords = {}
      for (const theme of ["dark", "light"]) coords[theme] = await captureDesktop(browser, desktop.url, preview, theme)
      for (const theme of ["dark", "light"]) await captureMobile(browser, desktop.url + "?mobile=1", preview, theme)
      mkdirSync(path.dirname(MANIFEST_PATH), { recursive: true })
      const manifest = {
        desktop: { width: DESKTOP.width, height: DESKTOP.height, scale: DESKTOP.scale, coords },
        mobile: { width: MOBILE.width, height: MOBILE.height, scale: MOBILE.scale },
        avatars: { frames: AVATAR_FRAMES, intervalMs: AVATAR_INTERVAL_MS },
      }
      writeFileSync(MANIFEST_PATH, JSON.stringify(manifest, null, 2) + "\n")
    } finally {
      await desktop.stop()
    }
  } finally {
    await browser.close()
  }
  console.log("Captured real Mango 2.0 Desktop and iOS frames into " + CAPTURES_DIR)
}

main().catch((error) => {
  console.error(error)
  process.exit(1)
})
