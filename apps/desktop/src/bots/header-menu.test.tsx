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

import { DropdownMenu } from "@/components/ui/dropdown-menu"

import { BotHeaderActions } from "./bot-view"
import { BotChat } from "./chat"
import { BotHeaderMenu, BotHeaderMenuItems } from "./header-menu"
import type { Bot, Effort } from "./ipc"

const noop = () => {}

const TEST_BOT: Bot = {
  id: 1,
  spec: {
    name: "Ops Assistant",
    avatar: { shape: "circle", color: "amber" },
    provider: "demo",
    model: "model-a",
    effort: "medium",
    soul: "",
    instructions: "",
  },
}

const TEST_EFFORTS: readonly Effort[] = [
  { id: "low", name: "Low" },
  { id: "medium", name: "Medium" },
  { id: "high", name: "High" },
]

describe("BotHeaderMenu", () => {
  afterAll(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0))
    vi.unstubAllGlobals()
  })

  it("removes loose header action buttons and renders a single accessible menu trigger", () => {
    const actionsHtml = renderToStaticMarkup(
      <BotHeaderActions
        onDeleteBot={noop}
        onEditBot={noop}
        onOpenConnectMcps={noop}
        onOpenScreen={noop}
        onOpenTasks={noop}
      />,
    )

    expect(actionsHtml).toContain('data-bot-actions-trigger=""')
    expect(actionsHtml).toContain('aria-label="Bot actions"')
    expect(actionsHtml).toContain('aria-expanded="false"')
    expect(actionsHtml).toContain('aria-haspopup="menu"')
    expect(actionsHtml).toContain('aria-label="View screen"')
    expect(actionsHtml).not.toContain("data-connect-mcps")
    expect(actionsHtml).not.toContain("data-automated-tasks")
    expect(actionsHtml).not.toContain("Connect MCPs")
    expect(actionsHtml).not.toContain("Scheduled tasks")
    expect(actionsHtml).not.toContain("Automated tasks")
    expect(actionsHtml).not.toContain('aria-label="Edit bot"')
    expect(actionsHtml).not.toContain('aria-label="Delete bot"')

    const chatHtml = renderToStaticMarkup(
      <BotChat
        actions={
          <BotHeaderActions
            onDeleteBot={noop}
            onEditBot={noop}
            onOpenConnectMcps={noop}
            onOpenScreen={noop}
            onOpenTasks={noop}
          />
        }
        bot={TEST_BOT}
        efforts={TEST_EFFORTS}
        history={[]}
        place="local"
        replying={null}
        savingEffort={false}
        subtitle="Demo · model-a · Medium"
        onEffortChange={noop}
      />,
    )

    expect(chatHtml).toContain("Ops Assistant")
    expect(chatHtml).toContain("Demo · model-a · Medium")
    expect(chatHtml).toContain('data-bot-actions-trigger=""')
    expect(chatHtml).not.toContain("data-connect-mcps")
    expect(chatHtml).not.toContain("data-automated-tasks")
  })

  it("exposes Connect MCPs, Scheduled tasks, Edit bot, and destructive Delete bot when open", () => {
    const html = renderToStaticMarkup(
      <DropdownMenu open>
        <BotHeaderMenuItems
          onDeleteBot={noop}
          onEditBot={noop}
          onOpenConnectMcps={noop}
          onOpenTasks={noop}
        />
      </DropdownMenu>,
    )

    expect(html).toContain("Bot actions")
    expect(html).toContain('data-bot-action="connect-mcps"')
    expect(html).toContain("Connect MCPs")
    expect(html).toContain('data-bot-action="scheduled-tasks"')
    expect(html).toContain("Scheduled tasks")
    expect(html).not.toContain('data-bot-action="view-screen"')
    expect(html).not.toContain('data-bot-action="refresh-session"')
    expect(html).toContain('data-bot-action="edit-bot"')
    expect(html).toContain("Edit bot")
    expect(html).toContain('data-bot-action="delete-bot"')
    expect(html).toContain("Delete bot")
    expect(html).toContain('data-variant="destructive"')
    expect(html).toContain("data-[variant=destructive]:text-destructive")
  })

  it("opens on trigger click, closes cleanly on item select, and invokes each action handler", () => {
    const onOpenConnectMcps = vi.fn()
    const onOpenTasks = vi.fn()
    const onEditBot = vi.fn()
    const onRefreshSession = vi.fn()
    const onDeleteBot = vi.fn()

    const cases: Array<{ action: string; spy: ReturnType<typeof vi.fn> }> = [
      { action: "connect-mcps", spy: onOpenConnectMcps },
      { action: "scheduled-tasks", spy: onOpenTasks },
      { action: "edit-bot", spy: onEditBot },
      { action: "refresh-session", spy: onRefreshSession },
      { action: "delete-bot", spy: onDeleteBot },
    ]

    const root = createRoot(harness.container as unknown as HTMLElement)
    act(() => {
      root.render(
        <BotHeaderMenu
          onDeleteBot={onDeleteBot}
          onEditBot={onEditBot}
          onOpenConnectMcps={onOpenConnectMcps}
          onOpenTasks={onOpenTasks}
          onRefreshSession={onRefreshSession}
        />,
      )
    })

    for (const entry of cases) {
      const closedTrigger = harness.container.querySelector("[data-bot-actions-trigger]")
      expect(closedTrigger).not.toBeNull()
      expect(closedTrigger?.getAttribute("aria-expanded")).toBe("false")

      act(() => {
        closedTrigger?.click()
      })

      const openTrigger = harness.container.querySelector("[data-bot-actions-trigger]")
      expect(openTrigger?.getAttribute("aria-expanded")).toBe("true")
      const menu = harness.doc.querySelector("[data-bot-actions-menu]")
      expect(menu).not.toBeNull()

      const item = harness.doc.querySelector(`[data-bot-action="${entry.action}"]`)
      expect(item).not.toBeNull()

      act(() => {
        item?.click()
      })

      expect(entry.spy).toHaveBeenCalledTimes(1)
      expect(harness.container.querySelector("[data-bot-actions-trigger]")?.getAttribute("aria-expanded")).toBe("false")
    }

    act(() => {
      root.unmount()
    })
  })

  it("includes View screen in mobile mode when onOpenScreen is provided and respects disabled", () => {
    const html = renderToStaticMarkup(
      <DropdownMenu open>
        <BotHeaderMenuItems
          tone="mobile"
          onDeleteBot={noop}
          onEditBot={noop}
          onOpenConnectMcps={noop}
          onOpenScreen={noop}
          onOpenTasks={noop}
        />
      </DropdownMenu>,
    )

    expect(html).toContain('data-bot-action="connect-mcps"')
    expect(html).toContain('data-bot-action="scheduled-tasks"')
    expect(html).toContain('data-bot-action="view-screen"')
    expect(html).toContain("View screen")
    expect(html).toContain('data-bot-action="edit-bot"')
    expect(html).toContain('data-bot-action="delete-bot"')

    const onOpenScreen = vi.fn()
    const root = createRoot(harness.container as unknown as HTMLElement)
    act(() => {
      root.render(
        <BotHeaderMenu
          tone="mobile"
          onDeleteBot={noop}
          onEditBot={noop}
          onOpenConnectMcps={noop}
          onOpenScreen={onOpenScreen}
          onOpenTasks={noop}
        />,
      )
    })

    const trigger = harness.container.querySelector("[data-bot-actions-trigger]")
    expect(trigger?.disabled).toBe(false)
    act(() => {
      trigger?.click()
    })
    const screenItem = harness.doc.querySelector('[data-bot-action="view-screen"]')
    expect(screenItem).not.toBeNull()
    act(() => {
      screenItem?.click()
    })
    expect(onOpenScreen).toHaveBeenCalledTimes(1)
    expect(harness.container.querySelector("[data-bot-actions-trigger]")?.getAttribute("aria-expanded")).toBe("false")

    act(() => {
      root.render(
        <BotHeaderMenu
          disabled
          tone="mobile"
          onDeleteBot={noop}
          onEditBot={noop}
          onOpenConnectMcps={noop}
          onOpenScreen={onOpenScreen}
          onOpenTasks={noop}
        />,
      )
    })

    const disabledTrigger = harness.container.querySelector("[data-bot-actions-trigger]")
    expect(disabledTrigger?.disabled).toBe(true)
    act(() => {
      disabledTrigger?.click()
    })
    expect(disabledTrigger?.getAttribute("aria-expanded")).toBe("false")

    act(() => {
      root.unmount()
    })
  })
})
