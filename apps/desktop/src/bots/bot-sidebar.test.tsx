import { act } from "react"
import { createRoot } from "react-dom/client"
import { renderToStaticMarkup } from "react-dom/server"
import { afterAll, describe, expect, it, vi } from "vitest"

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
      return this.attributes.get(name) ?? null
    }

    removeAttribute(name: string) {
      this.attributes.delete(name)
      if (name === "disabled") this.disabled = false
    }

    hasAttribute(name: string): boolean {
      return this.attributes.has(name)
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
      this.dispatchEvent({ type: "click", bubbles: true, button: 0, detail: 1 })
    }

    focus() {
      this.ownerDocument.activeElement = this
    }

    blur() {
      if (this.ownerDocument.activeElement === this) this.ownerDocument.activeElement = this.ownerDocument.body
    }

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
    innerWidth: 390,
    screen: { width: 390, height: 844 },
    document: doc,
    location: { search: "" },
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

import type { Bot, Provider } from "./ipc"
import { BotSidebarPanel, BotSidebarToggle } from "./bot-sidebar"
import { botMenuActions } from "./bot-row"
import { botSidebarStore, shownBotStore } from "./store"
import { viewStore } from "@/state/view"

const noop = () => {}

const BOT: Bot = {
  id: 4,
  spec: {
    name: "ReleaseBot",
    avatar: { shape: "star", color: "#2f7d6b" },
    provider: "demo",
    model: null,
    effort: null,
    soul: "Direct and calm.",
    instructions: "",
    workspace: null,
    extra_args: "",
  },
}

const PROVIDERS: readonly Provider[] = [{ id: "demo", label: "Demo Provider", status: { state: "ready" }, imageGeneration: false }]

function handlers() {
  return { onOpenTasks: vi.fn(), onOpenScreen: vi.fn(), onClearSession: vi.fn(), onDeleteBot: vi.fn() }
}

afterAll(async () => {
  await new Promise((resolve) => setTimeout(resolve, 0))
  vi.unstubAllGlobals()
})

describe("BotSidebarToggle", () => {
  it("replaces the Actions menu with a single accessible panel toggle", () => {
    const closed = renderToStaticMarkup(<BotSidebarToggle open={false} onToggle={noop} />)
    expect(closed).toContain('data-bot-actions-trigger=""')
    expect(closed).toContain('aria-label="Agent panel"')
    expect(closed).toContain('aria-expanded="false"')
    expect(closed).not.toContain("Actions")
    expect(closed).not.toContain('aria-haspopup="menu"')

    expect(renderToStaticMarkup(<BotSidebarToggle open onToggle={noop} />)).toContain('aria-expanded="true"')
  })
})

describe("BotSidebarPanel", () => {
  it("stacks agent editing, the browser and the actions with Delete agent last", () => {
    const html = renderToStaticMarkup(
      <BotSidebarPanel bot={BOT} canBrowse handlers={handlers()} place="host" providers={PROVIDERS} providersError={null} onClose={noop} />,
    )

    const order = ["edit", "browser", "actions"].map((id) => html.indexOf(`data-bot-sidebar-section="${id}"`))
    expect(order.every((index) => index >= 0)).toBe(true)
    expect([...order].sort((a, b) => a - b)).toEqual(order)
    for (const field of ["Name", "Provider", "Manage providers", "Project folder", "Soul", "Additional parameters", "Custom avatar color"]) {
      expect(html).toContain(field)
    }
    expect(html).toContain(">Save<")
    expect(html).not.toContain("Cancel")
    expect(html).toContain('aria-label="Open agent browser"')
    expect(html).toContain("Open full screen")
    expect(html).toContain('data-bot-action="scheduled-tasks"')
    expect(html).toContain('data-bot-action="clear-session"')
    expect(html).toContain("Fresh session after this reply with no earlier chat, workers kept")
    expect(html.indexOf('data-bot-action="delete-bot"')).toBeGreaterThan(html.indexOf('data-bot-action="clear-session"'))
    for (const absent of ["Voice", "Language", "Emotion", "Edit agent\u003c/span", "View screen"]) expect(html).not.toContain(absent)
  })

  it("keeps Save disabled until the agent changes", () => {
    const html = renderToStaticMarkup(
      <BotSidebarPanel bot={BOT} canBrowse handlers={handlers()} place="host" providers={PROVIDERS} providersError={null} onClose={noop} />,
    )
    const save = html.split("<button").find((tag) => tag.includes(">Save<"))
    expect(save).toBeDefined()
    expect(save).toMatch(/\sdisabled=""/)
  })

  it("shows why providers could not load instead of loading forever", () => {
    const html = renderToStaticMarkup(
      <BotSidebarPanel bot={BOT} canBrowse handlers={handlers()} place="host" providers={null} providersError="daemon unreachable" onClose={noop} />,
    )
    expect(html).toContain('role="alert"')
    expect(html).toContain("daemon unreachable")
    expect(html).not.toContain("Loading…")
  })

  it("waits for providers before showing the form", () => {
    const html = renderToStaticMarkup(
      <BotSidebarPanel bot={BOT} canBrowse={false} handlers={handlers()} place="host" providers={null} providersError={null} onClose={noop} />,
    )
    expect(html).toContain("Loading…")
    expect(html).not.toContain('name="extra_args"')
  })

  it("runs each action, opens the full screen browser, asks to delete and closes", () => {
    const spies = handlers()
    const onClose = vi.fn()
    const root = createRoot(harness.container as unknown as HTMLElement)
    act(() => {
      root.render(<BotSidebarPanel bot={BOT} canBrowse={false} handlers={spies} place="host" providers={null} providersError={null} onClose={onClose} />)
    })

    const click = (selector: string) => {
      const target = harness.container.querySelector(selector)
      expect(target).not.toBeNull()
      act(() => {
        target?.click()
      })
    }
    click('[data-bot-action="scheduled-tasks"]')
    expect(spies.onOpenTasks).toHaveBeenCalledTimes(1)
    click('[data-bot-action="clear-session"]')
    expect(spies.onClearSession).toHaveBeenCalledTimes(1)
    click('[aria-label="Open agent browser"]')
    expect(spies.onOpenScreen).toHaveBeenCalledTimes(1)
    const fullScreen = [...harness.container.querySelectorAll("button")].find((button) => button.textContent === "Open full screen")
    act(() => {
      fullScreen?.click()
    })
    expect(spies.onOpenScreen).toHaveBeenCalledTimes(2)
    click('[data-bot-action="delete-bot"]')
    expect(spies.onDeleteBot).toHaveBeenCalledTimes(1)
    click('[aria-label="Close agent panel"]')
    expect(onClose).toHaveBeenCalledTimes(1)

    act(() => {
      root.unmount()
    })
  })
})

describe("Edit agent", () => {
  it("shows the agent and opens its panel instead of a modal", () => {
    botSidebarStore.set(false)
    botMenuActions("host", BOT, false)
      .find((action) => action.id === "edit")
      ?.run()
    expect(shownBotStore.get()).toEqual({ place: "host", bot: BOT.id })
    expect(viewStore.get()).toBe("bots")
    expect(botSidebarStore.get()).toBe(true)
    botSidebarStore.set(false)
  })
})
