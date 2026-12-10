import { act } from "react"
import { createRoot } from "react-dom/client"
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

    getElementById(id: string): FakeElement | null {
      return this.documentElement.querySelectorAll("*").find((element) => element.getAttribute("id") === id) ?? null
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
  vi.stubGlobal("HTMLInputElement", FakeElement)
  vi.stubGlobal("HTMLTextAreaElement", FakeElement)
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

import { SectionHeader } from "@/sidebar/section-header"
import { workspaceStore } from "@/state/workspace"
import { AgentTabStrip } from "@/tabs/tab-strip"
import { DropdownMenuItem } from "@/components/base/dropdown-menu/dropdown-menu"
import { botEditorStore } from "@/bots/store"
import { newSessionStore, useNewSession } from "@/state/new-session"

import { NewAgentDialog, sessionRequest, sessionTitle, TERMINAL_NAME } from "./new-agent-dialog"
import { NewSessionMenu } from "./new-session-menu"

const trigger = () => harness.container.querySelector("[data-new-session-trigger]")

function openMenu() {
  act(() => {
    trigger()?.click()
  })
  return harness.doc.querySelector("[data-new-session-menu]")
}

function pick(selector: string) {
  const item = harness.doc.querySelector(selector)
  expect(item).not.toBeNull()
  act(() => {
    item?.click()
  })
}

describe("New session choice", () => {
  afterAll(async () => {
    await act(async () => {})
    vi.unstubAllGlobals()
  })

  it("offers New agent and New terminal from the plus menu and opens the matching dialog kind", () => {
    const root = createRoot(harness.container as unknown as HTMLElement)
    act(() => {
      root.render(
        <NewSessionMenu
          trigger={<button aria-label="New session" data-new-session-trigger="" type="button" />}
          triggerContent="+"
        />,
      )
    })

    expect(trigger()?.getAttribute("aria-expanded")).toBe("false")
    expect(harness.doc.querySelector("[data-new-session-menu]")).toBeNull()

    const menu = openMenu()
    expect(menu).not.toBeNull()
    expect(harness.doc.querySelector('[data-new-session="agent"]')?.textContent).toContain("New agent")
    expect(harness.doc.querySelector('[data-new-session="terminal"]')?.textContent).toContain("New terminal")

    pick('[data-new-session="terminal"]')
    expect(newSessionStore.get()).toBe("terminal")
    expect(trigger()?.getAttribute("aria-expanded")).toBe("false")

    newSessionStore.set(null)
    openMenu()
    pick('[data-new-session="agent"]')
    expect(newSessionStore.get()).toBe("agent")
    newSessionStore.set(null)

    act(() => {
      root.unmount()
    })
  })

  it("lists the extra New persistent agent item after the two session kinds and keeps it separate from the session store", () => {
    botEditorStore.set(null)
    const root = createRoot(harness.container as unknown as HTMLElement)
    act(() => {
      root.render(
        <SectionHeader
          addLabel="New session"
          extra={
            <DropdownMenuItem
              data-new-bot=""
              onClick={() => {
                botEditorStore.set({ place: null, bot: null })
              }}
            >
              New persistent agent
            </DropdownMenuItem>
          }
          title="Agents"
        />,
      )
    })

    const plus = harness.container.querySelector('[aria-label="New session"]')
    expect(plus).not.toBeNull()
    expect(harness.container.querySelector('[aria-label="New persistent agent"]')).toBeNull()
    act(() => {
      plus?.click()
    })
    const labels = [...harness.doc.querySelectorAll('[data-slot="dropdown-menu-item"]')].map(
      (item) => item.textContent.trim(),
    )
    expect(labels).toEqual(["New agent", "New terminal", "New persistent agent"])

    pick("[data-new-bot]")
    expect(botEditorStore.get()).toEqual({ place: null, bot: null })
    expect(newSessionStore.get()).toBeNull()
    botEditorStore.set(null)

    act(() => {
      root.unmount()
    })
  })

  it("runs onSelect before opening the dialog so a host menu can close", () => {
    const onSelect = vi.fn()
    const root = createRoot(harness.container as unknown as HTMLElement)
    act(() => {
      root.render(
        <NewSessionMenu
          trigger={<button aria-label="New session" data-new-session-trigger="" type="button" />}
          triggerContent="+"
          onSelect={onSelect}
        />,
      )
    })
    openMenu()
    pick('[data-new-session="terminal"]')
    expect(onSelect).toHaveBeenCalledTimes(1)
    expect(newSessionStore.get()).toBe("terminal")
    newSessionStore.set(null)
    act(() => {
      root.unmount()
    })
  })

  it("keeps the last requested kind while the dialog closes", () => {
    const seen: { requested: boolean; kind: string }[] = []
    function Probe() {
      seen.push(useNewSession())
      return null
    }
    const root = createRoot(harness.container as unknown as HTMLElement)
    act(() => {
      root.render(<Probe />)
    })
    act(() => {
      newSessionStore.set("terminal")
    })
    act(() => {
      newSessionStore.set(null)
    })
    expect(seen.at(-1)).toEqual({ requested: false, kind: "terminal" })
    expect(seen.some((state) => state.requested && state.kind === "terminal")).toBe(true)
    act(() => {
      root.unmount()
    })
  })

  it("lists New agent beside New terminal and New browser tab in the tab strip plus menu", () => {
    const store = new Map<string, string>()
    vi.stubGlobal("localStorage", {
      getItem: (key: string) => store.get(key) ?? null,
      setItem: (key: string, value: string) => {
        store.set(key, value)
      },
    })
    const before = workspaceStore.get()
    workspaceStore.set({ ...before, active: "host:1" })
    const root = createRoot(harness.container as unknown as HTMLElement)
    act(() => {
      root.render(<AgentTabStrip />)
    })

    const plus = harness.container.querySelector('[aria-label="New tab"]')
    expect(plus).not.toBeNull()
    act(() => {
      plus?.click()
    })
    const labels = [...harness.doc.querySelectorAll('[data-slot="dropdown-menu-item"]')].map((item) =>
      item.textContent.trim(),
    )
    expect(labels).toEqual(["New agent", "New terminal"])

    pick('[data-new-session="agent"]')
    expect(newSessionStore.get()).toBe("agent")
    newSessionStore.set(null)

    act(() => {
      root.unmount()
    })
    workspaceStore.set(before)
  })

  it("titles the dialog by kind and starts a terminal with the login shell and a default name", () => {
    expect(sessionTitle("agent", false)).toBe("New agent")
    expect(sessionTitle("terminal", false)).toBe("New terminal")
    expect(sessionTitle("terminal", true)).toBe("New worker")
    expect(sessionRequest("terminal", "  ", "claude")).toEqual({ name: TERMINAL_NAME, line: "" })
    expect(sessionRequest("terminal", " build ", "claude")).toEqual({ name: "build", line: "" })
    expect(sessionRequest("agent", " ", "claude")).toBeNull()
    expect(sessionRequest("agent", " refactor ", "claude")).toEqual({ name: "refactor", line: "claude" })
  })

  it("hides the provider and command fields for a terminal and shows them for an agent", () => {
    const root = createRoot(harness.container as unknown as HTMLElement)
    const dialog = (kind: "agent" | "terminal") => (
      <NewAgentDialog kind={kind} open onOpenChange={() => {}} />
    )

    act(() => {
      root.render(dialog("terminal"))
    })
    expect(harness.doc.body.textContent).toContain("New terminal")
    expect(harness.doc.body.textContent).toContain("Start terminal")
    expect(harness.doc.body.textContent).not.toContain("Start agent")
    expect(harness.doc.querySelector('[data-slot="provider-picker"]')).toBeNull()
    expect(harness.doc.body.textContent).not.toContain("Command")

    act(() => {
      root.render(dialog("agent"))
    })
    expect(harness.doc.body.textContent).toContain("Start agent")
    expect(harness.doc.body.textContent).not.toContain("Start terminal")
    expect(harness.doc.querySelector('[data-slot="provider-picker"]')).not.toBeNull()
    expect(harness.doc.body.textContent).toContain("Command")

    act(() => {
      root.unmount()
    })
  })
})
