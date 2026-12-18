import { act } from "react"
import { createRoot } from "react-dom/client"
import { renderToStaticMarkup } from "react-dom/server"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

vi.mock("@/bots/ipc", () => ({
  botHistory: vi.fn(),
  botTerminal: vi.fn(),
  clearBot: vi.fn(),
  listBots: vi.fn(),
  botOrganization: vi.fn(() => Promise.resolve({ folders: [], groups: [] })),
  botProviders: vi.fn(),
  checkBotProviders: vi.fn(),
  deleteBot: vi.fn(),
  setBotProviderEnabled: vi.fn(),
  peerBots: vi.fn(() => Promise.resolve([])),
}))

vi.mock("@/lib/ipc", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/ipc")>()),
  reconnectPlace: vi.fn(() => Promise.resolve()),
  setAppForeground: vi.fn(() => Promise.resolve()),
}))

vi.mock("@/bots/agent-mention-input", async (importOriginal) => {
  const { PromptInputTextarea } = await import("@/components/ai-elements/prompt-input")
  return {
    ...(await importOriginal<typeof import("@/bots/agent-mention-input")>()),
    PromptInputMentionField: ({ ariaLabel, placeholder }: { ariaLabel: string; placeholder: string }) => (
      <PromptInputTextarea aria-label={ariaLabel} placeholder={placeholder} />
    ),
    AgentMentionInput: ({ ariaLabel, value }: { ariaLabel: string; value: string }) => <textarea readOnly aria-label={ariaLabel} value={value} />,
  }
})

vi.mock("@/components/application/agent-avatar/agent-avatar", () => ({ AgentAvatar: () => null }))

import { botProviders, listBots, type Bot } from "@/bots/ipc"
import { botSidebarStore, botsStore, shownBotStore } from "@/bots/store"
import { reconnectPlace, type PlaceSnapshot } from "@/lib/ipc"
import { placesStore } from "@/state/places"
import { viewStore } from "@/state/view"

import { MobileAgentView } from "./mobile-agent-view"
import { MobileBotView } from "./mobile-bot-view"
import { MobileDrawer } from "./mobile-drawer"
import { offlineBannerMessage } from "./mobile-places"
import { RECONNECT_STALL_MS, RESUME_GRACE_MS, resumeGraceStore, subscribeForegroundRecovery } from "./mobile-reconnect"

const HOST_BOT: Bot = {
  id: 1,
  spec: {
    name: "Helper",
    avatar: { shape: "circle", color: "#ff6a1a" },
    provider: "demo",
    model: null,
    effort: null,
    soul: "",
    instructions: "",
    extra_args: "",
  },
}

const DEMO_PROVIDERS = [
  { id: "demo", label: "Demo", status: { state: "ready" as const }, imageGeneration: false },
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
    innerWidth: 390,
    screen: { width: 390, height: 844 },
    innerHeight: 844,
    visualViewport: {
      height: 844,
      offsetTop: 0,
      addEventListener: () => {},
      removeEventListener: () => {},
    },
    HTMLIFrameElement: function HTMLIFrameElement() {},
    HTMLElement: MockHTMLElement,
    Element: MockHTMLElement,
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
    const el: StubEl = {
      nodeType: 1,
      tagName: tag.toUpperCase(),
      nodeName: tag.toUpperCase(),
      attributes: new Map<string, string>(),
      style: {},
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
  vi.stubGlobal("Element", MockHTMLElement)
  vi.stubGlobal("SVGElement", MockSVGElement)
  vi.stubGlobal("IntersectionObserver", MockIntersectionObserver)
  vi.stubGlobal("MutationObserver", MockMutationObserver)
  vi.stubGlobal("ResizeObserver", MockResizeObserver)
  vi.stubGlobal("requestAnimationFrame", requestAnimationFrame)
  vi.stubGlobal("cancelAnimationFrame", cancelAnimationFrame)
  vi.stubGlobal("matchMedia", () => ({ matches: false }))
  vi.stubGlobal("getComputedStyle", getComputedStyle)

  return {
    container: container as unknown as HTMLElement,
    setOnline(online: boolean) {
      navState.onLine = online
      win.dispatchEvent({ type: online ? "online" : "offline" })
    },
    setVisible(visible: boolean) {
      doc.visibilityState = visible ? "visible" : "hidden"
      for (const listener of docListeners.get("visibilitychange") ?? []) listener({ type: "visibilitychange" })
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
      return walk(container)
    },
    findAll(predicate: (el: StubEl) => boolean): StubEl[] {
      const matches: StubEl[] = []
      const walk = (node: StubEl) => {
        if (node.nodeType === 1 && predicate(node)) matches.push(node)
        for (const child of node.childNodes) walk(child)
      }
      walk(container)
      return matches
    },
    text(): string {
      const walk = (node: StubEl): string => {
        if (node.nodeType === 3) return node.nodeValue ?? ""
        if (node.childNodes.length === 0) return node.textContent
        return node.childNodes.map(walk).join("")
      }
      return walk(container)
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
    botsStore.set(new Map())
    shownBotStore.set(null)
    viewStore.set("bots")
    placesStore.set({
      places: [hostSnapshot({ kind: "connected", daemonVersion: "1.3.1", display: false })],
      sessions: new Map(),
      displays: new Set(),
    })
    vi.mocked(listBots).mockResolvedValue([{ bot: HOST_BOT, replying: false }])
    vi.mocked(botProviders).mockResolvedValue(DEMO_PROVIDERS)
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

  it("keeps MobileBotView and MobileDrawer mounted across disconnects and disables network actions until reconnect", async () => {
    const harness = createDomHarness()
    shownBotStore.set({ place: "host", bot: HOST_BOT.id })

    const root = createRoot(harness.container)
    const composer = () => harness.find((el) => el.tagName === "TEXTAREA")
    const setHost = async (status: PlaceSnapshot["status"]) => {
      await act(async () => {
        placesStore.set({ places: [hostSnapshot(status)], sessions: new Map(), displays: new Set() })
        await flush()
      })
    }

    try {
      await act(async () => {
        root.render(
          <div>
            <MobileBotView onOpenDrawer={() => {}} />
            <MobileDrawer
              activeSessionKey={null}
              hostConfigured
              open
              onClose={() => {}}
              onSelectSession={() => {}}
            />
          </div>,
        )
        await flush()
      })

      expect(harness.find((el) => el.getAttribute("data-screen") === "mobile-bot")).not.toBeNull()
      expect(harness.find((el) => el.getAttribute("data-mobile-offline-banner") !== null)).toBeNull()
      expect(harness.find((el) => el.getAttribute("data-slot") === "mobile-composer")).not.toBeNull()
      expect(harness.find((el) => el.getAttribute("data-mobile-bot") === "host:1")).not.toBeNull()
      expect(harness.find((el) => el.getAttribute("data-bot-actions-trigger") !== null)?.disabled).toBe(false)
      expect(composer()?.disabled).toBe(false)
      await act(async () => {
        botSidebarStore.set(true)
        await flush()
      })

      await setHost({ kind: "lost", reason: "Wi-Fi switched to cellular" })
      expect(botSidebarStore.get()).toBe(false)

      expect(botsStore.get().get("host")?.bots).toHaveLength(1)
      expect(harness.find((el) => el.getAttribute("data-screen") === "mobile-bot")).not.toBeNull()
      expect(harness.find((el) => el.getAttribute("data-mobile-bot") === "host:1")).not.toBeNull()
      expect(harness.find((el) => el.getAttribute("data-mobile-offline-banner") !== null)).not.toBeNull()
      expect(harness.text()).toContain("Connection lost — reconnecting…")
      expect(harness.find((el) => el.getAttribute("data-bot-actions-trigger") !== null)?.disabled).toBe(true)
      expect(composer()?.disabled).toBe(true)
      expect(harness.find((el) => el.getAttribute("data-mobile-new-bot") !== null)?.disabled).toBe(true)
      expect(harness.find((el) => el.getAttribute("data-mobile-new-session") !== null)?.disabled).toBe(true)

      await act(async () => {
        harness.setOnline(false)
        await flush()
      })
      expect(harness.text()).toContain("Offline — reconnecting…")

      await act(async () => {
        harness.setOnline(true)
        await flush()
      })
      await setHost({ kind: "connected", daemonVersion: "1.3.1", display: false })

      expect(harness.find((el) => el.getAttribute("data-mobile-offline-banner") !== null)).toBeNull()
      expect(harness.find((el) => el.getAttribute("data-bot-actions-trigger") !== null)?.disabled).toBe(false)
      expect(harness.find((el) => el.getAttribute("data-mobile-new-bot") !== null)?.disabled).toBe(false)
      expect(composer()?.disabled).toBe(false)

      vi.mocked(listBots).mockResolvedValue([])
      await setHost({ kind: "lost", reason: "blip" })
      await setHost({ kind: "connected", daemonVersion: "1.3.1", display: false })

      expect(harness.find((el) => el.getAttribute("data-screen") === "mobile-bot-empty")).not.toBeNull()
      expect(harness.text()).toContain("Select an agent from the drawer to open its chat.")
    } finally {
      await act(async () => {
        root.unmount()
        await flush()
      })
    }
  })

  it("returns to the previous Agents view from Tasks and Vault in the drawer", async () => {
    const harness = createDomHarness()
    shownBotStore.set({ place: "host", bot: HOST_BOT.id })
    viewStore.set("bots")
    const root = createRoot(harness.container)
    const press = async (predicate: (el: StubEl) => boolean) => {
      await act(async () => {
        harness.find(predicate)?.click()
        await flush()
      })
    }
    const tab = (id: string) => (el: StubEl) => el.getAttribute("data-sidebar-tab") === id
    const nav = (id: string) => (el: StubEl) => el.getAttribute("data-mobile-nav") === id

    try {
      await act(async () => {
        root.render(<MobileDrawer activeSessionKey={null} hostConfigured open onClose={() => {}} onSelectSession={() => {}} />)
        await flush()
      })

      await press(tab("scheduled"))
      expect(viewStore.get()).toBe("scheduled")
      await press(tab("agents"))
      expect(viewStore.get()).toBe("bots")
      expect(shownBotStore.get()).toEqual({ place: "host", bot: HOST_BOT.id })

      await press(nav("vault"))
      expect(viewStore.get()).toBe("vault")
      await press(nav("vault"))
      expect(viewStore.get()).toBe("bots")
    } finally {
      await act(async () => {
        root.unmount()
        await flush()
      })
    }
  })

  it("shows a Reconnect action in the agent view and drawer when the Host drops or stalls, and asks the backend to reconnect", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] })
    const harness = createDomHarness()
    shownBotStore.set({ place: "host", bot: HOST_BOT.id })
    const root = createRoot(harness.container)
    const reconnectButtons = () => harness.findAll((el) => el.getAttribute("data-mobile-reconnect") !== null)
    const setHost = async (status: PlaceSnapshot["status"]) => {
      await act(async () => {
        placesStore.set({ places: [hostSnapshot(status)], sessions: new Map(), displays: new Set() })
        await flush()
      })
    }

    try {
      await act(async () => {
        root.render(
          <div>
            <MobileBotView onOpenDrawer={() => {}} />
            <MobileDrawer activeSessionKey={null} hostConfigured open onClose={() => {}} onSelectSession={() => {}} />
          </div>,
        )
        await flush()
      })
      expect(reconnectButtons()).toHaveLength(0)

      await setHost({ kind: "lost", reason: "socket suspended in background" })
      expect(reconnectButtons()).toHaveLength(2)
      expect(reconnectButtons()[0]?.textContent).toBe("Reconnect")

      await act(async () => {
        reconnectButtons()[0]?.click()
        await flush()
      })
      expect(vi.mocked(reconnectPlace).mock.calls).toEqual([["host"]])

      await setHost({ kind: "connecting" })
      expect(harness.text()).toContain("Connecting to Host…")
      expect(reconnectButtons()).toHaveLength(0)
      await act(async () => {
        vi.advanceTimersByTime(RECONNECT_STALL_MS - 1)
        await flush()
      })
      expect(reconnectButtons()).toHaveLength(0)
      await act(async () => {
        vi.advanceTimersByTime(1)
        await flush()
      })
      expect(reconnectButtons()).toHaveLength(2)

      await setHost({ kind: "connected", daemonVersion: "1.3.1", display: false })
      expect(reconnectButtons()).toHaveLength(0)
      expect(harness.find((el) => el.getAttribute("data-screen") === "mobile-bot")).not.toBeNull()

      await setHost({ kind: "connecting" })
      expect(reconnectButtons()).toHaveLength(0)
    } finally {
      await act(async () => {
        root.unmount()
        await flush()
      })
      vi.useRealTimers()
    }
  })

  it("stays quiet and usable through a brief reconnect after resume, then shows the real state once the grace ends", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] })
    const harness = createDomHarness()
    shownBotStore.set({ place: "host", bot: HOST_BOT.id })
    const root = createRoot(harness.container)
    const banner = () => harness.find((el) => el.getAttribute("data-mobile-offline-banner") !== null)
    const composer = () => harness.find((el) => el.tagName === "TEXTAREA")
    const reconnectButtons = () => harness.findAll((el) => el.getAttribute("data-mobile-reconnect") !== null)
    const setHost = async (status: PlaceSnapshot["status"]) => {
      await act(async () => {
        placesStore.set({ places: [hostSnapshot(status)], sessions: new Map(), displays: new Set() })
        await flush()
      })
    }
    const foreground = async (visible: boolean) => {
      await act(async () => {
        harness.setVisible(visible)
        await flush()
      })
    }
    const stop = subscribeForegroundRecovery(() => placesStore.get().places)

    try {
      await act(async () => {
        root.render(
          <div>
            <MobileBotView onOpenDrawer={() => {}} />
            <MobileDrawer activeSessionKey={null} hostConfigured open onClose={() => {}} onSelectSession={() => {}} />
          </div>,
        )
        await flush()
      })
      await foreground(false)
      await setHost({ kind: "lost", reason: "socket suspended in background" })
      await foreground(true)
      await setHost({ kind: "connecting" })

      expect(banner()).toBeNull()
      expect(reconnectButtons()).toHaveLength(0)
      expect(composer()?.disabled).toBe(false)
      expect(vi.mocked(reconnectPlace).mock.calls).toEqual([["host"]])

      await act(async () => {
        vi.advanceTimersByTime(RESUME_GRACE_MS)
        await flush()
      })
      expect(banner()).not.toBeNull()
      expect(harness.text()).toContain("Connecting to Host…")
      expect(composer()?.disabled).toBe(true)

      await setHost({ kind: "connected", daemonVersion: "1.3.1", display: false })
      await foreground(false)
      await foreground(true)
      await act(async () => {
        harness.setOnline(false)
        await flush()
      })
      await setHost({ kind: "connecting" })
      expect(harness.text()).toContain("Offline — reconnecting…")
      expect(composer()?.disabled).toBe(true)
    } finally {
      stop()
      await act(async () => {
        root.unmount()
        await flush()
      })
      vi.useRealTimers()
    }
  })

  it("keeps the empty agent view's actions during the resume grace instead of flashing a connecting state", () => {
    createDomHarness()
    const render = () =>
      renderToStaticMarkup(
        <MobileAgentView
          active={null}
          places={[hostSnapshot({ kind: "connecting" })]}
          sessions={new Map()}
          onOpenDrawer={() => {}}
          onOpenSettings={() => {}}
          onSelectSession={() => {}}
        />,
      )
    try {
      resumeGraceStore.set(new Map([["host", { kind: "connected", daemonVersion: "1.3.1", display: false }]]))
      const graced = render()
      expect(graced).toContain('aria-label="New session"')
      expect(graced).toContain("No active agents")
      expect(graced).not.toContain("data-mobile-offline-banner")
    } finally {
      resumeGraceStore.set(new Map())
    }
    const expired = render()
    expect(expired).not.toContain('aria-label="New session"')
    expect(expired).toContain("Connecting to vps")
    expect(expired).toContain("data-mobile-offline-banner")
  })

  it("offers a New session menu and both start buttons on the empty mobile agent view when connected", () => {
    createDomHarness()
    const html = renderToStaticMarkup(
      <MobileAgentView
        active={null}
        places={[hostSnapshot({ kind: "connected", daemonVersion: "1.3.1", display: false })]}
        sessions={new Map()}
        onOpenDrawer={() => {}}
        onOpenSettings={() => {}}
        onSelectSession={() => {}}
      />,
    )

    expect(html).toContain('aria-label="New session"')
    expect(html).not.toContain('aria-label="New agent"')
    expect(html).toContain("New persistent agent")
    expect(html).toContain("Start terminal")
    expect(html).not.toContain("Start agent")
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
        onOpenDrawer={() => {}}
        onOpenSettings={() => {}}
        onSelectSession={() => {}}
      />,
    )

    expect(html).toContain('data-mobile-offline-banner=""')
    expect(html).toContain("Connection lost — reconnecting…")
    expect(html).toContain('data-mobile-reconnect=""')
    expect(html).toContain("Offline — waiting to reconnect")
  })
})
