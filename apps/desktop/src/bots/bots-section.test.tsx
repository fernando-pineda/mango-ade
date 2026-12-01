import { act, createElement } from "react"
import { createRoot } from "react-dom/client"
import { renderToStaticMarkup } from "react-dom/server"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

vi.mock("./chat", () => ({
  BotChat: () => null,
}))

vi.mock("open-bot-avatar/dom", () => ({
  mountAvatar: () => ({
    update: () => {},
    destroy: () => {},
  }),
}))

vi.mock("./ipc", () => ({
  botHistory: vi.fn(),
  stopBot: vi.fn(),
  listBots: vi.fn(),
  botProviders: vi.fn(),
  checkBotProviders: vi.fn(),
  deleteBot: vi.fn(),
  onBotReport: vi.fn(),
  setBotProviderEnabled: vi.fn(),
}))

import { AgentsSidebar } from "@/sidebar/agents-sidebar"
import { placesStore } from "@/state/places"
import { viewStore } from "@/state/view"
import { togglePinBot, workspaceStore } from "@/state/workspace"

import { BotView } from "./bot-view"
import { BotRow, BotsSection, PinnedBotTile } from "./bots-section"
import { historyToUi } from "./chunks"
import { botHistory, deleteBot, listBots, type Bot, type StoredMessage } from "./ipc"
import {
  BOT_ACTIVITY_STORAGE_KEY,
  BOT_SEEN_STORAGE_KEY,
  botActivityStore,
  botKey,
  botSeenStore,
  botsStore,
  dispatchBotReport,
  getBotLastActivityMs,
  isBotUnseen,
  markBotSeen,
  recordBotActivity,
  refreshBots,
  removeBot,
  resetBotActivityAndSeen,
  resetBotHistoryCache,
  setCachedBotHistory,
  setLiveBotAvatarState,
  showBot,
  shownBotStore,
} from "./store"

function makeBot(id: number, name = `Bot ${String(id)}`): Bot {
  return {
    id,
    spec: {
      name,
      avatar: { shape: "circle", color: "#ff6a1a" },
      provider: "demo",
      model: "model-a",
      effort: null,
      soul: "",
      instructions: "",
      turn_reminder: "",
    },
  }
}

function reportMessage(text: string, sentAtMs: number): StoredMessage {
  return {
    role: "system",
    kind: "agent-report",
    agent: { session: 12, name: "worker", program: "shell" },
    parts: [{ type: "text", text }],
    sentAtMs,
  }
}

function createMemoryStorage(): Storage {
  const data = new Map<string, string>()
  return {
    get length() {
      return data.size
    },
    clear() {
      data.clear()
    },
    getItem(key: string) {
      return data.get(key) ?? null
    },
    key(index: number) {
      return [...data.keys()][index] ?? null
    },
    removeItem(key: string) {
      data.delete(key)
    },
    setItem(key: string, value: string) {
      data.set(key, value)
    },
  }
}

function createDomStub() {
  const noop = () => {}
  const FakeIFrame = function FakeIFrame() {}
  const FakeElement = function FakeElement() {}
  const FakeHTMLElement = function FakeHTMLElement() {}
  const FakeSVGElement = function FakeSVGElement() {}
  let resizeCallback: ((entries: Array<{ contentRect: { width: number; height: number } }>) => void) | null = null
  class FakeResizeObserver {
    constructor(callback: (entries: Array<{ contentRect: { width: number; height: number } }>) => void) {
      resizeCallback = callback
    }
    observe = () => {
      resizeCallback?.([{ contentRect: { width: 260, height: 400 } }])
    }
    unobserve = noop
    disconnect = noop
  }
  class FakeIntersectionObserver {
    observe = noop
    unobserve = noop
    disconnect = noop
  }
  const win = {
    event: undefined,
    addEventListener: noop,
    removeEventListener: noop,
    setTimeout: globalThis.setTimeout.bind(globalThis),
    clearTimeout: globalThis.clearTimeout.bind(globalThis),
    requestAnimationFrame: (callback: FrameRequestCallback) =>
      globalThis.setTimeout(() => {
        callback(Date.now())
      }, 0),
    cancelAnimationFrame: (id: number) => {
      globalThis.clearTimeout(id)
    },
    getComputedStyle: () => ({ getPropertyValue: () => "" }),
    matchMedia: () => ({
      matches: false,
      media: "",
      onchange: null,
      addListener: noop,
      removeListener: noop,
      addEventListener: noop,
      removeEventListener: noop,
      dispatchEvent: () => false,
    }),
    Element: FakeElement,
    HTMLElement: FakeHTMLElement,
    SVGElement: FakeSVGElement,
    HTMLIFrameElement: FakeIFrame,
    ResizeObserver: FakeResizeObserver,
    IntersectionObserver: FakeIntersectionObserver,
  }
  type StubNode = {
    nodeType: number
    tagName?: string
    style: Record<string, string>
    attributes: Record<string, string>
    textContent?: string
    nodeValue?: string
    ownerDocument?: unknown
    childNodes: StubNode[]
    scrollTop: number
    scrollHeight: number
    scrollWidth: number
    clientHeight: number
    clientWidth: number
    offsetHeight: number
    offsetWidth: number
    getBoundingClientRect: () => { width: number; height: number; top: number; left: number; bottom: number; right: number }
    setAttribute: (name: string, value: string) => void
    removeAttribute: (name: string) => void
    addEventListener: () => void
    removeEventListener: () => void
    appendChild: (node: StubNode) => StubNode
    removeChild: (node: StubNode) => StubNode
    insertBefore: (node: StubNode, ref: StubNode | null) => StubNode
  }
  const makeNode = (tagName?: string): StubNode => {
    const node: StubNode = {
      nodeType: 1,
      tagName,
      style: {},
      attributes: {},
      childNodes: [],
      scrollTop: 0,
      scrollHeight: 400,
      scrollWidth: 260,
      clientHeight: 400,
      clientWidth: 260,
      offsetHeight: 400,
      offsetWidth: 260,
      getBoundingClientRect: () => ({ width: 260, height: 400, top: 0, left: 0, bottom: 400, right: 260 }),
      setAttribute(name: string, value: string) {
        this.attributes[name] = value
      },
      removeAttribute(name: string) {
        this.attributes = Object.fromEntries(Object.entries(this.attributes).filter(([key]) => key !== name))
      },
      addEventListener: noop,
      removeEventListener: noop,
      appendChild(child: StubNode) {
        this.childNodes.push(child)
        return child
      },
      removeChild(child: StubNode) {
        this.childNodes = this.childNodes.filter((item) => item !== child)
        return child
      },
      insertBefore(child: StubNode, ref: StubNode | null) {
        if (ref === null) {
          this.childNodes.push(child)
        } else {
          const index = this.childNodes.indexOf(ref)
          if (index === -1) this.childNodes.push(child)
          else this.childNodes.splice(index, 0, child)
        }
        return child
      },
    }
    return node
  }
  const doc = {
    defaultView: win,
    visibilityState: "visible",
    createElement: (tag: string) => {
      const node = makeNode(tag.toUpperCase())
      node.ownerDocument = doc
      return node
    },
    createElementNS: (_ns: string, tag: string) => {
      const node = makeNode(tag.toUpperCase())
      node.ownerDocument = doc
      return node
    },
    createTextNode: (value: string) => ({ ...makeNode(), nodeType: 3, nodeValue: value }),
    createComment: (value: string) => ({ ...makeNode(), nodeType: 8, nodeValue: value }),
    addEventListener: noop,
    removeEventListener: noop,
  }
  const container = makeNode("DIV")
  container.ownerDocument = doc
  return { win, doc, container }
}

function collectText(node: { nodeType?: number; nodeValue?: string; textContent?: string; childNodes?: unknown[] }): string {
  if (node.nodeType === 3) return node.nodeValue ?? ""
  if (typeof node.textContent === "string" && (!node.childNodes || node.childNodes.length === 0)) {
    return node.textContent
  }
  const children = Array.isArray(node.childNodes) ? node.childNodes : []
  return children.map((child) => collectText(child as typeof node)).join("")
}

function collectElements(
  node: { nodeType: number; attributes?: Record<string, string>; childNodes?: unknown[] },
  predicate: (el: { attributes: Record<string, string>; childNodes: unknown[]; textContent?: string }) => boolean,
  into: Array<{ nodeType: number; attributes: Record<string, string>; childNodes: unknown[]; textContent?: string }> = [],
) {
  if (node.nodeType === 1 && node.attributes && predicate({ attributes: node.attributes, childNodes: node.childNodes ?? [] })) {
    into.push(node as { nodeType: number; attributes: Record<string, string>; childNodes: unknown[]; textContent?: string })
  }
  for (const child of node.childNodes ?? []) {
    collectElements(child as typeof node, predicate, into)
  }
  return into
}

describe("bot activity, seen tracking, and sidebar sections", () => {
  beforeEach(() => {
    vi.clearAllMocks()
    vi.stubGlobal("localStorage", createMemoryStorage())
    resetBotHistoryCache()
    resetBotActivityAndSeen()
    botsStore.set(new Map())
    shownBotStore.set(null)
    viewStore.set("terminals")
    placesStore.set({ places: [], sessions: new Map(), displays: new Set() })
    workspaceStore.set({ ...workspaceStore.get(), pinned: [], pinnedBots: [] })
    vi.mocked(deleteBot).mockResolvedValue(undefined)
    vi.mocked(listBots).mockResolvedValue([])
    vi.mocked(botHistory).mockResolvedValue({ messages: [], replying: null })
  })

  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it("tracks lastActivityMs from reports, cached history, live avatar state, and replying transitions", async () => {
    dispatchBotReport({ place: "local", bot: 1, message: reportMessage("Report 1", 1000) })
    expect(getBotLastActivityMs("local", 1)).toBe(1000)
    expect(isBotUnseen("local", 1, false)).toBe(true)

    markBotSeen("local", 1, 1000)
    expect(isBotUnseen("local", 1, false)).toBe(false)

    setCachedBotHistory(
      "local",
      1,
      historyToUi({
        messages: [
          { role: "user", parts: [{ type: "text", text: "Hi" }], sentAtMs: 1200 },
          { role: "assistant", parts: [{ type: "text", text: "Hello" }], sentAtMs: 1500 },
        ],
        replying: null,
      }),
    )
    expect(getBotLastActivityMs("local", 1)).toBe(1500)
    expect(isBotUnseen("local", 1, false)).toBe(true)
    expect(isBotUnseen("local", 1, true)).toBe(false)

    markBotSeen("local", 1)
    expect(isBotUnseen("local", 1, false)).toBe(false)

    setLiveBotAvatarState("local", 1, "working")
    const afterWork = getBotLastActivityMs("local", 1)
    expect(afterWork).toBeGreaterThan(1500)
    setLiveBotAvatarState("local", 1, "idle")
    expect(getBotLastActivityMs("local", 1)).toBeGreaterThan(afterWork)
    setLiveBotAvatarState("local", 1, null)

    markBotSeen("local", 1)
    vi.mocked(listBots).mockResolvedValueOnce([{ bot: makeBot(1), replying: true }])
    await refreshBots("local")
    const duringReply = getBotLastActivityMs("local", 1)
    expect(duringReply).toBeGreaterThan(afterWork)

    markBotSeen("local", 1)
    vi.mocked(listBots).mockResolvedValueOnce([{ bot: makeBot(1), replying: false }])
    await refreshBots("local")
    expect(getBotLastActivityMs("local", 1)).toBeGreaterThan(duringReply)
    expect(isBotUnseen("local", 1, false)).toBe(true)
  })

  it("persists botSeen and botActivity in localStorage and prunes deleted bots", async () => {
    recordBotActivity("local", 1, 4000)
    markBotSeen("local", 1, 3000)
    recordBotActivity("local", 2, 5000)

    expect(JSON.parse(localStorage.getItem(BOT_ACTIVITY_STORAGE_KEY) ?? "{}")).toEqual({
      "local:1": 4000,
      "local:2": 5000,
    })
    expect(JSON.parse(localStorage.getItem(BOT_SEEN_STORAGE_KEY) ?? "{}")).toEqual({
      "local:1": 3000,
    })

    vi.mocked(listBots).mockResolvedValueOnce([{ bot: makeBot(1), replying: false }])
    togglePinBot("local", 1)
    togglePinBot("local", 2)
    togglePinBot("host", 7)
    await refreshBots("local")
    expect(botActivityStore.get()).toEqual({ "local:1": 4000 })
    expect(botSeenStore.get()).toEqual({ "local:1": 3000 })
    expect(workspaceStore.get().pinnedBots).toEqual(["local:1", "host:7"])

    await removeBot("local", 1)
    expect(botActivityStore.get()).toEqual({})
    expect(botSeenStore.get()).toEqual({})
  })

  it("marks a bot seen on showBot and while viewing in BotView", async () => {
    const { win, doc, container } = createDomStub()
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true)
    vi.stubGlobal("window", win)
    vi.stubGlobal("document", doc)
    vi.stubGlobal("Element", win.Element)
    vi.stubGlobal("HTMLElement", win.HTMLElement)
    vi.stubGlobal("SVGElement", win.SVGElement)
    vi.stubGlobal("getComputedStyle", win.getComputedStyle)
    vi.stubGlobal("ResizeObserver", win.ResizeObserver)
    vi.stubGlobal("IntersectionObserver", win.IntersectionObserver)

    const bot = makeBot(4, "Reviewer")
    botsStore.set(
      new Map([
        [
          "local",
          {
            bots: [{ bot, replying: false }],
            providers: [{ id: "demo", label: "Demo", restricted: false, status: { state: "ready" }, efforts: [] }],
            error: null,
            providersError: null,
          },
        ],
      ]),
    )
    recordBotActivity("local", 4, 2000)
    expect(isBotUnseen("local", 4, false)).toBe(true)

    showBot("local", 4)
    expect(isBotUnseen("local", 4, false)).toBe(false)

    const root = createRoot(container as unknown as HTMLElement)
    await act(async () => {
      root.render(createElement(BotView))
      await Promise.resolve()
    })

    await act(async () => {
      dispatchBotReport({ place: "local", bot: 4, message: reportMessage("Live update", 5000) })
      await Promise.resolve()
    })
    expect(botSeenStore.get()[botKey("local", 4)]).toBe(5000)
    expect(isBotUnseen("local", 4, false)).toBe(false)

    await act(async () => {
      root.unmount()
      await Promise.resolve()
    })
    viewStore.set("terminals")
    dispatchBotReport({ place: "local", bot: 4, message: reportMessage("Background update", 7000) })
    expect(isBotUnseen("local", 4, false)).toBe(true)
  })

  it("renders BotRow with StateIndicator unseen dot vs idle/working/waiting", () => {
    const unseenHtml = renderToStaticMarkup(
      <BotRow
        entering={false}
        entry={{
          key: "local:1",
          place: "local",
          placeLabel: "local",
          listed: { bot: makeBot(1, "Alpha"), replying: false },
          avatarState: "idle",
          unseen: true,
        }}
        selected={false}
      />,
    )
    expect(unseenHtml).toContain('data-bot="local:1"')
    expect(unseenHtml).toContain('data-bot-unseen="true"')
    expect(unseenHtml).toContain('data-state="unseen"')

    const workingHtml = renderToStaticMarkup(
      <BotRow
        entering={false}
        entry={{
          key: "local:2",
          place: "local",
          placeLabel: "local",
          listed: { bot: makeBot(2, "Beta"), replying: true },
          avatarState: "working",
          unseen: true,
        }}
        selected={false}
      />,
    )
    expect(workingHtml).toContain('data-state="working"')
  })

  it("renders grouped sections with counts and virtualized bot rows in BotsSection", async () => {
    const { win, doc, container } = createDomStub()
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true)
    vi.stubGlobal("window", win)
    vi.stubGlobal("document", doc)
    vi.stubGlobal("Element", win.Element)
    vi.stubGlobal("HTMLElement", win.HTMLElement)
    vi.stubGlobal("SVGElement", win.SVGElement)
    vi.stubGlobal("getComputedStyle", win.getComputedStyle)
    vi.stubGlobal("ResizeObserver", win.ResizeObserver)
    vi.stubGlobal("IntersectionObserver", win.IntersectionObserver)

    const bot1 = makeBot(1, "WorkerBot")
    const bot2 = makeBot(2, "IdleBot")
    const bot3 = makeBot(3, "WaitBot")
    const listed = [
      { bot: bot1, replying: true },
      { bot: bot2, replying: false },
      { bot: bot3, replying: false },
    ]
    vi.mocked(listBots).mockResolvedValue(listed)

    placesStore.set({
      places: [{ place: "local", label: "mac", status: { kind: "connected", daemonVersion: "1", display: false }, sessions: [] }],
      sessions: new Map(),
      displays: new Set(),
    })
    botsStore.set(
      new Map([
        [
          "local",
          {
            bots: [
              { bot: bot1, replying: true },
              { bot: bot2, replying: false },
              { bot: bot3, replying: false },
            ],
            providers: [{ id: "demo", label: "Demo", restricted: false, status: { state: "ready" }, efforts: [] }],
            error: null,
            providersError: null,
          },
        ],
      ]),
    )
    setLiveBotAvatarState("local", 3, "waiting")
    recordBotActivity("local", 2, 9000)

    const root = createRoot(container as unknown as HTMLElement)
    await act(async () => {
      root.render(createElement(BotsSection))
      await Promise.resolve()
    })

    const sections = collectElements(
      container,
      (el) => "data-section" in el.attributes && el.attributes["data-section"] !== "bots",
    )
    expect(sections.map((el) => [el.attributes["data-section"], collectText(el as unknown as { nodeType: number })])).toEqual([
      ["waiting", "Waiting1"],
      ["working", "Working1"],
      ["idle", "Idle1"],
    ])

    const rows = collectElements(container, (el) => "data-bot" in el.attributes)
    expect(rows.map((el) => [el.attributes["data-bot"], el.attributes["data-bot-state"]])).toEqual([
      ["local:3", "waiting"],
      ["local:1", "working"],
      ["local:2", "idle"],
    ])
    expect(rows[2]?.attributes["data-bot-unseen"]).toBe("true")
    const idleIndicator = collectElements(rows[2] as unknown as { nodeType: number }, (el) => "data-state" in el.attributes)[0]
    expect(idleIndicator?.attributes["data-state"]).toBe("unseen")

    await act(async () => {
      showBot("local", 2)
      await Promise.resolve()
    })
    const openRows = collectElements(container, (el) => el.attributes["data-bot"] === "local:2")
    expect(openRows[0]?.attributes["data-bot-unseen"]).toBeUndefined()
    const seenIndicator = collectElements(openRows[0] as unknown as { nodeType: number }, (el) => "data-state" in el.attributes)[0]
    expect(seenIndicator?.attributes["data-state"]).toBe("idle")

    await act(async () => {
      viewStore.set("terminals")
      dispatchBotReport({ place: "local", bot: 2, message: reportMessage("After close", 12000) })
      await Promise.resolve()
    })
    const reUnseenRows = collectElements(container, (el) => el.attributes["data-bot"] === "local:2")
    expect(reUnseenRows[0]?.attributes["data-bot-unseen"]).toBe("true")

    await act(async () => {
      root.unmount()
      await Promise.resolve()
    })
  })

  it("renders PinnedBotTile with large avatar, name, place, StateIndicator, and unseen state", () => {
    const html = renderToStaticMarkup(
      <PinnedBotTile
        entry={{
          key: "host:3",
          place: "host",
          placeLabel: "vps",
          listed: { bot: makeBot(3, "Planner"), replying: false },
          avatarState: "idle",
          unseen: true,
        }}
        selected
      />,
    )
    expect(html).toContain('data-bot-tile="host:3"')
    expect(html).toContain('data-bot-unseen="true"')
    expect(html).toContain('data-state="unseen"')
    expect(html).toContain("Planner")
    expect(html).toContain("vps")
    expect(html).toContain("width:36px;height:36px")
  })

  it("renders pinned bots grid above unpinned grouped sections without duplication and orders Bots before Agents", async () => {
    const { win, doc, container } = createDomStub()
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true)
    vi.stubGlobal("window", win)
    vi.stubGlobal("document", doc)
    vi.stubGlobal("Element", win.Element)
    vi.stubGlobal("HTMLElement", win.HTMLElement)
    vi.stubGlobal("SVGElement", win.SVGElement)
    vi.stubGlobal("getComputedStyle", win.getComputedStyle)
    vi.stubGlobal("ResizeObserver", win.ResizeObserver)
    vi.stubGlobal("IntersectionObserver", win.IntersectionObserver)

    const bot1 = makeBot(1, "PinnedAlpha")
    const bot2 = makeBot(2, "UnpinnedBeta")
    const bot3 = makeBot(3, "PinnedGamma")
    vi.mocked(listBots).mockResolvedValue([
      { bot: bot1, replying: true },
      { bot: bot2, replying: false },
      { bot: bot3, replying: false },
    ])

    placesStore.set({
      places: [{ place: "local", label: "mac", status: { kind: "connected", daemonVersion: "1", display: false }, sessions: [] }],
      sessions: new Map(),
      displays: new Set(),
    })
    botsStore.set(
      new Map([
        [
          "local",
          {
            bots: [
              { bot: bot1, replying: true },
              { bot: bot2, replying: false },
              { bot: bot3, replying: false },
            ],
            providers: [{ id: "demo", label: "Demo", restricted: false, status: { state: "ready" }, efforts: [] }],
            error: null,
            providersError: null,
          },
        ],
      ]),
    )
    recordBotActivity("local", 3, 9000)
    togglePinBot("local", 3)
    togglePinBot("local", 1)

    const root = createRoot(container as unknown as HTMLElement)
    await act(async () => {
      root.render(createElement(BotsSection))
      await Promise.resolve()
    })

    const grid = collectElements(container, (el) => "data-pinned-bots-grid" in el.attributes)
    expect(grid).toHaveLength(1)
    const tiles = collectElements(container, (el) => "data-bot-tile" in el.attributes)
    expect(tiles.map((el) => el.attributes["data-bot-tile"])).toEqual(["local:3", "local:1"])
    expect(tiles[0]?.attributes["data-bot-unseen"]).toBe("true")
    expect(tiles[1]?.attributes["data-bot-state"]).toBe("working")

    const unpinnedRows = collectElements(container, (el) => "data-bot" in el.attributes)
    expect(unpinnedRows.map((el) => el.attributes["data-bot"])).toEqual(["local:2"])

    await act(async () => {
      root.render(createElement(AgentsSidebar, { onNewAgent: () => {} }))
      await Promise.resolve()
    })

    const orderedSections = collectElements(
      container,
      (el) => el.attributes["data-section"] === "bots" || "data-agents-list" in el.attributes,
    )
    expect(orderedSections.map((el) => ("data-agents-list" in el.attributes ? "agents" : "bots"))).toEqual([
      "bots",
      "agents",
    ])

    await act(async () => {
      root.unmount()
      await Promise.resolve()
    })
  })
})
