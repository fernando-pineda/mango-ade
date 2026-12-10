import type { ReactNode } from "react"
import { renderToStaticMarkup } from "react-dom/server"
import { beforeEach, describe, expect, it, vi } from "vitest"

vi.mock("open-bot-avatar/dom", () => ({
  mountAvatar: () => ({ update: () => {}, destroy: () => {} }),
}))

vi.mock("./ipc", () => ({
  botTerminal: vi.fn(),
  listBots: vi.fn(),
  botProviders: vi.fn(),
  checkBotProviders: vi.fn(),
  deleteBot: vi.fn(),
  setBotProviderEnabled: vi.fn(),
}))

vi.mock("@/terminal/terminal-area", () => ({ useBox: () => null }))

vi.mock("@/terminal/terminal-pane", () => ({
  TerminalPane: ({ session }: { session: number }) => <div data-terminal-pane={session} />,
}))

vi.mock("./screen-dialog", () => ({
  ScreenDialog: ({ open }: { open: boolean }): ReactNode => <output data-screen-dialog={String(open)} />,
}))

vi.mock("./tasks-dialog", () => ({ TasksDialog: () => null }))

import type { Session } from "@/lib/ipc"
import { placesStore, type SessionEntry } from "@/state/places"

import { BotView } from "./bot-view"
import type { ListedBot } from "./ipc"
import { botsStore, shownBotStore } from "./store"

function listed(terminal: number | null): ListedBot {
  return {
    bot: {
      id: 3,
      spec: {
        name: "Mango",
        avatar: { shape: "circle", color: "#ff6a1a" },
        provider: "demo",
        effort: null,
        soul: "",
        instructions: "",
        extra_args: "",
      },
    },
    terminal,
  }
}

function showAgent(terminal: number | null) {
  botsStore.set(new Map([["local", { bots: [listed(terminal)], providers: [], error: null, providersError: null }]]))
  shownBotStore.set({ place: "local", bot: 3 })
}

function runningTerminal(id: number) {
  const session: Session = { id, parent: null, name: "bot", cwd: "/", state: null, statusText: null, lastActivityMs: 0, program: null, running: true, mobileViewing: false, ownerBot: 3 }
  const key = `local:${String(id)}`
  const entry: SessionEntry = { key, place: "local", placeLabel: "local", parentKey: null, agentKey: key, session }
  placesStore.set({ places: [], sessions: new Map([[key, entry]]), displays: new Set() })
}

describe("BotView", () => {
  beforeEach(() => {
    placesStore.set({ places: [], sessions: new Map(), displays: new Set() })
  })

  it("anchors the floating browser window over a running terminal and drops the header button", () => {
    runningTerminal(11)
    showAgent(11)

    const html = renderToStaticMarkup(<BotView />)

    expect(html).toContain('data-terminal-pane="11"')
    expect(html).toContain('aria-label="Open agent browser"')
    expect(html).toContain('data-screen-dialog="false"')
    expect(html).not.toContain('aria-label="View screen"')
  })

  it("shows the floating browser window next to the start prompt when there is no terminal", () => {
    showAgent(null)

    const html = renderToStaticMarkup(<BotView />)

    expect(html).toContain('data-bot-terminal="none"')
    expect(html).toContain('aria-label="Open agent browser"')
  })
})
