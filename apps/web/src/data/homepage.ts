export type HeroTabId =
  | "agents"
  | "displays"
  | "bots"
  | "files"
  | "vault"
  | "timeline"
  | "ios"

export type BadgeTone =
  | "orange"
  | "emerald"
  | "violet"
  | "sky"
  | "amber"
  | "fuchsia"
  | "rose"

export interface AgentRow {
  readonly id: string
  readonly name: string
  readonly place: "Host" | "Local"
  readonly status: "working" | "waiting" | "done"
  readonly statusText: string
  readonly branch: string
  readonly ram: string
  readonly latency: string
  readonly age: string
  readonly mobileViewing?: boolean
  readonly parent?: string
  readonly terminalLines: readonly string[]
}

export interface LatencyBucket {
  readonly label: string
  readonly local: number
  readonly vps: number
  readonly mobile: number
}

export interface WaterfallSpan {
  readonly id: string
  readonly name: string
  readonly kind: "root" | "agent" | "tool" | "vault" | "message"
  readonly depth: number
  readonly startPct: number
  readonly widthPct: number
  readonly duration: string
  readonly detail: string
  readonly tone: "neutral" | "violet" | "orange" | "blue" | "emerald"
}

export interface GuardDot {
  readonly id: string
  readonly xPct: number
  readonly yPct: number
  readonly passed: boolean
  readonly title: string
  readonly badge: "Blocked" | "Injected" | "Verified"
  readonly reason: string
  readonly sample: string
  readonly time: string
}

export interface FaqItem {
  readonly question: string
  readonly answer: string
}

export const INSTALL_COMMAND = "curl -fsSL https://raw.githubusercontent.com/fernando-pineda/mango-ade/develop/scripts/install.sh | sh"
export const GITHUB_URL = "https://github.com/fernando-pineda/mango-ade"
export const RELEASES_URL = "https://github.com/fernando-pineda/mango-ade/releases"
export const DOCS_URL = "https://github.com/fernando-pineda/mango-ade#readme"

export const AGENT_ROWS: readonly AgentRow[] = [
  {
    id: "orchestrator",
    name: "orchestrator",
    place: "Host",
    status: "working",
    statusText: "coordinating 3 workers",
    branch: "develop",
    ram: "24 MB",
    latency: "1.4ms",
    age: "12s ago",
    mobileViewing: true,
    terminalLines: [
      "$ mango session list --place host",
      "orchestrator     working   coordinating 3 workers   develop",
      "  worker-web     working   verifying Playwright diff feat/homepage",
      "  worker-ios     waiting   TestFlight build 4 ready  feat/ios",
      "$ mango send worker-web 'run desktop + mobile visual check'",
      "delivered to worker-web (0.8ms)",
    ],
  },
  {
    id: "worker-web",
    name: "worker-web",
    place: "Host",
    status: "working",
    statusText: "building apps/web",
    branch: "feat/homepage",
    ram: "31 MB",
    latency: "1.8ms",
    age: "48s ago",
    parent: "orchestrator",
    terminalLines: [
      "$ pnpm --dir apps/web check",
      "tsc --noEmit ✓  eslint . ✓  vite build ✓ (412ms)",
      "$ mango status working 'Playwright desktop + mobile audit'",
      "desktop 1440x900: 0 overflow, all 7 views interactive",
      "mobile  390x844:  0 overflow, 60fps transitions",
    ],
  },
  {
    id: "worker-ios",
    name: "worker-ios",
    place: "Local",
    status: "waiting",
    statusText: "ready for TestFlight",
    branch: "feat/ios",
    ram: "19 MB",
    latency: "0.3ms",
    age: "3m ago",
    terminalLines: [
      "$ pnpm --dir apps/desktop ios:testflight",
      "Signed Mango.ipa (arm64, Team ID verified)",
      "Uploaded build 4 to App Store Connect -> Internal Testing",
      "$ mango status waiting 'TestFlight Build 4 live for review'",
    ],
  },
  {
    id: "display-qa",
    name: "display-qa",
    place: "Host",
    status: "working",
    statusText: "inspecting staging UI",
    branch: "feat/display",
    ram: "28 MB",
    latency: "1.9ms",
    age: "8m ago",
    terminalLines: [
      "$ mango browser open https://staging.mango.local",
      "display :42 (1280x800, cgroup isolated, H.264 idle)",
      "$ mango browser click 640 310",
      "clicked button 'Take control' -> agent input paused",
    ],
  },
  {
    id: "vault-audit",
    name: "vault-audit",
    place: "Host",
    status: "done",
    statusText: "PR #68 checks green",
    branch: "fix/vault-run",
    ram: "14 MB",
    latency: "1.2ms",
    age: "14m ago",
    terminalLines: [
      "$ mango vault run --entry DAYTONA_API_KEY -- ./scripts/e2e",
      "injected DAYTONA_API_KEY into child env (0 bytes in PTY)",
      "all 18 E2E assertions passed",
      "$ mango status done 'PR #68 ready'",
    ],
  },
  {
    id: "daemon-bench",
    name: "daemon-bench",
    place: "Local",
    status: "done",
    statusText: "0.3ms p95 key-to-screen",
    branch: "perf/pty-ring",
    ram: "11 MB",
    latency: "0.3ms",
    age: "19m ago",
    terminalLines: [
      "$ cargo test --workspace --locked",
      "test result: ok. 94 passed; 0 failed",
      "p50 key-to-screen: 0.21ms | p95: 0.34ms | idle CPU: 0.02%",
    ],
  },
]

export const DISPLAY_ACTIONS = [
  { time: "14:22:08", action: "open https://staging.mango.local/dashboard", kind: "browser" as const },
  { time: "14:22:11", action: "click 712 248 (Deploy preview)", kind: "input" as const },
  { time: "14:22:14", action: "screenshot 1280x800 -> preview-04.png", kind: "capture" as const },
  { time: "14:22:19", action: "fill [vault:STAGING_TOKEN] into input#token", kind: "vault" as const },
]

export const REMOTE_FILES = [
  { name: "apps/web/src/App.tsx", size: "4.2 KB", place: "Host", updated: "12s ago", kind: "code" as const },
  { name: "crates/mango-daemon/src/pty.rs", size: "18.6 KB", place: "Host", updated: "4m ago", kind: "code" as const },
  { name: "screenshots/homepage-desktop.png", size: "612 KB", place: "Host", updated: "1m ago", kind: "media" as const },
  { name: "Mango-1.0.0-aarch64.dmg", size: "14.8 MB", place: "Local", updated: "22m ago", kind: "archive" as const },
  { name: "SPEC.md", size: "21.4 KB", place: "Host", updated: "1h ago", kind: "doc" as const },
]

export const VAULT_ENTRIES = [
  { name: "DAYTONA_API_KEY", scope: "Host · E2E runners", lastUsed: "2m ago", uses: 14, mode: "env inject" },
  { name: "STRIPE_TEST_KEY", scope: "Host · billing-qa", lastUsed: "18m ago", uses: 6, mode: "browser fill" },
  { name: "ASC_API_KEY", scope: "Local · ios-testflight", lastUsed: "41m ago", uses: 3, mode: "env inject" },
  { name: "GITHUB_RELEASE_TOKEN", scope: "Host · release-bot", lastUsed: "2h ago", uses: 9, mode: "env inject" },
]

export const TIMELINE_EVENTS = [
  { time: "12s ago", actor: "orchestrator", badge: "message" as const, text: "Sent task brief to worker-web over session bus" },
  { time: "34s ago", actor: "worker-web", badge: "status" as const, text: "Reported working: Playwright desktop + mobile verification" },
  { time: "2m ago", actor: "display-qa", badge: "display" as const, text: "fill [vault:STAGING_TOKEN] on display :42 (no plaintext stored)" },
  { time: "5m ago", actor: "worker-ios", badge: "status" as const, text: "Reported waiting: TestFlight build 4 ready (iOS push sent)" },
  { time: "11m ago", actor: "vault-audit", badge: "vault" as const, text: "Injected DAYTONA_API_KEY via mango vault run" },
]

export const LATENCY_BUCKETS: readonly LatencyBucket[] = [
  { label: "08:00", local: 18, vps: 38, mobile: 54 },
  { label: "", local: 22, vps: 42, mobile: 62 },
  { label: "", local: 16, vps: 35, mobile: 48 },
  { label: "10:00", local: 28, vps: 56, mobile: 74 },
  { label: "", local: 20, vps: 40, mobile: 58 },
  { label: "", local: 15, vps: 31, mobile: 44 },
  { label: "12:00", local: 19, vps: 39, mobile: 52 },
  { label: "", local: 14, vps: 27, mobile: 38 },
  { label: "", local: 11, vps: 22, mobile: 32 },
  { label: "14:00", local: 9, vps: 18, mobile: 26 },
  { label: "", local: 8, vps: 16, mobile: 24 },
  { label: "", local: 12, vps: 29, mobile: 46 },
  { label: "16:00", local: 9, vps: 17, mobile: 23 },
  { label: "", local: 7, vps: 14, mobile: 20 },
  { label: "", local: 6, vps: 13, mobile: 18 },
  { label: "18:00", local: 10, vps: 21, mobile: 30 },
  { label: "", local: 14, vps: 26, mobile: 36 },
  { label: "", local: 17, vps: 33, mobile: 45 },
  { label: "20:00", local: 21, vps: 41, mobile: 56 },
  { label: "", local: 19, vps: 37, mobile: 50 },
  { label: "", local: 22, vps: 43, mobile: 58 },
  { label: "22:00", local: 15, vps: 30, mobile: 41 },
  { label: "", local: 20, vps: 40, mobile: 54 },
  { label: "", local: 24, vps: 48, mobile: 64 },
]

export const WATERFALL_SPANS: readonly WaterfallSpan[] = [
  {
    id: "session",
    name: "Session",
    kind: "root",
    depth: 0,
    startPct: 0,
    widthPct: 100,
    duration: "5.84s",
    detail: "Host · Tailscale QUIC",
    tone: "neutral",
  },
  {
    id: "worker",
    name: "worker-homepage",
    kind: "agent",
    depth: 1,
    startPct: 0,
    widthPct: 84,
    duration: "4.92s",
    detail: "PTY holder · 28 MB",
    tone: "violet",
  },
  {
    id: "open",
    name: "mango browser open",
    kind: "tool",
    depth: 2,
    startPct: 4,
    widthPct: 16,
    duration: "920ms",
    detail: "display :42 · 1280x800",
    tone: "orange",
  },
  {
    id: "vault",
    name: "mango vault fill",
    kind: "vault",
    depth: 2,
    startPct: 22,
    widthPct: 11,
    duration: "410ms",
    detail: "0 bytes in context",
    tone: "blue",
  },
  {
    id: "verify",
    name: "playwright-visual-diff",
    kind: "tool",
    depth: 2,
    startPct: 35,
    widthPct: 24,
    duration: "1.46s",
    detail: "desktop + mobile",
    tone: "blue",
  },
  {
    id: "bot",
    name: "acp-bot-summary",
    kind: "tool",
    depth: 3,
    startPct: 50,
    widthPct: 17,
    duration: "1.08s",
    detail: "vibe-acp · artifact",
    tone: "orange",
  },
  {
    id: "report",
    name: "mango status done",
    kind: "message",
    depth: 2,
    startPct: 68,
    widthPct: 26,
    duration: "1.42s",
    detail: "iOS push + bus notify",
    tone: "emerald",
  },
]

export const GUARD_DOTS: readonly GuardDot[] = [
  { id: "g1", xPct: 3, yPct: 18, passed: true, title: "Vault Run", badge: "Injected", reason: "Scoped DAYTONA_API_KEY injected into child process environment only.", sample: "mango vault run --entry DAYTONA_API_KEY -- ./scripts/e2e", time: "00:14" },
  { id: "g2", xPct: 6, yPct: 26, passed: true, title: "Tailscale Auth", badge: "Verified", reason: "QUIC peer verified against owner Tailscale identity. Zero login prompt needed.", sample: "peer macbook-pro.tailnet -> host daemon (0.9ms)", time: "00:42" },
  { id: "g3", xPct: 9, yPct: 24, passed: true, title: "Vault Fill", badge: "Injected", reason: "Filled staging login form directly inside isolated Xvfb display :42.", sample: "mango vault fill --entry STAGING_PASS --selector input[type=password]", time: "01:10" },
  { id: "g4", xPct: 12, yPct: 19, passed: true, title: "iOS Handoff", badge: "Verified", reason: "iPhone attached read-write; desktop preserved mobile PTY cols cleanly.", sample: "ios-client attached to orchestrator (44x32 cols held)", time: "01:48" },
  { id: "g5", xPct: 15, yPct: 21, passed: true, title: "Vault Run", badge: "Injected", reason: "Injected GITHUB_RELEASE_TOKEN without logging or echoing to scrollback.", sample: "mango vault run --entry GITHUB_RELEASE_TOKEN -- gh release create", time: "02:15" },
  { id: "g6", xPct: 18, yPct: 20, passed: true, title: "Cgroup Isolation", badge: "Verified", reason: "Agent display Chrome launched inside dedicated systemd user scope.", sample: "mango-display-42.scope active (PID 18422)", time: "02:50" },
  { id: "g7", xPct: 22, yPct: 13, passed: true, title: "Session Holder", badge: "Verified", reason: "Daemon upgraded in-place; 6 PTY holders reconnected with zero output loss.", sample: "reattached 6/6 live session holders in 18ms", time: "03:20" },
  { id: "g8", xPct: 25, yPct: 16, passed: true, title: "Vault Run", badge: "Injected", reason: "Injected ASC_API_KEY into local TestFlight upload command.", sample: "mango vault run --entry ASC_API_KEY -- pnpm ios:testflight", time: "03:55" },
  { id: "g9", xPct: 28, yPct: 14, passed: true, title: "Display Guard", badge: "Verified", reason: "Agent browser input paused immediately when owner clicked Take control.", sample: "owner takeover active on display :42", time: "04:30" },
  { id: "g10", xPct: 31, yPct: 22, passed: true, title: "Tailscale Auth", badge: "Verified", reason: "iPhone 16 Pro reconnected over cellular Tailscale QUIC seamlessly.", sample: "peer iphone-16-pro -> host daemon (resumed stream)", time: "05:05" },
  { id: "g11", xPct: 34, yPct: 28, passed: true, title: "Vault Fill", badge: "Injected", reason: "Credential submitted inside isolated browser; URL query stripped from timeline.", sample: "open https://console.cloud.example/auth (sanitized)", time: "05:40" },
  { id: "g12", xPct: 39, yPct: 58, passed: false, title: "Vault Guard", badge: "Blocked", reason: "Agent tried to read another session's display (:19). Denied by caller identity boundary.", sample: "mango browser screenshot --display :19 -> EPERM caller mismatch", time: "06:18" },
  { id: "g13", xPct: 42, yPct: 52, passed: false, title: "Vault Guard", badge: "Blocked", reason: "Agent requested raw secret plaintext outside vault run. Policy blocked stdout exposure.", sample: "mango vault get STRIPE_LIVE_KEY -> denied (use vault run or fill)", time: "06:44" },
  { id: "g14", xPct: 45, yPct: 54, passed: false, title: "Display Guard", badge: "Blocked", reason: "Agent attempted display resize while owner was viewing. Only owner may resize.", sample: "display.resize(1920x1080) -> refused for non-owner caller", time: "07:12" },
  { id: "g15", xPct: 48, yPct: 47, passed: false, title: "Vault Guard", badge: "Blocked", reason: "Unscoped process tried to access vault entry without matching session key.", sample: "missing MANGO_SESSION_KEY -> rejected at unix socket", time: "07:45" },
  { id: "g16", xPct: 52, yPct: 50, passed: false, title: "Vault Guard", badge: "Blocked", reason: "Cross-place message from Local agent to Host agent rejected by isolation policy.", sample: "mango send host:orchestrator -> places are strictly isolated", time: "08:20" },
  { id: "g17", xPct: 55, yPct: 57, passed: false, title: "Vault Guard", badge: "Blocked", reason: "Agent requested raw secret value. Replaced with scoped env injection via mango vault run; zero bytes entered PTY or context.", sample: "echo $STRIPE_LIVE_KEY -> blocked; use mango vault run instead", time: "09:12" },
  { id: "g18", xPct: 60, yPct: 22, passed: true, title: "Vault Run", badge: "Injected", reason: "Scoped API key injected cleanly into build pipeline; redacted from logs.", sample: "mango vault run --entry FAL_KEY -- ./scripts/render.sh", time: "09:48" },
  { id: "g19", xPct: 64, yPct: 16, passed: true, title: "iOS Quick Reply", badge: "Verified", reason: "Push notification reply delivered to waiting Host agent terminal.", sample: "reply 'ship PR #68' -> orchestrator PTY", time: "10:15" },
  { id: "g20", xPct: 68, yPct: 20, passed: true, title: "Session Bus", badge: "Verified", reason: "Parent received completion message and check summary from child worker.", sample: "worker-web -> orchestrator (240 bytes)", time: "10:42" },
  { id: "g21", xPct: 72, yPct: 14, passed: true, title: "Vault Fill", badge: "Injected", reason: "Injected credentials into isolated Chrome profile without clipboard use.", sample: "mango vault fill --entry STAGING_ADMIN", time: "11:10" },
  { id: "g22", xPct: 76, yPct: 25, passed: true, title: "Tailscale Auth", badge: "Verified", reason: "Zero-trust QUIC stream verified; zero open public ports on VPS.", sample: "tailscale whois ok (owner device)", time: "11:36" },
  { id: "g23", xPct: 80, yPct: 18, passed: true, title: "Session Holder", badge: "Verified", reason: "Scrollback ring stayed within 24 MB budget during heavy build output.", sample: "worker-web ring buffer trimmed cleanly", time: "12:04" },
  { id: "g24", xPct: 84, yPct: 15, passed: true, title: "Vault Run", badge: "Injected", reason: "Injected OPENAI_API_KEY into isolated test runner cleanly.", sample: "mango vault run --entry OPENAI_API_KEY -- bun test", time: "12:28" },
  { id: "g25", xPct: 89, yPct: 21, passed: true, title: "iOS Handoff", badge: "Verified", reason: "Mobile viewer disconnected; desktop automatically restored full terminal grid.", sample: "orchestrator resized to 168x48", time: "12:51" },
  { id: "g26", xPct: 94, yPct: 13, passed: true, title: "Display Cleanup", badge: "Verified", reason: "Idle agent display cgroup torn down cleanly after 15m inactivity.", sample: "mango-display-42.scope exited 0", time: "13:15" },
]

export const DEFAULT_SELECTED_GUARD_ID = "g17"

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
