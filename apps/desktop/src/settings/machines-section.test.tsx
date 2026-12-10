import { act } from "react"
import { createRoot } from "react-dom/client"
import { renderToStaticMarkup } from "react-dom/server"
import { beforeEach, describe, expect, it, vi } from "vitest"

const mocks = vi.hoisted(() => ({
  addRemoteHost: vi.fn<(address: string, name: string, id?: string) => Promise<string>>(),
  updateRemoteHost: vi.fn<(id: string, address: string, name: string) => Promise<boolean>>(),
  removeRemoteHost: vi.fn<(id: string) => Promise<void>>(),
  setLocalRemoteAccess: vi.fn<(enabled: boolean) => Promise<boolean>>(),
  localTailscaleAddress: vi.fn<() => Promise<string | null>>(),
  writeClipboardText: vi.fn<(text: string) => Promise<void>>(),
}))

vi.mock("@tauri-apps/api/core", () => ({
  invoke: vi.fn(),
}))

vi.mock("@/lib/ipc", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/ipc")>()
  const result = {
    ...actual,
    addRemoteHost: mocks.addRemoteHost,
    updateRemoteHost: mocks.updateRemoteHost,
    removeRemoteHost: mocks.removeRemoteHost,
    setLocalRemoteAccess: mocks.setLocalRemoteAccess,
    localTailscaleAddress: mocks.localTailscaleAddress,
    writeClipboardText: mocks.writeClipboardText,
  }
  return result
})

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
    _value = ""

    get value(): string {
      return this._value
    }

    set value(next: string) {
      this._value = next
    }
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

    getClientRects() {
      return [this.getBoundingClientRect()]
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
    location: { search: "" },
    innerWidth: 390,
    innerHeight: 844,
    screen: { width: 390, height: 844 },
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


import type { PlaceSnapshot, Settings } from "@/lib/ipc"
import { placesStore } from "@/state/places"

import { EntryForm } from "@/vault/entry-dialog"

import { MachinesSection } from "./machines-section"

const SETTINGS: Settings = {
  host: { address: "100.64.0.7:4433", name: "vps" },
  hosts: [
    { id: "host", address: "100.64.0.7:4433", name: "vps" },
    { id: "mac", address: "100.64.0.8:4433", name: "Mac" },
  ],
  hostError: null,
  localRemoteAccess: false,
  skillFolders: [],
  appVersion: "1.5.0",
  protocolVersion: 3,
}

const PLACES: PlaceSnapshot[] = [
  { place: "host", label: "vps", status: { kind: "connected", daemonVersion: "1.5.0", display: true }, sessions: [] },
  { place: "mac", label: "Mac", status: { kind: "connected", daemonVersion: "1.4.0", display: false }, sessions: [] },
  { place: "local", label: "this mac", status: { kind: "connected", daemonVersion: "1.5.0", display: false }, sessions: [] },
]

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

async function flush() {
  for (let i = 0; i < 8; i += 1) await Promise.resolve()
  await new Promise((resolve) => setTimeout(resolve, 0))
}

function reactProps(el: object): Record<string, (event: unknown) => void> | null {
  const key = Object.keys(el).find((name) => name.startsWith("__reactProps$"))
  if (key === undefined) return null
  return (el as Record<string, Record<string, (event: unknown) => void>>)[key] ?? null
}

function setInput(el: { value: string }, value: string) {
  el.value = value
  const onChange = reactProps(el)?.onChange
  if (!onChange) throw new Error("missing React onChange")
  onChange({ target: el, currentTarget: el, nativeEvent: {} })
}

function buttonWithText(text: string) {
  return harness.doc.querySelectorAll("button").find((el) => el.textContent === text) ?? null
}

function inputNamed(name: string) {
  const inputs = harness.doc.querySelectorAll("input")
  const byName = inputs.find((el) => el.getAttribute("name") === name)
  if (byName) return byName
  const placeholder = name === "name" ? "Mac" : "100.64.0.7 or 100.64.0.7:4433"
  return inputs.find((el) => el.getAttribute("placeholder") === placeholder) ?? null
}

describe("MachinesSection multi-host", () => {
  beforeEach(() => {
    vi.clearAllMocks()
    vi.stubGlobal("localStorage", createMemoryStorage())
    placesStore.set({ places: PLACES, sessions: new Map(), displays: new Set() })
    mocks.localTailscaleAddress.mockResolvedValue("100.64.0.9")
    mocks.writeClipboardText.mockResolvedValue(undefined)
    mocks.addRemoteHost.mockResolvedValue("macbook")
    mocks.updateRemoteHost.mockResolvedValue(false)
    mocks.removeRemoteHost.mockResolvedValue(undefined)
    mocks.setLocalRemoteAccess.mockResolvedValue(true)
  })

  async function mount(onSaved: () => void = () => {}, settings: Settings = SETTINGS) {
    const root = createRoot(harness.container as unknown as HTMLElement)
    await act(async () => {
      root.render(<MachinesSection settings={settings} onSaved={onSaved} />)
      await flush()
    })
    return {
      root,
      unmount: async () => {
        await act(async () => {
          root.unmount()
          await flush()
        })
      },
    }
  }

  it("lists every configured machine and the Tailscale remote-access controls", async () => {
    const view = await mount()
    try {
      const machines = harness.container.querySelectorAll("[data-machine]")
      expect(machines.map((el) => el.getAttribute("data-machine"))).toEqual(["host", "mac", "local"])
      const text = harness.container.textContent
      expect(text).toContain("vps")
      expect(text).toContain("Mac")
      expect(text).toContain("this computer")
      expect(text).toContain("100.64.0.8:4433")
      expect(text).toContain("Remote access over Tailscale")
      expect(text).toContain("Manage connected machines and remote access.")
      expect(text).toContain("Toggling restarts the local daemon. Running sessions keep running.")
      expect(mocks.localTailscaleAddress).toHaveBeenCalled()
      await vi.waitFor(() => {
        expect(harness.container.textContent).toContain("Tailscale address")
      })
      expect(harness.container.textContent).toContain("100.64.0.9")
    } finally {
      await view.unmount()
    }
  })

  it("shows the config error and hides edit and remove for synthesized invalid places", async () => {
    const invalid: PlaceSnapshot = {
      place: "bad-id",
      label: "bad-id",
      status: { kind: "invalid", reason: "bad id" },
      sessions: [],
    }
    placesStore.set({ places: [...PLACES, invalid], sessions: new Map(), displays: new Set() })
    const view = await mount(() => {}, { ...SETTINGS, hostError: "config.toml: invalid host id" })
    try {
      expect(harness.container.querySelector("[data-host-error]")?.textContent).toContain(
        "config.toml: invalid host id",
      )
      expect(harness.container.querySelector('[data-machine="bad-id"]')).not.toBeNull()
      expect(harness.container.querySelector('[data-machine-edit="bad-id"]')).toBeNull()
      expect(harness.container.querySelector('[data-machine-remove="bad-id"]')).toBeNull()
      expect(harness.container.querySelector('[data-machine-edit="mac"]')).not.toBeNull()
    } finally {
      await view.unmount()
    }
  })

  it("follows external remote access settings and refreshes the Tailscale address when enabled", async () => {
    const view = await mount()
    try {
      const addressCalls = mocks.localTailscaleAddress.mock.calls.length
      await act(async () => {
        view.root.render(<MachinesSection settings={{ ...SETTINGS, localRemoteAccess: true }} onSaved={() => {}} />)
        await flush()
      })
      await vi.waitFor(() => {
        const toggle = harness.container.querySelector('[role="switch"]') as { checked?: boolean } | null
        expect(toggle?.checked).toBe(true)
      })
      expect(mocks.localTailscaleAddress.mock.calls.length).toBeGreaterThan(addressCalls)
    } finally {
      await view.unmount()
    }
  })

  it("adds a remote machine from the Add machine form", async () => {
    const onSaved = vi.fn()
    const view = await mount(onSaved)
    try {
      const add = harness.container.querySelector("[data-add-machine]")
      expect(add).not.toBeNull()
      await act(async () => {
        add?.click()
        await flush()
      })
      const form = harness.doc.querySelector('[data-machine-form="add"]')
      expect(form).not.toBeNull()
      await vi.waitFor(() => {
        expect(inputNamed("name")).not.toBeNull()
        expect(inputNamed("address")).not.toBeNull()
      })
      const name = inputNamed("name")
      const address = inputNamed("address")
      await act(async () => {
        if (name) setInput(name, "MacBook")
        if (address) setInput(address, "100.64.0.10:4433")
        await flush()
      })
      await act(async () => {
        form?.dispatchEvent({
          type: "submit",
          bubbles: true,
          cancelable: true,
          defaultPrevented: false,
          preventDefault() {},
        })
        await flush()
      })
      expect(mocks.addRemoteHost).toHaveBeenCalledWith("100.64.0.10:4433", "MacBook")
      expect(onSaved).toHaveBeenCalled()
    } finally {
      await view.unmount()
    }
  })

  it("edits a remote machine", async () => {
    const onSaved = vi.fn()
    const view = await mount(onSaved)
    try {
      const edit = harness.container.querySelector('[data-machine-edit="mac"]')
      expect(edit).not.toBeNull()
      await act(async () => {
        edit?.click()
        await flush()
      })
      const form = harness.doc.querySelector('[data-machine-form="edit"]')
      expect(form).not.toBeNull()
      expect(harness.container.textContent).toContain("100.64.0.8:4433")
      const address = inputNamed("address")
      await act(async () => {
        if (address) setInput(address, "100.64.0.11:4433")
        await flush()
      })
      await act(async () => {
        form?.dispatchEvent({
          type: "submit",
          bubbles: true,
          cancelable: true,
          defaultPrevented: false,
          preventDefault() {},
        })
        await flush()
      })
      expect(mocks.updateRemoteHost).toHaveBeenCalledWith("mac", "100.64.0.11:4433", "Mac")
      expect(onSaved).toHaveBeenCalled()
    } finally {
      await view.unmount()
    }
  })

  it("removes a remote machine after confirmation", async () => {
    const onSaved = vi.fn()
    const view = await mount(onSaved)
    try {
      const remove = harness.container.querySelector('[data-machine-remove="mac"]')
      expect(remove).not.toBeNull()
      await act(async () => {
        remove?.click()
        await flush()
      })
      const confirm = buttonWithText("Remove")
      expect(confirm).not.toBeNull()
      await act(async () => {
        confirm?.click()
        await flush()
      })
      expect(mocks.removeRemoteHost).toHaveBeenCalledWith("mac")
      expect(placesStore.get().places.map((snapshot) => snapshot.place)).toEqual(["host", "local"])
      expect(onSaved).toHaveBeenCalled()
    } finally {
      await view.unmount()
    }
  })

  it("toggles local remote access and copies the Tailscale address", async () => {
    const onSaved = vi.fn()
    const view = await mount(onSaved)
    try {
      const toggle = harness.container.querySelector('[aria-label="Remote access over Tailscale"]')
      expect(toggle).not.toBeNull()
      const checkbox = harness.doc.querySelectorAll("input").find((el) => el.getAttribute("role") === "switch")
      expect(checkbox).toBeDefined()
      await act(async () => {
        if (checkbox) {
          const onChange = reactProps(checkbox)?.onChange
          if (!onChange) throw new Error("missing switch onChange")
          onChange({ target: { checked: true }, currentTarget: { checked: true }, nativeEvent: {}, stopPropagation: () => {} })
        }
        await flush()
      })
      expect(mocks.setLocalRemoteAccess).toHaveBeenCalledWith(true)
      expect(onSaved).toHaveBeenCalled()
      const copy = harness.container.querySelector('[aria-label="Copy Tailscale address"]')
      expect(copy).not.toBeNull()
      await act(async () => {
        copy?.click()
        await flush()
      })
      expect(mocks.writeClipboardText).toHaveBeenCalledWith("100.64.0.9")
    } finally {
      await view.unmount()
    }
  })
})

describe("Vault EntryForm inputs", () => {
  it("renders the password field with its show toggle and the note textarea", () => {
    const html = renderToStaticMarkup(<EntryForm editing={null} initialName="" place="local" onSaved={() => {}} />)

    expect(html).toContain('name="password"')
    expect(html).toContain('type="password"')
    expect(html).toContain('aria-label="Show password"')
    expect(html).toMatch(/<textarea[^>]*name="note"/)
  })
})
