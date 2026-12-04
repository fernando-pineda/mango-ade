import { act } from "react"
import { createRoot } from "react-dom/client"
import { renderToStaticMarkup } from "react-dom/server"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

vi.mock("@/bots/ipc", () => ({
  botHistory: vi.fn(),
  stopBot: vi.fn(),
  listBots: vi.fn(),
  sendToBot: vi.fn(),
  subscribeToBot: vi.fn(),
  botProviders: vi.fn(),
  checkBotProviders: vi.fn(),
  deleteBot: vi.fn(),
  onBotReport: vi.fn(),
  setBotProviderEnabled: vi.fn(),
  readBotAttachment: vi.fn(),
  botScreen: vi.fn(),
}))

vi.mock("open-bot-avatar/dom", () => ({
  mountAvatar: () => ({
    update: () => {},
    destroy: () => {},
  }),
}))

import { clearBotDraft, setBotDraft } from "@/bots/drafts"
import {
  botHistory,
  botProviders,
  listBots,
  onBotReport,
  sendToBot,
  subscribeToBot,
  type Bot,
  type BotChunk,
  type StoredHistory,
} from "@/bots/ipc"
import { clearBotQueue, enqueueBotMessage, getBotQueue } from "@/bots/queue"
import {
  botsStore,
  getCachedBotHistory,
  processBackgroundBotQueues,
  resetBotHistoryCache,
  setCachedBotHistory,
  shownBotStore,
} from "@/bots/store"
import type { PlaceSnapshot } from "@/lib/ipc"
import { placesStore } from "@/state/places"
import { viewStore } from "@/state/view"

import { MobileAgentView } from "./mobile-agent-view"
import { MobileBotView } from "./mobile-bot-view"
import { MobileDrawer } from "./mobile-drawer"
import { offlineBannerMessage } from "./mobile-places"

const HOST_BOT: Bot = {
  id: 1,
  spec: {
    name: "Helper",
    avatar: { shape: "circle", color: "#ff6a1a" },
    provider: "demo",
    model: "model-a",
    effort: null,
    soul: "",
    instructions: "",
  },
}

const DEMO_PROVIDERS = [
  { id: "demo", label: "Demo", restricted: false, status: { state: "ready" as const }, efforts: [] },
]

function hostSnapshot(status: PlaceSnapshot["status"]): PlaceSnapshot {
  return {
    place: "host",
    label: "vps",
    status,
    sessions: [],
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

type StubEl = {
  nodeType: number
  tagName: string
  nodeName: string
  nodeValue?: string
  attributes: Map<string, string>
  style: Record<string, string>
  dataset: Record<string, string>
  childNodes: StubEl[]
  children: StubEl[]
  parentElement: StubEl | null
  parentNode: StubEl | null
  ownerDocument: unknown
  textContent: string
  value: string
  disabled: boolean
  scrollTop: number
  scrollHeight: number
  clientHeight: number
  offsetHeight: number
  offsetWidth: number
  isConnected: boolean
  contains: (target: unknown) => boolean
  getAttribute: (name: string) => string | null
  hasAttribute: (name: string) => boolean
  setAttribute: (name: string, value: string) => void
  removeAttribute: (name: string) => void
  toggleAttribute: (name: string, force?: boolean) => boolean
  querySelector: (selector: string) => StubEl | null
  querySelectorAll: (selector: string) => StubEl[]
  closest: (selector: string) => StubEl | null
  addEventListener: (type: string, fn: (event: Record<string, unknown>) => void) => void
  removeEventListener: (type: string, fn: (event: Record<string, unknown>) => void) => void
  dispatchEvent: (event: Record<string, unknown>) => boolean
  appendChild: (child: StubEl) => StubEl
  removeChild: (child: StubEl) => StubEl
  insertBefore: (child: StubEl, ref: StubEl | null) => StubEl
  getBoundingClientRect: () => { top: number; bottom: number; left: number; right: number; width: number; height: number }
  scrollTo: () => void
  focus: () => void
  blur: () => void
  setSelectionRange: () => void
  click: () => void
}

function createDomHarness() {
  const windowListeners = new Map<string, Set<(event: Record<string, unknown>) => void>>()
  const docListeners = new Map<string, Set<(event: Record<string, unknown>) => void>>()
  const rafQueue = new Map<number, (time: number) => void>()
  let nextRaf = 1
  const navState = { onLine: true }

  function MockHTMLElement() {}
  function MockSVGElement() {}
  class MockIntersectionObserver {
    observe() {}
    unobserve() {}
    disconnect() {}
    takeRecords() {
      return []
    }
  }
  class MockMutationObserver {
    observe() {}
    disconnect() {}
    takeRecords() {
      return []
    }
  }
  class MockResizeObserver {
    observe() {}
    unobserve() {}
    disconnect() {}
  }

  const requestAnimationFrame = (cb: (time: number) => void) => {
    const id = nextRaf++
    rafQueue.set(id, cb)
    return id
  }
  const cancelAnimationFrame = (id: number) => {
    rafQueue.delete(id)
  }
  const getComputedStyle = () => ({ overflowY: "auto" })

  const win = {
    innerHeight: 844,
    visualViewport: {
      height: 844,
      offsetTop: 0,
      addEventListener: () => {},
      removeEventListener: () => {},
    },
    HTMLIFrameElement: function HTMLIFrameElement() {},
    HTMLElement: MockHTMLElement,
    addEventListener(type: string, fn: (event: Record<string, unknown>) => void) {
      const set = windowListeners.get(type) ?? new Set()
      set.add(fn)
      windowListeners.set(type, set)
    },
    removeEventListener(type: string, fn: (event: Record<string, unknown>) => void) {
      windowListeners.get(type)?.delete(fn)
    },
    dispatchEvent(event: { type: string }) {
      for (const fn of windowListeners.get(event.type) ?? []) fn(event)
      return true
    },
    requestAnimationFrame,
    cancelAnimationFrame,
    setTimeout,
    clearTimeout,
    scrollTo: () => {},
    matchMedia: () => ({
      matches: false,
      media: "",
      onchange: null,
      addEventListener: () => {},
      removeEventListener: () => {},
      addListener: () => {},
      removeListener: () => {},
      dispatchEvent: () => false,
    }),
    getComputedStyle,
  }

  const doc: Record<string, unknown> = {
    defaultView: win,
    visibilityState: "visible",
    activeElement: null,
    documentElement: { dataset: {} },
    addEventListener(type: string, fn: (event: Record<string, unknown>) => void) {
      const set = docListeners.get(type) ?? new Set()
      set.add(fn)
      docListeners.set(type, set)
    },
    removeEventListener(type: string, fn: (event: Record<string, unknown>) => void) {
      docListeners.get(type)?.delete(fn)
    },
  }

  const makeEl = (tag: string): StubEl => {
    const listeners = new Map<string, Set<(event: Record<string, unknown>) => void>>()
    const style: Record<string, string> = {}
    Object.defineProperty(style, "setProperty", {
      value: (name: string, value: string) => {
        style[name] = value
      },
    })
    const el: StubEl = {
      nodeType: 1,
      tagName: tag.toUpperCase(),
      nodeName: tag.toUpperCase(),
      attributes: new Map<string, string>(),
      style,
      dataset: {},
      childNodes: [],
      children: [],
      parentElement: null,
      parentNode: null,
      ownerDocument: doc,
      textContent: "",
      value: "",
      disabled: false,
      scrollTop: 0,
      scrollHeight: 400,
      clientHeight: 400,
      offsetHeight: 40,
      offsetWidth: 360,
      isConnected: true,
      contains(target) {
        if (target === el) return true
        return el.childNodes.some((child) => child.contains(target))
      },
      getAttribute(name) {
        if (name === "disabled") return el.disabled ? "" : (el.attributes.get(name) ?? null)
        return el.attributes.get(name) ?? null
      },
      hasAttribute(name) {
        return el.getAttribute(name) !== null
      },
      setAttribute(name, value) {
        el.attributes.set(name, value)
        if (name === "disabled") el.disabled = true
      },
      removeAttribute(name) {
        el.attributes.delete(name)
        if (name === "disabled") el.disabled = false
      },
      toggleAttribute(name, force) {
        const has = el.hasAttribute(name)
        const next = force ?? !has
        if (next) el.setAttribute(name, "")
        else el.removeAttribute(name)
        return next
      },
      querySelector(selector) {
        if (selector.startsWith("[") && selector.endsWith("]")) {
          const attr = selector.slice(1, -1)
          for (const child of el.children) {
            if (child.hasAttribute(attr)) return child
            const nested = child.querySelector(selector)
            if (nested) return nested
          }
        }
        return null
      },
      querySelectorAll: () => [],
      closest(selector) {
        const parts = selector.split(",").map((part) => part.trim())
        const hit = parts.some((part) =>
          part.startsWith("[") ? el.hasAttribute(part.slice(1, -1).split("=")[0] ?? "") : part.toUpperCase() === el.tagName,
        )
        if (hit) return el
        return el.parentElement?.closest(selector) ?? null
      },
      addEventListener(type, fn) {
        const set = listeners.get(type) ?? new Set()
        set.add(fn)
        listeners.set(type, set)
      },
      removeEventListener(type, fn) {
        listeners.get(type)?.delete(fn)
      },
      dispatchEvent(event) {
        const currentTarget = event.target ?? el
        for (const fn of listeners.get(String(event.type)) ?? []) fn({ ...event, target: currentTarget, currentTarget: el })
        if (event.bubbles !== false && el.parentElement) el.parentElement.dispatchEvent({ ...event, target: currentTarget })
        return !event.defaultPrevented
      },
      appendChild(child) {
        child.parentElement = el
        child.parentNode = el
        el.childNodes.push(child)
        if (child.nodeType === 1) el.children.push(child)
        return child
      },
      removeChild(child) {
        child.parentElement = null
        child.parentNode = null
        el.childNodes = el.childNodes.filter((item) => item !== child)
        el.children = el.children.filter((item) => item !== child)
        return child
      },
      insertBefore(child, ref) {
        child.parentElement = el
        child.parentNode = el
        if (ref === null) return el.appendChild(child)
        const idx = el.childNodes.indexOf(ref)
        if (idx === -1) return el.appendChild(child)
        el.childNodes.splice(idx, 0, child)
        if (child.nodeType === 1) {
          el.children = el.childNodes.filter((item) => item.nodeType === 1)
        }
        return child
      },
      getBoundingClientRect: () => ({ top: 0, bottom: 400, left: 0, right: 360, width: 360, height: 400 }),
      scrollTo: () => {},
      focus: () => {},
      blur: () => {},
      setSelectionRange: () => {},
      click() {
        if (el.disabled) return
        el.dispatchEvent({ type: "click", bubbles: true, cancelable: true, defaultPrevented: false, preventDefault() {} })
      },
    }
    return el
  }

  doc.createElement = (tag: string) => makeEl(tag)
  doc.createElementNS = (_ns: string, tag: string) => makeEl(tag)
  doc.createTextNode = (value: string): StubEl => ({
    ...makeEl("#text"),
    nodeType: 3,
    nodeName: "#text",
    nodeValue: value,
    textContent: value,
  })
  doc.createComment = (value: string): StubEl => ({
    ...makeEl("#comment"),
    nodeType: 8,
    nodeName: "#comment",
    nodeValue: value,
  })
  doc.body = makeEl("body")

  const container = makeEl("div")
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true)
  vi.stubGlobal("window", win)
  vi.stubGlobal("document", doc)
  vi.stubGlobal("navigator", navState)
  vi.stubGlobal("HTMLElement", MockHTMLElement)
  vi.stubGlobal("SVGElement", MockSVGElement)
  vi.stubGlobal("IntersectionObserver", MockIntersectionObserver)
  vi.stubGlobal("MutationObserver", MockMutationObserver)
  vi.stubGlobal("ResizeObserver", MockResizeObserver)
  vi.stubGlobal("requestAnimationFrame", requestAnimationFrame)
  vi.stubGlobal("cancelAnimationFrame", cancelAnimationFrame)
  vi.stubGlobal("getComputedStyle", getComputedStyle)
  vi.stubGlobal("CSS", { escape: (value: string) => value, supports: () => true })

  return {
    container: container as unknown as HTMLElement,
    setOnline(online: boolean) {
      navState.onLine = online
      win.dispatchEvent({ type: online ? "online" : "offline" })
    },
    find(predicate: (el: StubEl) => boolean): StubEl | null {
      const walk = (node: StubEl): StubEl | null => {
        if (node.nodeType === 1 && predicate(node)) return node
        for (const child of node.childNodes) {
          const hit = walk(child)
          if (hit) return hit
        }
        return null
      }
      return walk(container) ?? walk((doc.body as StubEl))
    },
    findAll(predicate: (el: StubEl) => boolean): StubEl[] {
      const matches: StubEl[] = []
      const walk = (node: StubEl) => {
        if (node.nodeType === 1 && predicate(node)) matches.push(node)
        for (const child of node.childNodes) walk(child)
      }
      walk(container)
      walk((doc.body as StubEl))
      return matches
    },
    text(): string {
      const walk = (node: StubEl): string => {
        if (node.nodeType === 3) return node.nodeValue ?? ""
        if (node.childNodes.length === 0) return node.textContent
        return node.childNodes.map(walk).join("")
      }
      return walk(container) + walk((doc.body as StubEl))
    },
  }
}

async function flush() {
  for (let i = 0; i < 6; i += 1) await Promise.resolve()
}

describe("mobile offline resilience", () => {
  beforeEach(() => {
    vi.clearAllMocks()
    vi.stubGlobal("localStorage", createMemoryStorage())
    resetBotHistoryCache()
    botsStore.set(new Map())
    shownBotStore.set(null)
    viewStore.set("bots")
    clearBotDraft("host", HOST_BOT.id)
    clearBotQueue("host", HOST_BOT.id)
    placesStore.set({
      places: [hostSnapshot({ kind: "connected", daemonVersion: "1.3.1", display: false })],
      sessions: new Map(),
      displays: new Set(),
    })
    vi.mocked(listBots).mockResolvedValue([{ bot: HOST_BOT, replying: false }])
    vi.mocked(botProviders).mockResolvedValue(DEMO_PROVIDERS)
    vi.mocked(botHistory).mockResolvedValue({
      messages: [
        { role: "user", parts: [{ type: "text", text: "Saved question" }], sentAtMs: 1000 },
        { role: "assistant", parts: [{ type: "text", text: "Saved reply" }], sentAtMs: 2000 },
      ],
      replying: null,
    } satisfies StoredHistory)
    vi.mocked(subscribeToBot).mockResolvedValue(false)
    vi.mocked(onBotReport).mockResolvedValue(() => {})
    vi.mocked(sendToBot).mockImplementation(
      async (_place: string, _bot: number, _text: string, _images: readonly unknown[], onChunk: (chunk: BotChunk) => void) => {
        await Promise.resolve()
        onChunk({ type: "finished" })
      },
    )
  })

  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it("computes clear offline banner messages for network loss and Host status transitions", () => {
    expect(offlineBannerMessage(true, hostSnapshot({ kind: "connected", daemonVersion: "1.3.1", display: false }))).toBeNull()
    expect(offlineBannerMessage(false, hostSnapshot({ kind: "connected", daemonVersion: "1.3.1", display: false }))).toBe(
      "Offline — reconnecting…",
    )
    expect(offlineBannerMessage(true, hostSnapshot({ kind: "lost", reason: "timeout" }))).toBe(
      "Connection lost — reconnecting…",
    )
    expect(offlineBannerMessage(true, hostSnapshot({ kind: "unreachable", reason: "no route" }))).toBe(
      "Host unreachable — retrying…",
    )
    expect(offlineBannerMessage(true, hostSnapshot({ kind: "connecting" }))).toBe("Connecting to Host…")
    expect(offlineBannerMessage(true, undefined)).toBe("Connecting to Host…")
  })

  it("keeps MobileBotView and MobileDrawer mounted with cached messages and draft across disconnects, queues offline sends, and flushes on reconnect", async () => {
    const harness = createDomHarness()
    shownBotStore.set({ place: "host", bot: HOST_BOT.id })
    setBotDraft("host", HOST_BOT.id, { text: "Queued while offline", selectionStart: 20, selectionEnd: 20 })
    setCachedBotHistory("host", HOST_BOT.id, {
      messages: [
        { id: "u-1", role: "user", parts: [{ type: "text", text: "Saved question" }] },
        { id: "a-1", role: "assistant", parts: [{ type: "text", text: "Saved reply" }] },
      ],
      replying: null,
    })

    const root = createRoot(harness.container)
    const renderView = async (drawerOpen = true, hostConfigured = true) => {
      await act(async () => {
        root.render(
          <div>
            <MobileBotView onOpenDrawer={() => {}} />
            <MobileDrawer
              activeSessionKey={null}
              hostConfigured={hostConfigured}
              open={drawerOpen}
              onClose={() => {}}
              onNewAgent={() => {}}
              onSelectSession={() => {}}
            />
          </div>,
        )
        await flush()
      })
    }

    try {
      await renderView()

      expect(harness.find((el) => el.getAttribute("data-screen") === "mobile-bot")).not.toBeNull()
    expect(harness.find((el) => el.getAttribute("data-mobile-offline-banner") !== null)).toBeNull()
    expect(harness.text()).toContain("Saved question")
    expect(harness.text()).toContain("Saved reply")
    expect(harness.find((el) => el.getAttribute("data-mobile-bot") === "host:1")).not.toBeNull()
    expect(harness.find((el) => el.getAttribute("data-connect-mcps") !== null)).toBeNull()
    expect(harness.find((el) => el.getAttribute("aria-label") === "Attach files")).toBeNull()
    expect(harness.find((el) => el.getAttribute("data-bot-actions-trigger") !== null)?.disabled).toBe(false)

    await act(async () => {
      placesStore.set({
        places: [hostSnapshot({ kind: "lost", reason: "Wi-Fi switched to cellular" })],
        sessions: new Map(),
        displays: new Set(),
      })
      await flush()
    })

    expect(botsStore.get().get("host")?.bots).toHaveLength(1)
    expect(getCachedBotHistory("host", HOST_BOT.id)?.messages).toHaveLength(2)
    expect(harness.find((el) => el.getAttribute("data-screen") === "mobile-bot")).not.toBeNull()
    expect(harness.find((el) => el.getAttribute("data-screen") === "mobile-bot-empty")).toBeNull()
    expect(harness.text()).toContain("Saved question")
    expect(harness.text()).toContain("Saved reply")
    expect(harness.find((el) => el.getAttribute("data-mobile-bot") === "host:1")).not.toBeNull()

    const bannerAfterLost = harness.find((el) => el.getAttribute("data-mobile-offline-banner") !== null)
    expect(bannerAfterLost).not.toBeNull()
    expect(harness.text()).toContain("Connection lost — reconnecting…")
    expect(harness.find((el) => el.getAttribute("data-bot-actions-trigger") !== null)?.disabled).toBe(true)
    expect(harness.find((el) => el.getAttribute("aria-label") === "Attach files")).toBeNull()
    expect(harness.find((el) => el.getAttribute("data-mobile-new-bot") !== null)?.disabled).toBe(true)
    expect(harness.find((el) => el.getAttribute("data-mobile-new-agent") !== null)?.disabled).toBe(true)

    await act(async () => {
      harness.setOnline(false)
      await flush()
    })
    expect(harness.text()).toContain("Offline — reconnecting…")

    const send = harness.find((el) => el.tagName === "BUTTON" && el.getAttribute("aria-label") === "Send")
    expect(send).not.toBeNull()
    await act(async () => {
      send?.click()
      await flush()
    })

    expect(sendToBot).not.toHaveBeenCalled()
    expect(getBotQueue("host", HOST_BOT.id).items.map((item) => item.text)).toEqual(["Queued while offline"])
    expect(getBotQueue("host", HOST_BOT.id).paused).toBe(false)
    expect(harness.find((el) => el.getAttribute("data-mobile-offline-queue-notice") !== null)).not.toBeNull()
    expect(harness.text()).toContain("Pending offline — will send automatically when reconnected")

    vi.mocked(botHistory).mockResolvedValue({
      messages: [
        { role: "user", parts: [{ type: "text", text: "Saved question" }], sentAtMs: 1000 },
        { role: "assistant", parts: [{ type: "text", text: "Saved reply" }], sentAtMs: 2000 },
        { role: "assistant", parts: [{ type: "text", text: "Server catchup" }], sentAtMs: 3000 },
      ],
      replying: null,
    } satisfies StoredHistory)

    await act(async () => {
      harness.setOnline(true)
      placesStore.set({
        places: [hostSnapshot({ kind: "connected", daemonVersion: "1.3.1", display: false })],
        sessions: new Map(),
        displays: new Set(),
      })
      await flush()
    })
    await act(async () => {
      await flush()
    })

    await vi.waitFor(() => {
      expect(sendToBot).toHaveBeenCalledTimes(1)
    })
    await act(async () => {
      await flush()
    })
    expect(harness.find((el) => el.getAttribute("data-mobile-offline-banner") !== null)).toBeNull()
    expect(harness.find((el) => el.getAttribute("data-bot-actions-trigger") !== null)?.disabled).toBe(false)
    expect(harness.find((el) => el.getAttribute("data-mobile-new-bot") !== null)?.disabled).toBe(false)
    expect(harness.text()).toContain("Server catchup")
    expect(vi.mocked(sendToBot).mock.calls[0]?.[2]).toBe("Queued while offline")
    expect(getBotQueue("host", HOST_BOT.id).items).toHaveLength(0)

    vi.mocked(listBots).mockResolvedValue([])
    await act(async () => {
      placesStore.set({
        places: [hostSnapshot({ kind: "lost", reason: "blip" })],
        sessions: new Map(),
        displays: new Set(),
      })
      await flush()
    })
    await act(async () => {
      placesStore.set({
        places: [hostSnapshot({ kind: "connected", daemonVersion: "1.3.1", display: false })],
        sessions: new Map(),
        displays: new Set(),
      })
      await flush()
    })

      expect(harness.find((el) => el.getAttribute("data-screen") === "mobile-bot-empty")).not.toBeNull()
      expect(harness.text()).toContain("Select a bot from the drawer to start chatting.")
    } finally {
      await act(async () => {
        root.unmount()
        await flush()
      })
    }
  })

  it("pauses background queue dispatch while offline without failing and flushes when Host reconnects", async () => {
    botsStore.set(
      new Map([
        [
          "host",
          {
            bots: [{ bot: HOST_BOT, replying: false }],
            providers: DEMO_PROVIDERS,
            error: null,
            providersError: null,
          },
        ],
      ]),
    )
    enqueueBotMessage("host", HOST_BOT.id, { text: "Background offline task", files: [] })
    placesStore.set({
      places: [hostSnapshot({ kind: "unreachable", reason: "offline" })],
      sessions: new Map(),
      displays: new Set(),
    })

    processBackgroundBotQueues("host")
    await flush()

    expect(sendToBot).not.toHaveBeenCalled()
    expect(getBotQueue("host", HOST_BOT.id).paused).toBe(false)
    expect(getBotQueue("host", HOST_BOT.id).items).toHaveLength(1)

    placesStore.set({
      places: [hostSnapshot({ kind: "connected", daemonVersion: "1.3.1", display: false })],
      sessions: new Map(),
      displays: new Set(),
    })
    processBackgroundBotQueues("host")
    await vi.waitFor(() => {
      expect(sendToBot).toHaveBeenCalledTimes(1)
    })
    await flush()

    expect(vi.mocked(sendToBot).mock.calls[0]?.[2]).toBe("Background offline task")
    expect(getBotQueue("host", HOST_BOT.id).items).toHaveLength(0)
  })

  it("disables network actions and shows offline banner in MobileAgentView while offline", () => {
    createDomHarness()
    const html = renderToStaticMarkup(
      <MobileAgentView
        active={{
          key: "host:1",
          place: "host",
          placeLabel: "vps",
          parentKey: null,
          agentKey: "host:1",
          session: {
            id: 1,
            parent: null,
            name: "ComSec",
            cwd: "/home/fernando/repo",
            state: "working",
            statusText: null,
            lastActivityMs: 1000,
            program: "claude",
            running: true,
            mobileViewing: true,
            ownerBot: null,
          },
        }}
        places={[hostSnapshot({ kind: "lost", reason: "dropped" })]}
        resizePaused={false}
        sessions={new Map()}
        onNewAgent={() => {}}
        onOpenDrawer={() => {}}
        onOpenSettings={() => {}}
        onSelectSession={() => {}}
      />,
    )

    expect(html).toContain('data-mobile-offline-banner=""')
    expect(html).toContain("Connection lost — reconnecting…")
    expect(html).toContain("Offline — waiting to reconnect")
  })

  it("auto-retries transient 520 cold-load errors with backoff and renders a recoverable mobile chat shell if retries exhaust", async () => {
    vi.useFakeTimers()
    const cloudflare520 =
      "<!DOCTYPE html><html><head><title>api.mistral.ai | 520: Web server is returning an unknown error</title><style>.cf{color:red}</style></head><body><h1>Error 520</h1></body></html>"
    const harness = createDomHarness()
    botsStore.set(
      new Map([
        [
          "host",
          {
            bots: [{ bot: HOST_BOT, replying: false }],
            providers: DEMO_PROVIDERS,
            error: null,
            providersError: null,
          },
        ],
      ]),
    )
    shownBotStore.set({ place: "host", bot: HOST_BOT.id })

    vi.mocked(botHistory)
      .mockRejectedValueOnce(new Error(cloudflare520))
      .mockRejectedValueOnce(new Error(cloudflare520))
      .mockRejectedValueOnce(new Error(cloudflare520))
      .mockResolvedValueOnce({
        messages: [
          { role: "user", parts: [{ type: "text", text: "Recovered history" }], sentAtMs: 1000 },
        ],
        replying: null,
      } satisfies StoredHistory)

    const root = createRoot(harness.container)
    try {
      await act(async () => {
        root.render(<MobileBotView onOpenDrawer={() => {}} />)
        await flush()
      })

      expect(botHistory).toHaveBeenCalledTimes(1)
      expect(harness.find((el) => el.getAttribute("data-screen") === "mobile-bot")).not.toBeNull()
      expect(harness.find((el) => el.getAttribute("data-mobile-connection-status") !== null)).not.toBeNull()
      expect(harness.text()).toContain("Upstream API error (520)")
      expect(harness.text()).not.toContain("<!DOCTYPE")
      expect(harness.text()).not.toContain("<style>")

      await act(async () => {
        await vi.advanceTimersByTimeAsync(1000)
        await flush()
      })
      expect(botHistory).toHaveBeenCalledTimes(2)

      await act(async () => {
        await vi.advanceTimersByTimeAsync(3000)
        await flush()
      })
      expect(botHistory).toHaveBeenCalledTimes(3)

      await act(async () => {
        await vi.advanceTimersByTimeAsync(10000)
        await flush()
      })
      expect(botHistory).toHaveBeenCalledTimes(3)

      const retryButton = harness.find((el) => el.getAttribute("data-bot-error-retry") !== null)
      expect(retryButton).not.toBeNull()
      expect(retryButton?.disabled).toBe(false)

      await act(async () => {
        retryButton?.click()
        await flush()
      })

      expect(botHistory).toHaveBeenCalledTimes(4)
      expect(harness.text()).toContain("Recovered history")
    } finally {
      vi.useRealTimers()
      await act(async () => {
        root.unmount()
        await flush()
      })
    }
  })

  it("renders a sanitized inline error card with Retry and Dismiss for raw 520 HTML and timeouts while keeping chat and composer visible", async () => {
    const cloudflare520 =
      "<!DOCTYPE html><html><head><title>api.mistral.ai | 520: Web server is returning an unknown error</title><style>body{margin:0}</style></head><body>Web server is returning an unknown error</body></html>"
    const harness = createDomHarness()
    botsStore.set(
      new Map([
        [
          "host",
          {
            bots: [{ bot: HOST_BOT, replying: false }],
            providers: DEMO_PROVIDERS,
            error: null,
            providersError: null,
          },
        ],
      ]),
    )
    shownBotStore.set({ place: "host", bot: HOST_BOT.id })
    setBotDraft("host", HOST_BOT.id, { text: "Check deploy status", selectionStart: 19, selectionEnd: 19 })
    setCachedBotHistory("host", HOST_BOT.id, {
      messages: [
        { id: "u-1", role: "user", parts: [{ type: "text", text: "Existing message" }] },
        {
          id: "a-1",
          role: "assistant",
          parts: [{ type: "text", text: `Partial answer

[${cloudflare520}]` }],
        },
      ],
      replying: null,
    })
    vi.mocked(botHistory).mockResolvedValue({
      messages: [
        { role: "user", parts: [{ type: "text", text: "Existing message" }], sentAtMs: 1000 },
        { role: "assistant", parts: [{ type: "text", text: `Partial answer

[${cloudflare520}]` }], sentAtMs: 2000 },
      ],
      replying: null,
    } satisfies StoredHistory)

    vi.mocked(sendToBot)
      .mockImplementationOnce(
        async (_place: string, _bot: number, _text: string, _images: readonly unknown[], onChunk: (chunk: BotChunk) => void) => {
          await Promise.resolve()
          onChunk({ type: "failed", message: cloudflare520 })
        },
      )
      .mockImplementationOnce(
        async (_place: string, _bot: number, _text: string, _images: readonly unknown[], onChunk: (chunk: BotChunk) => void) => {
          await Promise.resolve()
          onChunk({ type: "failed", message: "request failed: ETIMEDOUT" })
        },
      )
      .mockImplementationOnce(
        async (_place: string, _bot: number, _text: string, _images: readonly unknown[], onChunk: (chunk: BotChunk) => void) => {
          await Promise.resolve()
          onChunk({ type: "text", delta: "Deploy looks healthy." })
          onChunk({ type: "finished" })
        },
      )

    const root = createRoot(harness.container)
    try {
      await act(async () => {
        root.render(<MobileBotView onOpenDrawer={() => {}} />)
        await flush()
      })

      expect(harness.text()).toContain("Existing message")
      expect(harness.text()).toContain("Partial answer")
      expect(harness.text()).toContain("Upstream API error (520)")
      expect(harness.text()).not.toContain("<!DOCTYPE")
      expect(harness.text()).not.toContain("body{margin:0}")
      expect(harness.find((el) => el.getAttribute("data-slot") === "mobile-composer")).not.toBeNull()

      const send = harness.find((el) => el.tagName === "BUTTON" && el.getAttribute("aria-label") === "Send")
      expect(send).not.toBeNull()
      await act(async () => {
        send?.click()
        await flush()
      })

      expect(sendToBot).toHaveBeenCalledTimes(1)
      expect(vi.mocked(sendToBot).mock.calls[0]?.[2]).toBe("Check deploy status")
      expect(harness.text()).toContain("Existing message")
      expect(harness.text()).toContain("Check deploy status")
      expect(harness.text()).toContain("Upstream API error (520)")
      expect(harness.text()).not.toContain("<!DOCTYPE")
      expect(harness.find((el) => el.getAttribute("data-slot") === "mobile-composer")).not.toBeNull()

      const retryBtn = harness.findAll((el) => el.getAttribute("data-bot-error-retry") !== null).at(-1)
      expect(retryBtn).toBeDefined()
      await act(async () => {
        retryBtn?.click()
        await flush()
      })

      expect(sendToBot).toHaveBeenCalledTimes(2)
      expect(vi.mocked(sendToBot).mock.calls[1]?.[2]).toBe("Check deploy status")
      expect(harness.text()).toContain("Request timed out")

      const retryTimeoutBtn = harness.findAll((el) => el.getAttribute("data-bot-error-retry") !== null).at(-1)
      await act(async () => {
        retryTimeoutBtn?.click()
        await flush()
      })

      expect(sendToBot).toHaveBeenCalledTimes(3)
      expect(vi.mocked(sendToBot).mock.calls[2]?.[2]).toBe("Check deploy status")
      expect(harness.text()).toContain("Deploy looks healthy.")

      await act(async () => {
        setBotDraft("host", HOST_BOT.id, { text: "Second prompt", selectionStart: 13, selectionEnd: 13 })
        await flush()
      })
      vi.mocked(sendToBot).mockImplementationOnce(
        async (_place: string, _bot: number, _text: string, _images: readonly unknown[], onChunk: (chunk: BotChunk) => void) => {
          await Promise.resolve()
          onChunk({ type: "failed", message: "request failed: ETIMEDOUT" })
        },
      )
      await act(async () => {
        send?.click()
        await flush()
      })
      const errorCards = () => harness.findAll((el) => el.getAttribute("data-bot-error-card") !== null)
      const dismissBtn = harness.find((el) => el.getAttribute("data-bot-error-dismiss") !== null)
      expect(dismissBtn).not.toBeNull()
      const dismissCard = errorCards().find((card) => card.contains(dismissBtn))
      expect(dismissCard).toBeDefined()
      await act(async () => {
        dismissBtn?.click()
        await flush()
      })
      expect(errorCards()).not.toContain(dismissCard)
      expect(harness.find((el) => el.getAttribute("data-bot-error-dismiss") !== null)).toBeNull()
    } finally {
      await act(async () => {
        root.unmount()
        await flush()
      })
    }
  })
})
