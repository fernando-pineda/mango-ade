import { act } from "react"
import { createRoot } from "react-dom/client"
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest"

const harness = vi.hoisted(() => {
  type Listener = (event: Record<string, unknown>) => void

  class FakeNode {
    nodeType: number
    ownerDocument: FakeDocument
    parentNode: FakeNode | null = null
    parentElement: FakeElement | null = null
    childNodes: FakeNode[] = []
    listeners = new Map<string, Set<{ fn: Listener; capture: boolean; once: boolean }>>()

    constructor(nodeType: number, ownerDocument: FakeDocument) {
      this.nodeType = nodeType
      this.ownerDocument = ownerDocument
    }

    get nodeName(): string {
      if (this.nodeType === 9) return "#document"
      if (this.nodeType === 8) return "#comment"
      if (this.nodeType === 3) return "#text"
      return ""
    }

    get nextSibling(): FakeNode | null {
      if (!this.parentNode) return null
      const idx = this.parentNode.childNodes.indexOf(this)
      return idx >= 0 ? (this.parentNode.childNodes[idx + 1] ?? null) : null
    }

    get previousSibling(): FakeNode | null {
      if (!this.parentNode) return null
      const idx = this.parentNode.childNodes.indexOf(this)
      return idx > 0 ? (this.parentNode.childNodes[idx - 1] ?? null) : null
    }

    get firstChild(): FakeNode | null {
      return this.childNodes[0] ?? null
    }

    get lastChild(): FakeNode | null {
      return this.childNodes.at(-1) ?? null
    }

    appendChild<T extends FakeNode>(child: T): T {
      return this.insertBefore(child, null)
    }

    insertBefore<T extends FakeNode>(child: T, ref: FakeNode | null): T {
      if (child.parentNode) child.parentNode.removeChild(child)
      child.parentNode = this
      child.parentElement = this instanceof FakeElement ? this : null
      if (ref === null) {
        this.childNodes.push(child)
      } else {
        const idx = this.childNodes.indexOf(ref)
        if (idx === -1) this.childNodes.push(child)
        else this.childNodes.splice(idx, 0, child)
      }
      return child
    }

    removeChild<T extends FakeNode>(child: T): T {
      const idx = this.childNodes.indexOf(child)
      if (idx !== -1) this.childNodes.splice(idx, 1)
      child.parentNode = null
      child.parentElement = null
      return child
    }

    contains(node: unknown): boolean {
      if (node === this) return true
      return this.childNodes.some((child) => child.contains(node))
    }

    getRootNode(): FakeDocument {
      return this.ownerDocument
    }

    compareDocumentPosition(other: FakeNode): number {
      if (other === this) return 0
      const order: FakeNode[] = []
      const walk = (n: FakeNode) => {
        order.push(n)
        for (const c of n.childNodes) walk(c)
      }
      walk(this.ownerDocument.documentElement)
      const a = order.indexOf(this)
      const b = order.indexOf(other)
      if (a === -1 || b === -1) return 1
      return a < b ? 4 : 2
    }

    addEventListener(type: string, listener: Listener, options?: boolean | AddEventListenerOptions) {
      const capture = typeof options === "boolean" ? options : Boolean(options?.capture)
      const once = typeof options === "boolean" ? false : Boolean(options?.once)
      const set = this.listeners.get(type) ?? new Set<{ fn: Listener; capture: boolean; once: boolean }>()
      set.add({ fn: listener, capture, once })
      this.listeners.set(type, set)
    }

    removeEventListener(type: string, listener: Listener, options?: boolean | EventListenerOptions) {
      const capture = typeof options === "boolean" ? options : Boolean(options?.capture)
      const set = this.listeners.get(type)
      if (!set) return
      for (const entry of set) {
        if (entry.fn === listener && entry.capture === capture) set.delete(entry)
      }
    }

    get isConnected(): boolean {
      if (this.nodeType === 9) return true
      let current: FakeNode | null = this.parentNode
      while (current) {
        if (current.nodeType === 9) return true
        current = current.parentNode
      }
      return false
    }
  }

  class FakeText extends FakeNode {
    nodeValue: string
    constructor(text: string, ownerDocument: FakeDocument) {
      super(3, ownerDocument)
      this.nodeValue = text
    }
    get textContent(): string {
      return this.nodeValue
    }
    set textContent(val: string) {
      this.nodeValue = val
    }
  }

  function matchesSelector(el: FakeElement, selector: string): boolean {
    const attrMatch = /^\[([^=\]]+)(?:="([^"]*)")?\]$/.exec(selector)
    if (attrMatch) {
      const [, attr, expected] = attrMatch
      if (!attr) return false
      if (expected === undefined) return el.hasAttribute(attr)
      return el.getAttribute(attr) === expected
    }
    return el.tagName.toLowerCase() === selector.toLowerCase()
  }

  class FakeElement extends FakeNode {
    tagName: string
    attributes = new Map<string, string>()
    style: {
      values: Map<string, string>
      setProperty: (name: string, val: string) => void
      removeProperty: (name: string) => void
    } = (() => {
      const values = new Map<string, string>()
      return {
        values,
        setProperty(name: string, val: string) {
          values.set(name, val)
        },
        removeProperty(name: string) {
          values.delete(name)
        },
      }
    })()
    dataset: Record<string, string> = {}
    tabIndex = 0
    hidden = false
    disabled = false
    value = ""
    scrollTop = 0
    scrollHeight = 400
    clientHeight = 400
    offsetHeight = 40
    offsetWidth = 360

    constructor(tagName: string, ownerDocument: FakeDocument) {
      super(1, ownerDocument)
      this.tagName = tagName.toUpperCase()
    }

    get nodeName(): string {
      return this.tagName
    }

    get id(): string {
      return this.attributes.get("id") ?? ""
    }

    set id(val: string) {
      this.attributes.set("id", val)
    }

    get children(): FakeElement[] {
      return this.childNodes.filter((child): child is FakeElement => child instanceof FakeElement)
    }

    get textContent(): string {
      return this.childNodes
        .map((child) => (child instanceof FakeText || child instanceof FakeElement ? child.textContent : ""))
        .join("")
    }

    set textContent(val: string) {
      this.childNodes = val === "" ? [] : [new FakeText(val, this.ownerDocument)]
    }

    setAttribute(name: string, value: unknown) {
      const text = String(value)
      this.attributes.set(name, text)
      if (name === "disabled") this.disabled = true
      if (name.startsWith("data-")) {
        const key = name.slice(5).replace(/-([a-z])/g, (_, ch: string) => ch.toUpperCase())
        this.dataset[key] = text
      }
    }

    getAttribute(name: string): string | null {
      if (name === "disabled") return this.disabled ? "" : (this.attributes.get(name) ?? null)
      return this.attributes.get(name) ?? null
    }

    removeAttribute(name: string) {
      this.attributes.delete(name)
      if (name === "disabled") this.disabled = false
    }

    hasAttribute(name: string): boolean {
      return this.getAttribute(name) !== null
    }

    toggleAttribute(name: string, force?: boolean): boolean {
      const next = force ?? !this.hasAttribute(name)
      if (next) this.setAttribute(name, "")
      else this.removeAttribute(name)
      return next
    }

    dispatchEvent(event: Record<string, unknown>): boolean {
      event.target = event.target ?? this
      event.preventDefault = event.preventDefault ?? (() => {})
      const state = { stopped: false }
      event.stopPropagation = () => {
        state.stopped = true
      }
      event.stopImmediatePropagation = () => {
        state.stopped = true
      }
      const path: FakeNode[] = [this]
      let current: FakeNode | null = this.parentNode
      while (current) {
        path.push(current)
        current = current.parentNode
      }
      const type = String(event.type)
      const notify = (node: FakeNode, capture: boolean) => {
        event.currentTarget = node
        const set = node.listeners.get(type)
        if (!set) return
        for (const entry of [...set]) {
          if (entry.capture === capture) {
            if (entry.once) set.delete(entry)
            entry.fn(event)
          }
        }
      }
      for (const node of [...path].reverse()) {
        if (state.stopped) break
        notify(node, true)
      }
      for (const [index, node] of path.entries()) {
        if (state.stopped) break
        if (index > 0 && event.bubbles === false) break
        notify(node, false)
      }
      return true
    }

    matches(selector: string): boolean {
      return selector
        .split(",")
        .map((part) => part.trim())
        .some((part) => matchesSelector(this, part))
    }

    click() {
      if (this.disabled) return
      this.dispatchEvent({ type: "click", bubbles: true, button: 0, detail: 1 })
    }

    focus() {
      this.ownerDocument.activeElement = this
    }

    blur() {
      if (this.ownerDocument.activeElement === this) this.ownerDocument.activeElement = this.ownerDocument.body
    }

    scrollTo() {}

    setSelectionRange() {}

    closest(selector: string): FakeElement | null {
      if (matchesSelector(this, selector)) return this
      let current: FakeElement | null = this.parentElement
      while (current) {
        if (matchesSelector(current, selector)) return current
        current = current.parentElement
      }
      return null
    }

    querySelector(selector: string): FakeElement | null {
      return this.querySelectorAll(selector)[0] ?? null
    }

    querySelectorAll(selector: string): FakeElement[] {
      const results: FakeElement[] = []
      const walk = (node: FakeNode) => {
        for (const child of node.childNodes) {
          if (child instanceof FakeElement) {
            if (matchesSelector(child, selector)) results.push(child)
            walk(child)
          }
        }
      }
      walk(this)
      return results
    }

    getBoundingClientRect() {
      return { top: 0, bottom: 32, left: 0, right: 100, width: 100, height: 32, x: 0, y: 0 }
    }
  }

  class FakeDocument extends FakeNode {
    documentElement: FakeElement
    body: FakeElement
    head: FakeElement
    activeElement: FakeElement
    visibilityState = "visible"
    defaultView: unknown = null

    constructor() {
      super(9, null as unknown as FakeDocument)
      this.ownerDocument = this
      this.documentElement = new FakeElement("html", this)
      this.documentElement.parentNode = this
      this.head = new FakeElement("head", this)
      this.body = new FakeElement("body", this)
      this.documentElement.appendChild(this.head)
      this.documentElement.appendChild(this.body)
      this.activeElement = this.body
    }

    createElement(tag: string): FakeElement {
      return new FakeElement(tag, this)
    }

    createElementNS(_ns: string, tag: string): FakeElement {
      return new FakeElement(tag, this)
    }

    createTextNode(text: string): FakeText {
      return new FakeText(text, this)
    }

    createComment(text: string): FakeNode {
      const comment = new FakeText(text, this)
      comment.nodeType = 8
      return comment
    }

    querySelector(selector: string): FakeElement | null {
      return this.documentElement.querySelector(selector)
    }

    querySelectorAll(selector: string): FakeElement[] {
      return this.documentElement.querySelectorAll(selector)
    }
  }

  const doc = new FakeDocument()
  const container = doc.createElement("div")
  doc.documentElement.appendChild(container)

  const noopObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
    takeRecords() {
      return []
    }
  }

  const getComputedStyle = () => ({
    getPropertyValue: () => "",
    overflowX: "visible",
    overflowY: "visible",
    position: "static",
  })
  const requestAnimationFrame = (cb: FrameRequestCallback) => {
    cb(0)
    return 1
  }
  const cancelAnimationFrame = () => {}
  const matchMedia = () => ({ matches: false, addEventListener: () => {}, removeEventListener: () => {} })

  const FakeIFrame = function HTMLIFrameElement() {}
  const FakeEvent = function Event() {}
  const FakeMouseEvent = function MouseEvent() {}
  const FakePointerEvent = function PointerEvent() {}
  const FakeKeyboardEvent = function KeyboardEvent() {}
  const FakeFocusEvent = function FocusEvent() {}
  const FakeTouchEvent = function TouchEvent() {}

  const win = {
    location: { search: "" },
    innerHeight: 844,
    visualViewport: {
      height: 844,
      offsetTop: 0,
      addEventListener: () => {},
      removeEventListener: () => {},
    },
    document: doc,
    HTMLElement: FakeElement,
    Element: FakeElement,
    Node: FakeNode,
    SVGElement: FakeElement,
    HTMLButtonElement: FakeElement,
    HTMLIFrameElement: FakeIFrame,
    Event: FakeEvent,
    MouseEvent: FakeMouseEvent,
    PointerEvent: FakePointerEvent,
    KeyboardEvent: FakeKeyboardEvent,
    FocusEvent: FakeFocusEvent,
    TouchEvent: FakeTouchEvent,
    addEventListener: () => {},
    removeEventListener: () => {},
    getComputedStyle,
    requestAnimationFrame,
    cancelAnimationFrame,
    matchMedia,
  }

  doc.defaultView = win
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true)
  vi.stubGlobal("window", win)
  vi.stubGlobal("document", doc)
  vi.stubGlobal("navigator", { onLine: true, userAgent: "", maxTouchPoints: 0 })
  vi.stubGlobal("Element", FakeElement)
  vi.stubGlobal("HTMLElement", FakeElement)
  vi.stubGlobal("Node", FakeNode)
  vi.stubGlobal("SVGElement", FakeElement)
  vi.stubGlobal("getComputedStyle", getComputedStyle)
  vi.stubGlobal("IntersectionObserver", noopObserver)
  vi.stubGlobal("ResizeObserver", noopObserver)
  vi.stubGlobal("MutationObserver", noopObserver)
  vi.stubGlobal("Event", FakeEvent)
  vi.stubGlobal("MouseEvent", FakeMouseEvent)
  vi.stubGlobal("PointerEvent", FakePointerEvent)
  vi.stubGlobal("KeyboardEvent", FakeKeyboardEvent)
  vi.stubGlobal("FocusEvent", FakeFocusEvent)
  vi.stubGlobal("TouchEvent", FakeTouchEvent)
  vi.stubGlobal("matchMedia", matchMedia)
  vi.stubGlobal("requestAnimationFrame", requestAnimationFrame)
  vi.stubGlobal("cancelAnimationFrame", cancelAnimationFrame)

  return { doc, container }
})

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

vi.mock("@/bots/composio-dialog", () => ({
  ComposioDialog: ({ open }: { open: boolean }) => (open ? <div data-mock-composio-open="" /> : null),
}))

vi.mock("@/bots/tasks-dialog", () => ({
  TasksDialog: ({ open }: { open: boolean }) => (open ? <div data-mock-tasks-open="" /> : null),
}))

vi.mock("@/bots/screen-dialog", () => ({
  ScreenDialog: ({ open }: { open: boolean }) => (open ? <div data-mock-screen-open="" /> : null),
}))

vi.mock("open-bot-avatar/dom", () => ({
  mountAvatar: () => ({
    update: () => {},
    destroy: () => {},
  }),
}))

import { botHistory, botProviders, subscribeToBot, type Bot, type StoredHistory } from "@/bots/ipc"
import {
  botDeletionStore,
  botEditorStore,
  botsStore,
  resetBotHistoryCache,
  setCachedBotHistory,
  shownBotStore,
} from "@/bots/store"
import { voiceSettingsCacheStore } from "@/bots/calls-store"
import { placesStore } from "@/state/places"
import { settingsSectionStore, viewStore } from "@/state/view"

import { MobileBotView } from "./mobile-bot-view"
import { MobileSettingsScreen } from "./mobile-screens"

const TEST_BOT: Bot = {
  id: 1,
  spec: {
    name: "Ops Assistant",
    avatar: { shape: "circle", color: "#f59e0b" },
    provider: "anthropic",
    model: "claude-sonnet-4-5",
    effort: null,
    soul: "",
    instructions: "",
    turn_reminder: "",
  },
}

async function flush() {
  for (let i = 0; i < 6; i += 1) await Promise.resolve()
}

describe("MobileBotView header actions menu", () => {
  beforeEach(() => {
    vi.clearAllMocks()
    resetBotHistoryCache()
    botEditorStore.set(null)
    botDeletionStore.set(null)
    placesStore.set({
      places: [
        {
          place: "host",
          label: "vps",
          status: { kind: "connected", daemonVersion: "1.4.0", display: true },
          sessions: [],
        },
      ],
      sessions: new Map(),
      displays: new Set(),
    })
    botsStore.set(
      new Map([
        [
          "host",
          {
            bots: [{ bot: TEST_BOT, replying: false }],
            providers: [
              { id: "anthropic", label: "Claude", restricted: false, status: { state: "ready" }, efforts: [] },
            ],
            error: null,
            providersError: null,
          },
        ],
      ]),
    )
    shownBotStore.set({ place: "host", bot: TEST_BOT.id })
    setCachedBotHistory("host", TEST_BOT.id, { messages: [], replying: null })
    vi.mocked(botProviders).mockResolvedValue([
      { id: "anthropic", label: "Claude", restricted: false, status: { state: "ready" }, efforts: [] },
    ])
    vi.mocked(botHistory).mockResolvedValue({ messages: [], replying: null } satisfies StoredHistory)
    vi.mocked(subscribeToBot).mockResolvedValue(false)
  })

  afterAll(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0))
    vi.unstubAllGlobals()
  })

  it("removes composer + button and wires Connect MCPs, Automate tasks, View screen, Edit bot, and Delete bot from header menu", async () => {
    const root = createRoot(harness.container as unknown as HTMLElement)
    try {
      await act(async () => {
        root.render(<MobileBotView onOpenDrawer={() => {}} />)
        await flush()
      })

      expect(harness.container.querySelector("[data-composer-toggle]")).toBeNull()
      expect(harness.container.querySelector("[data-connect-mcps]")).toBeNull()

      const openMenu = () => {
        const trigger = harness.container.querySelector("[data-bot-actions-trigger]")
        expect(trigger).not.toBeNull()
        act(() => {
          trigger?.click()
        })
      }

      openMenu()
      expect(harness.doc.querySelector('[data-bot-action="connect-mcps"]')).not.toBeNull()
      expect(harness.doc.querySelector('[data-bot-action="automate-tasks"]')).not.toBeNull()
      expect(harness.doc.querySelector('[data-bot-action="view-screen"]')).not.toBeNull()
      expect(harness.doc.querySelector('[data-bot-action="edit-bot"]')).not.toBeNull()
      expect(harness.doc.querySelector('[data-bot-action="delete-bot"]')).not.toBeNull()

      act(() => {
        harness.doc.querySelector('[data-bot-action="connect-mcps"]')?.click()
      })
      expect(harness.container.querySelector("[data-mock-composio-open]")).not.toBeNull()

      openMenu()
      act(() => {
        harness.doc.querySelector('[data-bot-action="automate-tasks"]')?.click()
      })
      expect(harness.container.querySelector("[data-mock-tasks-open]")).not.toBeNull()

      openMenu()
      act(() => {
        harness.doc.querySelector('[data-bot-action="view-screen"]')?.click()
      })
      expect(harness.container.querySelector("[data-mock-screen-open]")).not.toBeNull()

      openMenu()
      act(() => {
        harness.doc.querySelector('[data-bot-action="edit-bot"]')?.click()
      })
      expect(botEditorStore.get()).toEqual({ place: "host", bot: TEST_BOT })

      openMenu()
      act(() => {
        harness.doc.querySelector('[data-bot-action="delete-bot"]')?.click()
      })
      expect(botDeletionStore.get()).toEqual({ place: "host", bot: TEST_BOT })
    } finally {
      await act(async () => {
        root.unmount()
        await flush()
      })
    }
  })

  it("keeps the Call button visible when voice is unconfigured and navigates to Mobile Settings > Voice", async () => {
    voiceSettingsCacheStore.set(new Map())
    viewStore.set("bots")
    settingsSectionStore.set("skill")

    const root = createRoot(harness.container as unknown as HTMLElement)
    try {
      await act(async () => {
        root.render(<MobileBotView onOpenDrawer={() => {}} />)
        await flush()
      })

      const callButton = harness.container.querySelector('[data-bot-action="call-bot"]')
      expect(callButton).not.toBeNull()
      expect(callButton?.getAttribute("aria-label")).toBe("Set up voice calls")

      act(() => {
        callButton?.click()
      })

      expect(settingsSectionStore.get()).toBe("voice")
      expect(viewStore.get()).toBe("settings")

      await act(async () => {
        root.render(
          <MobileSettingsScreen
            places={placesStore.get().places}
            settings={{
              host: { address: "vps.ts.net:7443", name: "vps" },
              hosts: [],
              hostError: null,
              localRemoteAccess: false,
              skillFolders: [],
              appVersion: "1.5.0",
              protocolVersion: 3,
            }}
            onOpenDrawer={() => {}}
            onSaved={() => {}}
          />,
        )
        await flush()
      })

      expect(harness.container.querySelector('[data-settings="voice"]')).not.toBeNull()
    } finally {
      await act(async () => {
        root.unmount()
        await flush()
      })
    }
  })
})
