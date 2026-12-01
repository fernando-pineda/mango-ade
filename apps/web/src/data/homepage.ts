export type HeroTabId =
  | "agents"
  | "workers"
  | "displays"
  | "bots"
  | "ios"

export type BadgeTone =
  | "orange"
  | "emerald"
  | "violet"
  | "sky"
  | "amber"
  | "fuchsia"
  | "rose"

export interface ScreenshotAsset {
  readonly id: string
  readonly src: string
  readonly width: number
  readonly height: number
  readonly title: string
  readonly subtitle: string
  readonly caption: string
  readonly alt: string
}

export interface FaqItem {
  readonly question: string
  readonly answer: string
}

export const INSTALL_COMMAND =
  "curl -fsSL https://raw.githubusercontent.com/fernando-pineda/mango-ade/develop/scripts/install.sh | sh"
export const GITHUB_URL = "https://github.com/fernando-pineda/mango-ade"
export const RELEASES_URL = "https://github.com/fernando-pineda/mango-ade/releases"
export const DOCS_URL = "https://github.com/fernando-pineda/mango-ade#readme"

export const DESKTOP_SCREENSHOTS: Record<
  "workspace" | "tree" | "workers" | "release" | "browser" | "browserControl" | "bot",
  ScreenshotAsset
> = {
  workspace: {
    id: "desktop-workspace",
    src: "/screenshots/desktop-workspace.webp",
    width: 2880,
    height: 1640,
    title: "Multi-machine split workspace",
    subtitle: "dev-server + MacBook Pro",
    caption:
      "Coordinator and api-worker running side by side across dev-server and MacBook Pro over Tailscale QUIC.",
    alt: "Mango Desktop macOS app showing sidebar agent tree, split-pane terminal with mango session ls, mango doctor, and cargo test results",
  },
  tree: {
    id: "desktop-tree",
    src: "/screenshots/desktop-tree.webp",
    width: 2880,
    height: 1800,
    title: "Live agent tree across hosts",
    subtitle: "mango tree --all",
    caption:
      "Inspect parent and child workers across VPS and Mac with live status indicators, telemetry bars, and model usage.",
    alt: "Mango Desktop app displaying mango tree --all across macOS and VPS sessions with live CPU, RAM, and disk metrics",
  },
  workers: {
    id: "desktop-workers",
    src: "/screenshots/desktop-workers.webp",
    width: 2880,
    height: 1800,
    title: "Bot-spawned isolated workers",
    subtitle: "worktree + cargo test",
    caption:
      "Workers spawned into isolated git worktrees run test suites independently and report results back to parent sessions.",
    alt: "Mango Desktop app showing api-worker spawned by Shipper bot running cargo test with 74 passing tests",
  },
  release: {
    id: "desktop-release",
    src: "/screenshots/desktop-release.webp",
    width: 2880,
    height: 1800,
    title: "Release pipeline & H.264 stream",
    subtitle: "60fps · 0.4ms QUIC",
    caption:
      "Run full workspace checks, attach a zero-copy H.264 browser display stream, and notify Mac and iPhone on completion.",
    alt: "Mango Desktop app showing release-v1 session checks passing and H.264 display stream attached over Tailscale QUIC",
  },
  browser: {
    id: "desktop-browser",
    src: "/screenshots/desktop-browser.webp",
    width: 2880,
    height: 1800,
    title: "Embedded isolated browser",
    subtitle: "Agent driving display",
    caption:
      "Each Host agent gets an isolated Chrome display streamed inside a native Mango tab with one-click human takeover.",
    alt: "Mango Desktop embedded browser tab showing live localhost preview with Take control button",
  },
  browserControl: {
    id: "desktop-browser-control",
    src: "/screenshots/desktop-browser-control.webp",
    width: 2880,
    height: 1800,
    title: "Instant human takeover",
    subtitle: "Release control active",
    caption:
      "Click Take control to pause agent pointer and keyboard input immediately while you drive the live session yourself.",
    alt: "Mango Desktop embedded browser tab with Release control active after user takeover",
  },
  bot: {
    id: "desktop-bot",
    src: "/screenshots/desktop-bot.webp",
    width: 2880,
    height: 1800,
    title: "ACP Bot orchestration",
    subtitle: "Shipper · Claude Code",
    caption:
      "Built-in ACP bots inspect live sessions, spawn isolated workers, and stream structured tool calls and summaries.",
    alt: "Mango Desktop app showing Shipper ACP bot streaming tool calls and summarizing worker status",
  },
}

export const IOS_SCREENS: Record<
  "terminal" | "drawer" | "bot" | "files" | "keys" | "auth",
  ScreenshotAsset
> = {
  terminal: {
    id: "ios-terminal",
    src: "/screenshots/ios-terminal.webp",
    width: 1170,
    height: 2532,
    title: "Live Touch Terminal",
    subtitle: "iPhone · Tailscale QUIC",
    caption:
      "Switch between parent and child worker pills at the top, inspect live build logs, and send commands straight to the PTY.",
    alt: "Mango iOS app displaying live terminal for release-v1 with worker switcher pills and bottom message bar",
  },
  drawer: {
    id: "ios-drawer",
    src: "/screenshots/ios-drawer.webp",
    width: 1170,
    height: 2532,
    title: "Agent & Bot Drawer",
    subtitle: "VPS + Mac hierarchy",
    caption:
      "Slide-out navigation mirrors the exact desktop agent tree, ACP bots, Files, Vault, and Settings on your iPhone.",
    alt: "Mango iOS app slide-out drawer showing Agents tree, Bots list, and Files, Vault, Settings bar",
  },
  bot: {
    id: "ios-bot",
    src: "/screenshots/ios-bot.webp",
    width: 1170,
    height: 2532,
    title: "ACP Bot Chat",
    subtitle: "Shipper · Claude Code",
    caption:
      "Chat with ACP bots on the go, expand tool calls inline, and jump straight into any referenced worker terminal.",
    alt: "Mango iOS app displaying Shipper bot conversation with expandable tool calls",
  },
  files: {
    id: "ios-files",
    src: "/screenshots/ios-files.webp",
    width: 1170,
    height: 2532,
    title: "Remote Files Browser",
    subtitle: "vps · workspace tree",
    caption:
      "Browse repositories, inspect Cargo manifests, and preview remote files directly from your iPhone over QUIC.",
    alt: "Mango iOS app remote file browser listing apps, crates, scripts, Cargo.toml, and README.md on VPS",
  },
  keys: {
    id: "ios-keys",
    src: "/screenshots/ios-keys.webp",
    width: 1170,
    height: 2532,
    title: "Terminal Keys Sheet",
    subtitle: "Esc · Tab · ^C · Timeline",
    caption:
      "Thumb-friendly special key deck for Esc, Shift+Tab, Ctrl+C/D/Z/L, arrows, Timeline, and spawning new agents.",
    alt: "Mango iOS app terminal keys sheet showing Esc, Tab, Shift+Tab, control keys, and action buttons",
  },
  auth: {
    id: "ios-auth",
    src: "/screenshots/ios-auth.webp",
    width: 1170,
    height: 2532,
    title: "Waiting Prompt & Reply",
    subtitle: "auth-refactor · 14/14 checks",
    caption:
      "Get notified when an agent pauses for confirmation and reply from anywhere without opening your laptop.",
    alt: "Mango iOS app showing auth-refactor waiting for PR confirmation after 14 checks passed",
  },
}

export const IOS_SCREENSHOTS: readonly [ScreenshotAsset, ...ScreenshotAsset[]] = [
  IOS_SCREENS.terminal,
  IOS_SCREENS.drawer,
  IOS_SCREENS.bot,
  IOS_SCREENS.files,
  IOS_SCREENS.keys,
  IOS_SCREENS.auth,
]

export const FAQ_ITEMS: readonly FaqItem[] = [
  {
    question: "What is Mango ADE?",
    answer:
      "Mango is an open-source agentic development environment built with Rust and Tauri 2. A lightweight daemon owns your agent terminal sessions, isolated browser displays, ACP bots, remote files, and vault secrets across your Mac, Linux VPS, and iPhone.",
  },
  {
    question: "Which coding agents work with Mango?",
    answer:
      "Any CLI or terminal agent works out of the box, including Claude Code, Codex, Antigravity, Aider, and custom scripts. Agents drive Mango through normal shell commands (mango session, mango send, mango browser, mango vault) or the built-in MCP server.",
  },
  {
    question: "How do Host, Local, and iOS connect?",
    answer:
      "Mango connects over QUIC inside your private Tailscale tailnet. The daemon verifies your Tailscale device identity automatically, so there are no passwords to manage, no public ports to expose, and instant reconnection when you switch networks.",
  },
  {
    question: "How does Vault keep secrets out of agent context?",
    answer:
      "Secrets live encrypted inside the daemon. Agents never read raw secret values: mango vault run injects them directly into a subprocess environment, and mango vault fill types them directly into an isolated browser display so credentials never enter the LLM prompt or terminal scrollback.",
  },
  {
    question: "Does a daemon restart kill my running agents?",
    answer:
      "No. Every terminal session is owned by a minimal session holder process that keeps the PTY alive independently. When you upgrade or restart mango daemon, it reconnects to every running holder automatically with zero lost sessions.",
  },
]

export function answerMangoQuestion(rawQuery: string): string {
  const q = rawQuery.toLowerCase()
  if (q.includes("ios") || q.includes("iphone") || q.includes("mobile") || q.includes("phone")) {
    return "The Mango iOS app connects directly to your Host VPS daemon over Tailscale QUIC. It gives you a pure-black touch terminal, floating terminal keys, native push notifications when an agent waits or finishes, quick reply, and automatic desktop takeover handoff."
  }
  if (q.includes("vault") || q.includes("secret") || q.includes("key") || q.includes("password")) {
    return "Vault stores secrets in your daemon and injects them on demand via mango vault run (subprocess env) or mango vault fill (isolated display). Plaintext secrets never appear in PTY output, timeline logs, or agent prompts."
  }
  if (q.includes("browser") || q.includes("display") || q.includes("chrome") || q.includes("xvfb")) {
    return "Each Host agent gets an isolated 1280x800 virtual display in its own systemd cgroup with real Chrome and OS-level computer use input. H.264 video only encodes while you watch, and clicking Take control pauses agent input instantly."
  }
  if (q.includes("bot") || q.includes("acp") || q.includes("chat")) {
    return "Mango Bots connect to ACP providers like vibe-acp and agy acp with streaming tool calls, artifacts, memory, and direct orchestration over your Mango sessions."
  }
  if (q.includes("price") || q.includes("cost") || q.includes("free") || q.includes("license") || q.includes("open")) {
    return "Mango ADE is open source and self-hosted on your own Mac and Linux VPS. There are no per-seat fees or cloud lock-in."
  }
  if (q.includes("install") || q.includes("setup") || q.includes("start") || q.includes("download")) {
    return "Run the one-line installer on macOS or Linux, or download the native macOS .dmg from GitHub Releases. mango doctor checks your daemon, Tailscale, and display stack automatically."
  }
  return "Mango runs a single Rust binary (mango daemon + CLI + MCP) alongside native Tauri 2 apps for macOS and iOS. Everything connects over Tailscale QUIC with warm PTY session holders, isolated per-agent displays, ACP bots, remote files, and Vault secret injection."
}
