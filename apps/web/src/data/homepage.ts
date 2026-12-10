export type HeroTabId = "agents" | "tasks" | "browser" | "themes" | "ios"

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
  "curl -fsSL https://raw.githubusercontent.com/fernando-pineda/mango-ade/develop/install.sh | sh"
export const GITHUB_URL = "https://github.com/fernando-pineda/mango-ade"
export const RELEASES_URL = "https://github.com/fernando-pineda/mango-ade/releases"
export const DOCS_URL = "https://github.com/fernando-pineda/mango-ade#readme"

export const MEET_MANGO_VIDEO = {
  src: "/video/meet-mango.mp4",
  poster: "/video/meet-mango-poster.webp",
  width: 1920,
  height: 1080,
} as const

const DESKTOP_SIZE = { width: 2880, height: 1800 } as const
const IOS_SIZE = { width: 1170, height: 2532 } as const

export const DESKTOP_SCREENSHOTS: Record<
  "agent" | "split" | "tasks" | "browser" | "agentLight" | "splitLight" | "tasksLight" | "settings",
  ScreenshotAsset
> = {
  agent: {
    id: "desktop-agent",
    src: "/screenshots/desktop-agent-dark.webp",
    ...DESKTOP_SIZE,
    title: "Persistent orchestrator agent",
    subtitle: "Atlas · Claude Code · vps",
    caption:
      "A persistent agent runs its own terminal, splits the work into tasks, and keeps its workers grouped under its animated avatar.",
    alt: "Mango Desktop showing the Atlas agent terminal, its workers in the Agents sidebar, and the live floating browser window",
  },
  split: {
    id: "desktop-split",
    src: "/screenshots/desktop-split-dark.webp",
    ...DESKTOP_SIZE,
    title: "Split panes for every worker",
    subtitle: "web-landing + promo-video",
    caption:
      "Open two workers side by side with live xterm terminals that stay warm across restarts and reconnects.",
    alt: "Mango Desktop with two worker terminals in split panes, web-landing checks on the left and promo-video render on the right",
  },
  tasks: {
    id: "desktop-tasks",
    src: "/screenshots/desktop-tasks-dark.webp",
    ...DESKTOP_SIZE,
    title: "Tasks Kanban with live workers",
    subtitle: "Backlog · In Progress · Review · Done",
    caption:
      "Agents create tasks and assign a live worker to each card. Scheduled tasks for every agent sit right below the board.",
    alt: "Mango Desktop Tasks view with a four-column Kanban board, live worker chips on cards, and the scheduled tasks list",
  },
  browser: {
    id: "desktop-browser",
    src: "/screenshots/desktop-browser-dark.webp",
    ...DESKTOP_SIZE,
    title: "Agent browser with one-click takeover",
    subtitle: "Take control · Release control",
    caption:
      "Open the floating browser to watch the agent's page full size, then take control whenever you need to drive.",
    alt: "Mango Desktop agent screen dialog showing the agent browser on localhost with the Take control button",
  },
  agentLight: {
    id: "desktop-agent-light",
    src: "/screenshots/desktop-agent-light.webp",
    ...DESKTOP_SIZE,
    title: "Light theme",
    subtitle: "BoardUI · light",
    caption: "Every screen follows the BoardUI tokens, so light, dark, and system themes all look native.",
    alt: "Mango Desktop in the light theme showing the Atlas agent terminal and the Agents sidebar",
  },
  splitLight: {
    id: "desktop-split-light",
    src: "/screenshots/desktop-split-light.webp",
    ...DESKTOP_SIZE,
    title: "Split panes in light mode",
    subtitle: "BoardUI · light",
    caption: "Split panes, worker terminals, and the usage footer in the light theme.",
    alt: "Mango Desktop in the light theme with two worker terminals in split panes",
  },
  tasksLight: {
    id: "desktop-tasks-light",
    src: "/screenshots/desktop-tasks-light.webp",
    ...DESKTOP_SIZE,
    title: "Tasks Kanban in light mode",
    subtitle: "BoardUI · light",
    caption: "The same board with assigned workers and scheduled tasks, in the light theme.",
    alt: "Mango Desktop Tasks Kanban board in the light theme",
  },
  settings: {
    id: "desktop-settings",
    src: "/screenshots/desktop-settings-light.webp",
    ...DESKTOP_SIZE,
    title: "Settings",
    subtitle: "Appearance · Machines · Providers",
    caption: "Pick System, Light, or Dark, and manage machines, providers, usage, notifications, and mods.",
    alt: "Mango Desktop Settings modal in the light theme with the Appearance section and the color mode switch",
  },
}

export const IOS_SCREENS: Record<"terminal" | "tasks" | "drawer" | "agent" | "tasksLight", ScreenshotAsset> = {
  terminal: {
    id: "ios-terminal",
    src: "/screenshots/ios-terminal-dark.webp",
    ...IOS_SIZE,
    title: "Live terminal",
    subtitle: "iPhone · Tailscale QUIC",
    caption: "Follow any worker's terminal live and send it a message from the composer.",
    alt: "Mango iOS app showing the web-landing worker terminal with the message composer",
  },
  tasks: {
    id: "ios-tasks",
    src: "/screenshots/ios-tasks-dark.webp",
    ...IOS_SIZE,
    title: "Tasks board",
    subtitle: "In Progress · live workers",
    caption: "Swipe through Backlog, In Progress, Review, and Done, and jump into any assigned worker.",
    alt: "Mango iOS app Tasks board on the In Progress column with live worker chips",
  },
  drawer: {
    id: "ios-drawer",
    src: "/screenshots/ios-drawer-dark.webp",
    ...IOS_SIZE,
    title: "Agents drawer",
    subtitle: "Agents · Tasks",
    caption: "The drawer mirrors the desktop sidebar: agents with their avatars and workers, plus the Tasks tab.",
    alt: "Mango iOS app drawer with Agents and Tasks tabs, the Atlas and Nova agents, and their workers",
  },
  agent: {
    id: "ios-agent",
    src: "/screenshots/ios-agent-dark.webp",
    ...IOS_SIZE,
    title: "Agent on the go",
    subtitle: "Atlas · Claude Code",
    caption: "Check in with a persistent agent and hand it the next instruction from your phone.",
    alt: "Mango iOS app showing the Atlas agent terminal with the message composer",
  },
  tasksLight: {
    id: "ios-tasks-light",
    src: "/screenshots/ios-tasks-light.webp",
    ...IOS_SIZE,
    title: "Light theme",
    subtitle: "Tasks · light",
    caption: "The iOS app follows the same light and dark themes as the desktop.",
    alt: "Mango iOS app Tasks board in the light theme",
  },
}

export const IOS_SCREENSHOTS: readonly [ScreenshotAsset, ...ScreenshotAsset[]] = [
  IOS_SCREENS.terminal,
  IOS_SCREENS.tasks,
  IOS_SCREENS.drawer,
  IOS_SCREENS.agent,
  IOS_SCREENS.tasksLight,
]

export const FAQ_ITEMS: readonly FaqItem[] = [
  {
    question: "What is Mango ADE?",
    answer:
      "Mango is an open-source agentic development environment built with Rust and Tauri 2. A lightweight daemon owns your agent terminals, persistent orchestrator agents, Tasks board, agent browsers, and Vault secrets across your Mac, Linux VPS, and iPhone.",
  },
  {
    question: "What is new in Mango 2.0?",
    answer:
      "A BoardUI redesign with light and dark themes, expressive animated agent avatars, an Agents and Tasks sidebar, a Tasks Kanban with live workers and scheduled tasks, and a floating browser window beside every persistent agent.",
  },
  {
    question: "Which coding agents work with Mango?",
    answer:
      "Any terminal agent works, including Claude Code, Codex, and Antigravity. Persistent agents launch their CLI with its own native MCP servers, and Mango adds its mango MCP on top for workers, tasks, scheduled tasks, and the browser.",
  },
  {
    question: "How do my Mac, VPS, and iPhone connect?",
    answer:
      "Mango connects over QUIC inside your private Tailscale tailnet. The daemon verifies each device's Tailscale identity, so there are no passwords to manage, no public ports to open, and reconnects are instant when you change networks.",
  },
  {
    question: "How does Vault keep secrets out of agent context?",
    answer:
      "Secrets stay encrypted in the daemon. mango secret run injects them into a subprocess environment and mango secret fill types them into the agent browser, so values never land in the prompt or the terminal scrollback.",
  },
  {
    question: "Does a daemon restart kill my running agents?",
    answer:
      "No. Every terminal is owned by a small session holder process that keeps the PTY alive on its own. When you update or restart the daemon, it reconnects to every running holder with no lost sessions.",
  },
]

export function answerMangoQuestion(rawQuery: string): string {
  const q = rawQuery.toLowerCase()
  if (q.includes("ios") || q.includes("iphone") || q.includes("mobile") || q.includes("phone")) {
    return "The Mango iOS app connects to your daemons over Tailscale QUIC. It gives you live terminals, the Tasks board, your agents and their workers, push notifications, and instant handoff back to the desktop."
  }
  if (q.includes("vault") || q.includes("secret") || q.includes("key") || q.includes("password")) {
    return "Vault stores secrets in your daemon and injects them on demand with mango secret run (subprocess environment) or mango secret fill (agent browser). Plain values never appear in terminal output, timelines, or agent prompts."
  }
  if (q.includes("browser") || q.includes("display") || q.includes("chrome")) {
    return "Each persistent agent gets its own browser. Mango shows it live in a floating window beside the agent's terminal, and one click opens it full size so you can take control and hand it back."
  }
  if (q.includes("task") || q.includes("kanban") || q.includes("schedul")) {
    return "The Tasks tab shows a Kanban board of tasks created by you or your agents, each with its owning agent and assigned live worker. Scheduled tasks for every agent run on their own and show up in the same view."
  }
  if (q.includes("agent") || q.includes("mcp") || q.includes("worker")) {
    return "Persistent agents are terminals running a coding agent CLI such as Claude Code, Codex, or Antigravity with their own native MCP servers plus the mango MCP. They spawn workers, manage tasks, and report back to you."
  }
  if (q.includes("price") || q.includes("cost") || q.includes("free") || q.includes("license") || q.includes("open")) {
    return "Mango ADE is open source and self-hosted on your own Mac and Linux VPS. There are no per-seat fees and no cloud lock-in."
  }
  if (q.includes("install") || q.includes("setup") || q.includes("start") || q.includes("download")) {
    return "Run the one-line installer on macOS or Linux, or download the native macOS app from GitHub Releases. mango doctor checks your daemon, Tailscale, and browser stack."
  }
  return "Mango runs a single Rust binary (daemon, CLI, and MCP) alongside native Tauri 2 apps for macOS and iOS. Everything connects over Tailscale QUIC with warm terminals, persistent agents, a Tasks board, agent browsers, and Vault."
}
