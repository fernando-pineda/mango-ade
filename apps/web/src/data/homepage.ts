export type HeroTabId = "agents" | "generative" | "apps" | "design" | "tasks" | "browser" | "ios"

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
  readonly srcDark: string
  readonly srcLight: string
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

const DESKTOP_SIZE = { width: 3024, height: 1964 } as const
const IOS_SIZE = { width: 1206, height: 2622 } as const

type ScreenshotCopy = Pick<ScreenshotAsset, "title" | "subtitle" | "caption" | "alt">

export function assetSrc(asset: ScreenshotAsset, dark: boolean): string {
  return dark ? asset.srcDark : asset.srcLight
}

function desktopAsset(name: string, copy: ScreenshotCopy): ScreenshotAsset {
  return {
    id: "desktop-" + name,
    srcDark: "/screenshots/desktop-" + name + "-dark.webp",
    srcLight: "/screenshots/desktop-" + name + "-light.webp",
    ...DESKTOP_SIZE,
    ...copy,
  }
}

function iosAsset(name: string, copy: ScreenshotCopy): ScreenshotAsset {
  return {
    id: "ios-" + name,
    srcDark: "/screenshots/ios-" + name + "-dark.webp",
    srcLight: "/screenshots/ios-" + name + "-light.webp",
    ...IOS_SIZE,
    ...copy,
  }
}

export const DESKTOP_SCREENSHOTS = {
  agent: desktopAsset("agent", {
    title: "Persistent agent chat",
    subtitle: "Atlas · Claude Code · vps",
    caption:
      "Talk to a persistent agent in a BoardUI chat. Pick a model and effort, mention other agents with @, generate images inline, and watch its browser live.",
    alt: "Mango Desktop showing the Atlas agent chat with an inline generated image, an @Nova mention, its workers in the sidebar, and the live agent browser",
  }),
  generative: desktopAsset("genui", {
    title: "Generative UI cards",
    subtitle: "Metrics · Charts · Tables",
    caption:
      "Agents answer with cards instead of walls of text. Charts, stat metrics, tables, maps, weather, questionnaires, carousels, and media render right in the chat.",
    alt: "Mango Desktop agent chat with Generative UI stat metric cards and an area chart of daily signups",
  }),
  apps: desktopAsset("apps", {
    title: "Mango Apps with Rust backends",
    subtitle: "Launch Tracker · vps · Running",
    caption:
      "Agents build self-contained web apps with persistent storage and an optional Rust backend that the daemon builds and keeps running, live in the Apps tab on Desktop and iPhone.",
    alt: "Mango Desktop Apps tab running the Launch Tracker app next to its Rust Backend panel with the runtime log",
  }),
  widgets: desktopAsset("widgets", {
    title: "iOS Home Screen widgets",
    subtitle: "Small · Medium · Large",
    caption:
      "Agents design native WidgetKit widgets with timers, charts, and interactive buttons, then preview them in chat and in Apps > Widgets before they reach your Home Screen.",
    alt: "Mango Desktop Apps Widgets view with live previews of the Airmail, Launch countdown, Next meeting, Pickleball, and Weekly signups widgets",
  }),
  design: desktopAsset("design", {
    title: "UI journey review canvas",
    subtitle: "Light and Dark screens · pinned comments",
    caption:
      "Agents publish real Light and Dark screenshots as journeys with decision nodes and labelled edges. Pin a comment on a frame and it reaches the author agent with the screenshots.",
    alt: "Mango Desktop Design tab showing a journey canvas with four iPhone screens, a decision node, labelled edges, numbered comment pins, and a minimap",
  }),
  tasks: desktopAsset("tasks", {
    title: "One Kanban for every machine",
    subtitle: "vps · mac · mac-mini",
    caption:
      "Agents, cards, and scheduled tasks from every connected machine on a single board. Each card is tagged with its machine and shows its live worker.",
    alt: "Mango Desktop Tasks view with a four-column Kanban board of cards tagged by machine, live worker chips, and the scheduled tasks list",
  }),
  browser: desktopAsset("browser", {
    title: "Native agent browser with takeover",
    subtitle: "Take control · release control",
    caption:
      "A native Rust engine drives the agent's browser and streams its page live. Take control of the agent's browser in one click and hand it back when you are done.",
    alt: "Mango Desktop agent screen dialog showing the agent's browser on localhost with the Take control button",
  }),
  creator: desktopAsset("creator", {
    title: "Agent creator",
    subtitle: "16 idle eye expressions",
    caption:
      "Design a persistent agent with a shape, any color, and one of 16 idle eye expressions, then choose its provider and the machine it lives on.",
    alt: "Mango Desktop New persistent agent dialog with the avatar shape picker, eye expression ring, and color swatches",
  }),
  components: desktopAsset("components", {
    title: "Custom components",
    subtitle: "Settings · Generative UI",
    caption:
      "Save any card an agent repeats as a reusable component, edit it with a live Light and Dark preview, and turn it off or delete it whenever you like.",
    alt: "Mango Desktop Settings Generative UI tab with the Deploy status custom component open in the live editor and its rendered preview",
  }),
}

export const IOS_SCREENS = {
  agent: iosAsset("agent", {
    title: "Agent chat on iPhone",
    subtitle: "Atlas · Claude Code",
    caption: "The same persistent chat on your phone, with inline image generation and every model and effort option.",
    alt: "Mango iOS app agent chat with an inline generated image and the message composer",
  }),
  generative: iosAsset("genui", {
    title: "Generative UI on iPhone",
    subtitle: "Metrics · Charts",
    caption: "Stat metrics, charts, and tables render as native cards in the chat.",
    alt: "Mango iOS app agent chat with Generative UI stat metric cards and an area chart",
  }),
  tasks: iosAsset("tasks", {
    title: "Unified tasks board",
    subtitle: "In Progress · every machine",
    caption: "Swipe through Backlog, In Progress, Review, and Done across every machine, tagged by machine, and jump into any live worker.",
    alt: "Mango iOS app Tasks board on the In Progress column with cards from several machines and live worker chips",
  }),
  apps: iosAsset("apps", {
    title: "Mango Apps on iPhone",
    subtitle: "Launch Tracker · vps",
    caption: "Open the apps your agents build, with their storage and Rust backends, right from the drawer.",
    alt: "Mango iOS app running the Launch Tracker Mango App",
  }),
  widgets: iosAsset("widgets", {
    title: "Widget preview",
    subtitle: "Weekly signups · Medium",
    caption: "Preview each widget in every size before adding it to your Home Screen.",
    alt: "Mango iOS app widget preview of the Weekly signups widget at medium size",
  }),
}

export const IOS_SCREENSHOTS: readonly [ScreenshotAsset, ...ScreenshotAsset[]] = [
  IOS_SCREENS.agent,
  IOS_SCREENS.generative,
  IOS_SCREENS.tasks,
  IOS_SCREENS.apps,
  IOS_SCREENS.widgets,
]

export const FAQ_ITEMS: readonly FaqItem[] = [
  {
    question: "What is Mango ADE?",
    answer:
      "Mango is an open-source agentic development environment built with Rust and Tauri 2. A lightweight daemon owns your persistent agents, worker terminals, Tasks board, Mango Apps, agent browsers, and Vault secrets across your Mac, Linux VPS, and iPhone.",
  },
  {
    question: "What is new in Mango 2.7?",
    answer:
      "Persistent agent chat with Generative UI cards and inline image generation, Mango Apps with Rust backends, iOS Home Screen widgets, a UI journey review canvas in the Design tab, one Tasks board across every machine, and a native agent browser with one-click takeover.",
  },
  {
    question: "Which coding agents work with Mango?",
    answer:
      "Persistent agents run Claude Code, Codex, Antigravity, or OpenCode over ACP. Workers can be any terminal agent, and Mango adds its own mango MCP on top for workers, tasks, apps, widgets, design journeys, and the browser.",
  },
  {
    question: "What can agents build for me?",
    answer:
      "Agents publish Mango Apps with persistent storage and optional Rust backends, native Home Screen widgets, UI journeys for review, and Generative UI cards or reusable custom components right in the chat. They can also generate images inline.",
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
    return "The Mango iOS app connects to your daemons over Tailscale QUIC. It gives you agent chat with Generative UI, the unified Tasks board, Mango Apps, widget previews, push notifications, and instant handoff back to the desktop."
  }
  if (q.includes("widget") || q.includes("home screen")) {
    return "Agents design native iOS Home Screen widgets in small, medium, and large sizes with timers, charts, and interactive buttons. You preview them in chat and in Apps > Widgets, and data refreshes from a Mango App backend, an HTTP source, or agent updates. The WidgetKit extension is opt-in when you build the iOS app."
  }
  if (q.includes("design") || q.includes("journey") || q.includes("canvas") || q.includes("review")) {
    return "The Design tab is a review canvas. Agents publish real Light and Dark screenshots as journeys with decision nodes, labelled edges, and branches. You pin comments on frames and they go straight to the author agent."
  }
  if (q.includes("vault") || q.includes("secret") || q.includes("key") || q.includes("password")) {
    return "Vault stores secrets in your daemon and injects them on demand with mango secret run (subprocess environment) or mango secret fill (agent browser). Plain values never appear in terminal output, timelines, or agent prompts."
  }
  if (q.includes("browser") || q.includes("display") || q.includes("chrome")) {
    return "Each persistent agent gets its own browser, driven by a native Rust engine. Mango shows it live beside the chat, and one click opens it full size so you can take control of the agent's browser and hand it back."
  }
  if (q.includes("task") || q.includes("kanban") || q.includes("schedul")) {
    return "The Tasks tab shows one Kanban board with the agents, cards, and scheduled tasks of every connected machine, each tagged with its machine and its live worker."
  }
  if (q.includes("agent") || q.includes("mcp") || q.includes("worker") || q.includes("chat")) {
    return "Persistent agents are BoardUI chats running Claude Code, Codex, Antigravity, or OpenCode over ACP. They spawn workers, manage tasks, build apps and widgets, and report back to you."
  }
  if (q.includes("price") || q.includes("cost") || q.includes("free") || q.includes("license") || q.includes("open")) {
    return "Mango ADE is open source and self-hosted on your own Mac and Linux VPS. There are no per-seat fees and no cloud lock-in."
  }
  if (q.includes("install") || q.includes("setup") || q.includes("start") || q.includes("download")) {
    return "Run the one-line installer on macOS or Linux, or download the native macOS app from GitHub Releases. mango doctor checks your daemon, Tailscale, and browser stack."
  }
  if (/\bapps\b/.test(q) || q.includes("mango app") || q.includes("rust") || q.includes("backend")) {
    return "Mango Apps are self-contained web apps that agents build and publish with persistent storage. An app can ship a Rust backend that the daemon builds and keeps running, and it opens in the Apps tab on Desktop and iPhone."
  }
  return "Mango runs a single Rust binary (daemon, CLI, and MCP) alongside native Tauri 2 apps for macOS and iOS. Everything connects over Tailscale QUIC with persistent agents, a Tasks board, Mango Apps, agent browsers, and Vault."
}
