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

    getAttributeNames(): string[] {
      return [...this.attributes.keys()]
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
  const requestAnimationFrame = (cb: FrameRequestCallback) =>
    Number(
      setTimeout(() => {
        cb(0)
      }, 0),
    )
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
    innerWidth: 390,
    screen: { width: 390, height: 844 },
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
    setTimeout,
    clearTimeout,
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
  editBotMessage: vi.fn(),
  queueBotMessage: vi.fn(),
  steerQueuedBotMessage: vi.fn(),
  unqueueBotMessage: vi.fn(),
  clearBot: vi.fn(),
  sendToBot: vi.fn(),
  stopBot: vi.fn(),
  subscribeBot: vi.fn(),
  listBots: vi.fn(),
  botProviders: vi.fn(),
  checkBotProviders: vi.fn(),
  deleteBot: vi.fn(),
  setBotProviderEnabled: vi.fn(),
  peerBots: vi.fn(() => Promise.resolve([])),
}))

vi.mock("@/bots/tasks-dialog", () => ({
  TasksDialog: ({ open }: { open: boolean }) => (open ? <div data-mock-tasks-open="" /> : null),
}))

vi.mock("@/bots/screen-dialog", () => ({
  ScreenDialog: ({ open }: { open: boolean }) => (open ? <div data-mock-screen-open="" /> : null),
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

vi.mock("@/bots/bot-dialog", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/bots/bot-dialog")>()),
  BotForm: () => <div data-mock-bot-form="" />,
}))

vi.mock("@/components/application/agent-thinking/agent-thinking", () => ({ AgentThinking: () => null }))

import { chatsStore } from "@/bots/chat-store"
import { getBotDraftFiles, setBotDraft, setBotDraftFiles } from "@/bots/drafts"
import { createAttachment } from "@/components/ai-elements/prompt-attachments"
import {
  botHistory,
  botProviders,
  editBotMessage,
  peerBots,
  queueBotMessage,
  clearBot,
  sendToBot,
  steerQueuedBotMessage,
  subscribeBot,
  unqueueBotMessage,
  type Bot,
} from "@/bots/ipc"
import { botDeletionStore, botEditorStore, botSidebarStore, botsStore, shownBotStore } from "@/bots/store"
import { voiceCallStore } from "@/bots/voice-store"
import { placesStore } from "@/state/places"

import { MobileBotView } from "./mobile-bot-view"
import { resumeGraceStore } from "./mobile-reconnect"

const TEST_BOT: Bot = {
  id: 1,
  spec: {
    name: "Ops Assistant",
    avatar: { shape: "circle", color: "#f59e0b" },
    provider: "anthropic",
    model: null,
    effort: null,
    soul: "",
    instructions: "",
    extra_args: "",
  },
}

async function flush() {
  for (let i = 0; i < 6; i += 1) await Promise.resolve()
}

describe("MobileBotView header actions menu", () => {
  beforeEach(() => {
    vi.clearAllMocks()
    chatsStore.set(new Map())
    botEditorStore.set(null)
    botDeletionStore.set(null)
    botSidebarStore.set(false)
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
              { id: "anthropic", label: "Claude", status: { state: "ready" }, imageGeneration: false },
            ],
            error: null,
            providersError: null,
          },
        ],
      ]),
    )
    shownBotStore.set({ place: "host", bot: TEST_BOT.id })
    vi.mocked(botHistory).mockResolvedValue({
      messages: [
        { role: "user", parts: [{ type: "text", text: "Ship the release notes" }], sentAtMs: 1 },
        { role: "assistant", parts: [{ type: "text", text: "Drafted and posted them." }], sentAtMs: 2 },
        {
          role: "system",
          parts: [{ type: "text", text: "Ready for review" }],
          sentAtMs: 3,
          kind: "bot-message",
          peer: { place: "host", botId: 2, name: "Scout", avatar: { shape: "star", color: "#22c55e" } },
        },
      ],
      replying: null,
      queue: [],
      side: [],
    })
    vi.mocked(clearBot).mockResolvedValue(undefined)
    vi.mocked(botProviders).mockResolvedValue([
      { id: "anthropic", label: "Claude", status: { state: "ready" }, imageGeneration: false },
    ])
  })

  afterAll(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0))
    vi.unstubAllGlobals()
  })

  it("puts a disabled Voice Mode button directly left of Send until a Gemini key is set", async () => {
    const root = createRoot(harness.container as unknown as HTMLElement)
    try {
      await act(async () => {
        root.render(<MobileBotView onOpenDrawer={() => {}} />)
        await flush()
      })
      const voice = harness.container.querySelector("[data-voice-mode]")
      expect(voice?.getAttribute("data-voice-mode")).toBe("unavailable")
      expect(voice?.getAttribute("aria-disabled")).toBe("true")
      expect((voice?.nextSibling as Element | null)?.getAttribute("aria-label")).toBe("Send message")
    } finally {
      act(() => {
        root.unmount()
      })
    }
  })

  it("moves the Voice Mode controls inside the haloed composer pill while a call runs", async () => {
    voiceCallStore.set({
      place: "host",
      bot: TEST_BOT.id,
      phase: "live",
      micMuted: true,
      agentMuted: false,
      speaking: false,
      micLevel: 0,
      agentLevel: 0,
      heard: "",
      said: "",
      saidAfter: 0,
      fresh: true,
      sent: false,
      ownerLast: false,
      tool: null,
      error: null,
    })
    vi.stubGlobal("requestAnimationFrame", () => 0)
    vi.stubGlobal("cancelAnimationFrame", () => undefined)
    const root = createRoot(harness.container as unknown as HTMLElement)
    try {
      await act(async () => {
        root.render(<MobileBotView onOpenDrawer={() => {}} />)
        await flush()
      })
      const pill = harness.container.querySelector('[data-slot="prompt-input"]')
      expect(harness.container.querySelector('[data-voice-halo="active"]')?.contains(pill ?? null)).toBe(true)
      expect(pill?.getAttribute("class")).toContain("bg-transparent")
      expect(harness.container.querySelector("[data-voice-bar]")).toBeNull()
      expect(harness.container.querySelector("[data-voice-mode]")).toBeNull()
      expect(harness.container.querySelector('[aria-label="Send message"]')).toBeNull()
      for (const control of ["[data-voice-mic]", "[data-voice-speaker]", "[data-voice-end]", '[data-voice-status="live"]']) {
        expect(pill?.querySelector(control)).not.toBeNull()
      }
      expect(pill?.querySelector("[data-voice-mic]")?.getAttribute("aria-pressed")).toBe("true")
      expect(pill?.textContent).toContain("Microphone muted")
    } finally {
      act(() => {
        root.unmount()
      })
      voiceCallStore.set(null)
    }
  })

  it("shows the ACP chat with its history and composer and wires every header action", async () => {
    const root = createRoot(harness.container as unknown as HTMLElement)
    try {
      await act(async () => {
        root.render(<MobileBotView onOpenDrawer={() => {}} />)
        await flush()
      })

      expect(harness.container.querySelector("[data-bot-terminal]")).toBeNull()
      expect(harness.container.querySelector('[data-slot="mobile-composer"]')).not.toBeNull()
      expect(harness.container.querySelector("[data-composer-toggle]")).toBeNull()
      expect(harness.container.textContent).toContain("Ship the release notes")
      expect(harness.container.textContent).toContain("Message from Scout")
      expect(harness.container.querySelector('[data-chat-notice="bot-message"]')).not.toBeNull()

      const trigger = harness.container.querySelector("[data-bot-actions-trigger]")
      expect(trigger?.getAttribute("aria-expanded")).toBe("false")
      act(() => {
        trigger?.click()
      })
      expect(botSidebarStore.get()).toBe(true)
      expect(harness.container.querySelector("[data-bot-actions-trigger]")?.getAttribute("aria-expanded")).toBe("true")
      expect(harness.doc.querySelector("[data-bot-sidebar-sheet]")).not.toBeNull()
      expect([...harness.doc.querySelectorAll("[data-bot-sidebar-section]")].map((section) => section.getAttribute("data-bot-sidebar-section"))).toEqual([
        "edit",
        "browser",
        "actions",
      ])
      expect(harness.doc.querySelector("[data-mock-bot-form]")).not.toBeNull()
      expect([...harness.doc.querySelectorAll("[data-bot-action]")].map((item) => item.getAttribute("data-bot-action"))).toEqual([
        "scheduled-tasks",
        "clear-session",
        "delete-bot",
      ])

      act(() => {
        harness.doc.querySelector('[data-bot-action="scheduled-tasks"]')?.click()
      })
      expect(harness.container.querySelector("[data-mock-tasks-open]")).not.toBeNull()

      act(() => {
        harness.doc.querySelector('[aria-label="Open agent browser"]')?.click()
      })
      expect(harness.container.querySelector("[data-mock-screen-open]")).not.toBeNull()

      act(() => {
        harness.doc.querySelector('[data-bot-action="clear-session"]')?.click()
      })
      expect(clearBot).toHaveBeenCalledWith("host", TEST_BOT.id)

      act(() => {
        harness.doc.querySelector('[data-bot-action="delete-bot"]')?.click()
      })
      expect(botDeletionStore.get()).toEqual({ place: "host", bot: TEST_BOT })
      expect(botEditorStore.get()).toBeNull()
    } finally {
      await act(async () => {
        root.unmount()
        await flush()
      })
    }
  })

  it("copies and edits only the owner's messages and resends the saved edit after a rewind", async () => {
    vi.mocked(botHistory).mockResolvedValue({
      messages: [
        { id: 11, role: "user", parts: [{ type: "text", text: "Ship the release notes" }], sentAtMs: 1 },
        { id: 12, role: "assistant", parts: [{ type: "text", text: "Drafted and posted them." }], sentAtMs: 2 },
      ],
      replying: null,
      queue: [],
      side: [],
    })
    vi.mocked(editBotMessage).mockResolvedValue(undefined)
    const root = createRoot(harness.container as unknown as HTMLElement)
    try {
      await act(async () => {
        root.render(<MobileBotView onOpenDrawer={() => {}} />)
        await flush()
      })

      expect(harness.container.querySelectorAll('[aria-label="Copy message"]')).toHaveLength(1)
      expect(harness.container.querySelectorAll('[aria-label="Edit message"]')).toHaveLength(1)
      expect(harness.container.querySelectorAll("[data-message-actions]")).toHaveLength(2)

      act(() => {
        harness.container.querySelector('[aria-label="Edit message"]')?.click()
      })
      expect(harness.container.querySelector("[data-message-editor]")).not.toBeNull()
      expect(harness.container.querySelector('[aria-label="Edit message"]')?.tagName).toBe("TEXTAREA")
      expect(harness.container.textContent).toContain("Saving rewinds the chat to this message")

      await act(async () => {
        harness.container.querySelector("[data-message-save]")?.click()
        await flush()
      })
      expect(editBotMessage).toHaveBeenCalledWith("host", TEST_BOT.id, 11, "Ship the release notes", expect.any(Function))
      expect(harness.container.querySelector("[data-message-editor]")).toBeNull()
    } finally {
      await act(async () => {
        root.unmount()
        await flush()
      })
    }
  })

  it("shows side replies and the answering state while the agent works, and never offers to edit a side question", async () => {
    botsStore.set(
      new Map([
        [
          "host",
          {
            bots: [{ bot: TEST_BOT, replying: true }],
            providers: [{ id: "anthropic", label: "Claude", status: { state: "ready" }, imageGeneration: false }],
            error: null,
            providersError: null,
          },
        ],
      ]),
    )
    vi.mocked(subscribeBot).mockResolvedValue(true)
    vi.mocked(botHistory).mockResolvedValue({
      messages: [
        { id: 11, role: "user", parts: [{ type: "text", text: "Ship the release notes" }], sentAtMs: 1 },
        { id: 12, role: "user", parts: [{ type: "text", text: "Is the changelog in?" }], sentAtMs: 2, side: true },
        { id: 13, role: "assistant", parts: [{ type: "text", text: "Yes, it is drafted." }], sentAtMs: 3, side: true },
      ],
      replying: [{ type: "text", text: "Posting the notes" }],
      queue: [{ id: 5, text: "Then tag the release", attachments: [], queuedAtMs: 4 }],
      side: [{ id: 6, text: "Who reviews it?", attachments: [], queuedAtMs: 5 }],
    })
    const root = createRoot(harness.container as unknown as HTMLElement)
    try {
      await act(async () => {
        root.render(<MobileBotView onOpenDrawer={() => {}} />)
        await flush()
      })

      expect(harness.container.textContent).toContain("Replied while working")
      expect(harness.container.textContent).toContain("Yes, it is drafted.")
      expect(harness.container.querySelector("[data-side-replying]")?.textContent).toContain("Who reviews it?")
      expect(harness.container.querySelector("[data-chat-queue]")?.textContent).toContain("Then tag the release")
      const edits = [...harness.container.querySelectorAll('[aria-label="Edit message"]')]
      expect(edits).toHaveLength(2)
      expect(edits.filter((button) => button.disabled)).toHaveLength(1)
    } finally {
      await act(async () => {
        root.unmount()
        await flush()
      })
    }
  })

  it("renders only a bounded window of a long conversation", async () => {
    vi.mocked(botHistory).mockResolvedValue({
      messages: Array.from({ length: 200 }, (_, index) => ({
        role: index % 2 === 0 ? ("user" as const) : ("assistant" as const),
        parts: [{ type: "text" as const, text: `Message number ${String(index)}` }],
        sentAtMs: index + 1,
      })),
      replying: null,
      queue: [],
      side: [],
    })
    const root = createRoot(harness.container as unknown as HTMLElement)
    try {
      await act(async () => {
        root.render(<MobileBotView onOpenDrawer={() => {}} />)
        await flush()
      })

      const rendered = harness.container.querySelectorAll("[data-index]").length
      expect(rendered).toBeGreaterThan(0)
      expect(rendered).toBeLessThan(25)
    } finally {
      await act(async () => {
        root.unmount()
        await flush()
      })
    }
  })

  it("starts tool calls collapsed, expands them on click and keeps them open across a remount", async () => {
    vi.mocked(botHistory).mockResolvedValue({
      messages: [
        {
          role: "assistant",
          parts: [
            {
              type: "tool",
              call: 1,
              action: { name: "prompt_agent", agent: 4, text: "run the unit tests" },
              outcome: { type: "text", text: "queued behind the build" },
            },
            { type: "text", text: "Now searching the docs." },
            {
              type: "tool",
              call: 2,
              action: { name: "tool_call", tool: "web_search_exa", input: JSON.stringify({ query: "boardui" }) },
              outcome: { type: "text", text: "Title: Task list\nURL: https://www.boardui.com/components/task-list" },
            },
          ],
          sentAtMs: 1,
        },
      ],
      replying: null,
      queue: [],
      side: [],
    })
    const render = async (root: ReturnType<typeof createRoot>) => {
      await act(async () => {
        root.render(<MobileBotView onOpenDrawer={() => {}} />)
        await flush()
      })
    }
    const headerOf = (index: number) => harness.container.querySelectorAll("[data-tool]")[index]?.querySelector("button")
    const first = createRoot(harness.container as unknown as HTMLElement)
    let second: ReturnType<typeof createRoot> | null = null
    try {
      await render(first)

      expect(headerOf(0)?.getAttribute("aria-expanded")).toBe("false")
      expect(headerOf(1)?.getAttribute("aria-expanded")).toBe("false")
      expect(harness.container.textContent).toContain("Prompted worker 4")
      expect(harness.container.textContent).not.toContain("Sources")
      expect(harness.container.querySelector("[data-tool-details]")).toBeNull()

      await act(async () => {
        headerOf(0)?.click()
        headerOf(1)?.click()
        await flush()
      })

      expect(headerOf(0)?.getAttribute("aria-expanded")).toBe("true")
      expect(headerOf(1)?.getAttribute("aria-expanded")).toBe("true")
      const details = harness.container.querySelectorAll("[data-tool-details]")
      expect(details).toHaveLength(2)
      expect(details[0]?.textContent).toContain("run the unit tests")
      expect(details[0]?.textContent).toContain("queued behind the build")
      expect(details[1]?.textContent).toContain("boardui")
      expect(harness.container.textContent).toContain("Sources")

      await act(async () => {
        first.unmount()
        await flush()
      })
      second = createRoot(harness.container as unknown as HTMLElement)
      await render(second)

      expect(headerOf(0)?.getAttribute("aria-expanded")).toBe("true")
      expect(harness.container.querySelectorAll("[data-tool-details]")).toHaveLength(2)

      await act(async () => {
        headerOf(0)?.click()
        headerOf(1)?.click()
        await flush()
      })

      expect(headerOf(0)?.getAttribute("aria-expanded")).toBe("false")
      expect(harness.container.querySelector("[data-tool-details]")).toBeNull()
      expect(harness.container.textContent).not.toContain("Sources")
    } finally {
      await act(async () => {
        if (second === null) first.unmount()
        else second.unmount()
        await flush()
      })
    }
  })

  it("stacks consecutive calls into one collapsed row that opens in place and stays open across a remount", async () => {
    vi.mocked(botHistory).mockResolvedValue({
      messages: [
        {
          role: "assistant",
          parts: [
            { type: "reasoning", text: "Plan the check\nthen run it" },
            {
              type: "tool",
              call: 11,
              action: { name: "prompt_agent", agent: 4, text: "run the unit tests" },
              outcome: { type: "text", text: "queued behind the build" },
            },
            { type: "tool", call: 12, action: { name: "wait_agent", agent: 4, seconds: 5 }, outcome: { type: "failed", reason: "worker is gone" } },
            { type: "text", text: "All done." },
          ],
          sentAtMs: 1,
        },
      ],
      replying: null,
      queue: [],
      side: [],
    })
    const render = async (root: ReturnType<typeof createRoot>) => {
      await act(async () => {
        root.render(<MobileBotView onOpenDrawer={() => {}} />)
        await flush()
      })
    }
    const trigger = () => harness.container.querySelector("[data-tool-stack]")?.querySelector("button")
    const rowButton = (selector: string, index: number) => harness.container.querySelectorAll(selector)[index]?.querySelector("button")
    const first = createRoot(harness.container as unknown as HTMLElement)
    let second: ReturnType<typeof createRoot> | null = null
    try {
      await render(first)

      expect(trigger()?.getAttribute("aria-expanded")).toBe("false")
      expect(harness.container.textContent).toContain("Thought · 2 tools")
      expect(harness.container.textContent).toContain("1 failed")
      expect(harness.container.querySelector("[data-tool]")).toBeNull()
      expect(harness.container.querySelector("[data-tool-stack-list]")).toBeNull()

      await act(async () => {
        trigger()?.click()
        await flush()
      })

      expect(trigger()?.getAttribute("aria-expanded")).toBe("true")
      expect(harness.container.querySelector("[data-tool-stack-list]")).not.toBeNull()
      expect(harness.container.querySelectorAll("[data-tool]")).toHaveLength(2)
      expect(harness.container.querySelector("[data-tool-details]")).toBeNull()
      expect(harness.container.textContent).toContain("Plan the check")
      expect(harness.container.textContent).not.toContain("then run it")

      await act(async () => {
        rowButton("[data-tool]", 0)?.click()
        rowButton("[data-part]", 0)?.click()
        await flush()
      })

      expect(harness.container.querySelectorAll("[data-tool-details]")).toHaveLength(1)
      expect(harness.container.querySelector("[data-tool-details]")?.textContent).toContain("run the unit tests")
      expect(harness.container.textContent).toContain("then run it")

      await act(async () => {
        first.unmount()
        await flush()
      })
      second = createRoot(harness.container as unknown as HTMLElement)
      await render(second)

      expect(trigger()?.getAttribute("aria-expanded")).toBe("true")
      expect(harness.container.querySelectorAll("[data-tool]")).toHaveLength(2)
      expect(harness.container.querySelectorAll("[data-tool-details]")).toHaveLength(1)
      expect(harness.container.textContent).toContain("then run it")

      await act(async () => {
        rowButton("[data-tool]", 0)?.click()
        rowButton("[data-part]", 0)?.click()
        trigger()?.click()
        await flush()
      })

      expect(trigger()?.getAttribute("aria-expanded")).toBe("false")
      expect(harness.container.querySelector("[data-tool-stack-list]")).toBeNull()
    } finally {
      await act(async () => {
        if (second === null) first.unmount()
        else second.unmount()
        await flush()
      })
    }
  })

  it("queues from the send button and manages queued messages while the agent replies", async () => {
    vi.mocked(botHistory).mockResolvedValue({
      messages: [{ role: "user", parts: [{ type: "text", text: "Ship the release notes" }], sentAtMs: 1 }],
      replying: [],
      queue: [{ id: 9, text: "Then tag the release", attachments: [], queuedAtMs: 2 }],
      side: [],
    })
    vi.mocked(subscribeBot).mockResolvedValue(true)
    vi.mocked(queueBotMessage).mockResolvedValue(undefined)
    vi.mocked(steerQueuedBotMessage).mockResolvedValue(undefined)
    vi.mocked(unqueueBotMessage).mockResolvedValue(undefined)
    setBotDraft("host", TEST_BOT.id, "Use the staging notes instead")
    const root = createRoot(harness.container as unknown as HTMLElement)
    try {
      await act(async () => {
        root.render(<MobileBotView onOpenDrawer={() => {}} />)
        await flush()
      })

      expect(peerBots).toHaveBeenCalledWith("host")
      expect(harness.container.querySelector('[data-queued-message="9"]')).not.toBeNull()
      expect(harness.container.textContent).toContain("Then tag the release")
      expect(harness.container.querySelector("[data-composer-queue]")).toBeNull()
      expect(harness.container.querySelector("[data-composer-steer]")).toBeNull()
      expect(harness.container.querySelector("[data-composer-stop]")).toBeNull()
      expect(harness.container.querySelector("[data-composer-send]")).not.toBeNull()

      await act(async () => {
        harness.container.querySelector("[data-queued-steer]")?.click()
        await flush()
      })
      expect(steerQueuedBotMessage).toHaveBeenCalledWith("host", TEST_BOT.id, 9)

      await act(async () => {
        harness.container.querySelector("[data-queued-remove]")?.click()
        await flush()
      })
      expect(unqueueBotMessage).toHaveBeenCalledWith("host", TEST_BOT.id, 9)

      await act(async () => {
        harness.container.querySelector("form")?.dispatchEvent({ type: "submit", bubbles: true })
        await flush()
      })
      expect(queueBotMessage).toHaveBeenCalledWith(
        "host",
        TEST_BOT.id,
        { text: "Use the staging notes instead", images: [], videos: [], files: [] },
        false,
      )
    } finally {
      await act(async () => {
        root.unmount()
        await flush()
      })
      setBotDraft("host", TEST_BOT.id, "")
    }
  })

  it("keeps a message sent during the resume grace and delivers it once the Host is back", async () => {
    vi.mocked(botHistory).mockResolvedValue({ messages: [], replying: null, queue: [], side: [] })
    let reconnected: () => void = () => {}
    vi.mocked(sendToBot).mockImplementation(
      () =>
        new Promise<void>((resolve) => {
          reconnected = resolve
        }),
    )
    const connected = placesStore.get().places
    setBotDraft("host", TEST_BOT.id, "Ship the release notes")
    const root = createRoot(harness.container as unknown as HTMLElement)
    const composer = () => harness.container.querySelector("textarea") as unknown as { disabled: boolean } | null
    try {
      await act(async () => {
        root.render(<MobileBotView onOpenDrawer={() => {}} />)
        await flush()
      })
      await act(async () => {
        resumeGraceStore.set(new Map([["host", { kind: "connected", daemonVersion: "1.4.0", display: true }]]))
        placesStore.set({
          ...placesStore.get(),
          places: connected.map((snapshot) => ({ ...snapshot, status: { kind: "connecting" as const } })),
        })
        await flush()
      })
      expect(harness.container.querySelector("[data-mobile-offline-banner]")).toBeNull()
      expect(composer()?.disabled).toBe(false)

      await act(async () => {
        harness.container.querySelector("form")?.dispatchEvent({ type: "submit", bubbles: true })
        await flush()
      })
      expect(vi.mocked(sendToBot).mock.calls.map((call) => call[2].text)).toEqual(["Ship the release notes"])
      expect(harness.container.textContent).toContain("Ship the release notes")

      await act(async () => {
        placesStore.set({ ...placesStore.get(), places: connected })
        reconnected()
        await flush()
      })
      expect(harness.container.textContent).toContain("Ship the release notes")
      expect(harness.container.textContent).not.toContain("Could not send")
    } finally {
      resumeGraceStore.set(new Map())
      await act(async () => {
        root.unmount()
        await flush()
      })
      setBotDraft("host", TEST_BOT.id, "")
    }
  })

  it("keeps the attached image when the agent view is left and opened again, and revokes it only when removed", async () => {
    vi.mocked(subscribeBot).mockResolvedValue(true)
    const revoke = vi.spyOn(URL, "revokeObjectURL")
    const attachment = createAttachment(new File(["png"], "shot.png", { type: "image/png" }))
    setBotDraftFiles("host", TEST_BOT.id, [attachment])
    const tiles = () => harness.container.querySelectorAll('[data-attachment-kind="image"]')
    const mount = async () => {
      const root = createRoot(harness.container as unknown as HTMLElement)
      await act(async () => {
        root.render(<MobileBotView onOpenDrawer={() => {}} />)
        await flush()
      })
      return root
    }
    const unmount = async (root: ReturnType<typeof createRoot>) => {
      await act(async () => {
        root.unmount()
        await flush()
      })
    }
    try {
      const first = await mount()
      expect(tiles()).toHaveLength(1)
      await unmount(first)
      expect(revoke).not.toHaveBeenCalled()
      expect(getBotDraftFiles("host", TEST_BOT.id)).toEqual([attachment])

      const second = await mount()
      expect(tiles()).toHaveLength(1)
      expect(harness.container.querySelector("img")?.getAttribute("src")).toBe(attachment.url)
      await act(async () => {
        harness.container.querySelector("[data-remove-attachment]")?.click()
        await flush()
      })
      expect(getBotDraftFiles("host", TEST_BOT.id)).toEqual([])
      expect(revoke).toHaveBeenCalledWith(attachment.url)
      await unmount(second)
    } finally {
      setBotDraftFiles("host", TEST_BOT.id, [])
      revoke.mockRestore()
    }
  })
})
