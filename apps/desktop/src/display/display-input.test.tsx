import { act } from "react"
import { createRoot } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

const harness = vi.hoisted(() => {
  type Listener = (event: Record<string, unknown>) => void

  class FakeNode {
    nodeType: number
    ownerDocument: FakeDocument
    parentNode: FakeNode | null = null
    parentElement: FakeElement | null = null
    childNodes: FakeNode[] = []
    listeners = new Map<string, Set<{ fn: Listener; capture: boolean }>>()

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

    get firstChild(): FakeNode | null {
      return this.childNodes[0] ?? null
    }

    get nextSibling(): FakeNode | null {
      if (!this.parentNode) return null
      const index = this.parentNode.childNodes.indexOf(this)
      return index >= 0 ? (this.parentNode.childNodes[index + 1] ?? null) : null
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
        const index = this.childNodes.indexOf(ref)
        if (index === -1) this.childNodes.push(child)
        else this.childNodes.splice(index, 0, child)
      }
      return child
    }

    removeChild<T extends FakeNode>(child: T): T {
      const index = this.childNodes.indexOf(child)
      if (index !== -1) this.childNodes.splice(index, 1)
      child.parentNode = null
      child.parentElement = null
      return child
    }

    getRootNode(): FakeDocument {
      return this.ownerDocument
    }

    contains(node: unknown): boolean {
      if (node === this) return true
      return this.childNodes.some((child) => child.contains(node))
    }

    addEventListener(type: string, listener: Listener, options?: boolean | AddEventListenerOptions) {
      const capture = typeof options === "boolean" ? options : Boolean(options?.capture)
      const set = this.listeners.get(type) ?? new Set<{ fn: Listener; capture: boolean }>()
      set.add({ fn: listener, capture })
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
    set textContent(value: string) {
      this.nodeValue = value
    }
  }

  class FakeElement extends FakeNode {
    tagName: string
    attributes = new Map<string, string>()
    style: Record<string, string> = {}
    tabIndex = 0
    disabled = false
    width = 1280
    height = 720
    clientWidth = 1280
    clientHeight = 720
    value = ""
    isContentEditable = false
    focusCalls = 0
    capturedPointers: number[] = []

    constructor(tagName: string, ownerDocument: FakeDocument) {
      super(1, ownerDocument)
      this.tagName = tagName.toUpperCase()
    }

    get nodeName(): string {
      return this.tagName
    }

    get textContent(): string {
      return this.childNodes
        .map((child) => (child instanceof FakeText || child instanceof FakeElement ? child.textContent : ""))
        .join("")
    }

    set textContent(value: string) {
      this.childNodes = value === "" ? [] : [new FakeText(value, this.ownerDocument)]
    }

    get className(): string {
      return this.attributes.get("class") ?? ""
    }

    set className(value: string) {
      this.attributes.set("class", value)
    }

    setAttribute(name: string, value: unknown) {
      this.attributes.set(name, String(value))
      if (name === "disabled") this.disabled = true
    }

    removeAttribute(name: string) {
      this.attributes.delete(name)
      if (name === "disabled") this.disabled = false
    }

    getAttribute(name: string): string | null {
      return this.attributes.get(name) ?? null
    }

    focus() {
      this.focusCalls += 1
      this.ownerDocument.activeElement = this
    }

    setPointerCapture(pointerId: number) {
      this.capturedPointers.push(pointerId)
    }

    getBoundingClientRect() {
      return { left: 0, top: 0, width: this.clientWidth, height: this.clientHeight, right: this.clientWidth, bottom: this.clientHeight }
    }

    getContext() {
      return { drawImage() {} }
    }

    queryAll(tag: string): FakeElement[] {
      const results: FakeElement[] = []
      const upper = tag.toUpperCase()
      const walk = (node: FakeNode) => {
        if (node instanceof FakeElement) {
          if (node.tagName === upper) results.push(node)
          for (const child of node.childNodes) walk(child)
        }
      }
      walk(this)
      return results
    }
  }

  class FakeDocument extends FakeNode {
    body: FakeElement
    documentElement: FakeElement
    activeElement: FakeElement | null = null
    visibilityState: DocumentVisibilityState = "visible"
    defaultView: FakeWindow | null = null

    constructor() {
      super(9, null as unknown as FakeDocument)
      this.ownerDocument = this
      this.documentElement = new FakeElement("html", this)
      this.body = new FakeElement("body", this)
      this.documentElement.appendChild(this.body)
      this.childNodes.push(this.documentElement)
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
      const node = new FakeText(text, this)
      node.nodeType = 8
      return node
    }

    getElementById(id: string): FakeElement | null {
      const found: FakeElement[] = []
      const walk = (node: FakeNode) => {
        if (node instanceof FakeElement && node.getAttribute("id") === id) found.push(node)
        for (const child of node.childNodes) walk(child)
      }
      walk(this.documentElement)
      return found[0] ?? null
    }
  }

  const FakeIFrame = function HTMLIFrameElement() {}
  const FakeCompositionEvent = function CompositionEvent() {}

  class FakeWindow {
    document: FakeDocument
    innerWidth = 1280
    innerHeight = 800
    screen = { width: 1280, height: 800 }
    listeners = new Map<string, Set<{ fn: Listener; capture: boolean }>>()
    HTMLElement = FakeElement
    HTMLCanvasElement = FakeElement
    HTMLInputElement = FakeElement
    HTMLTextAreaElement = FakeElement
    HTMLIFrameElement = FakeIFrame
    SVGElement = FakeElement
    Element = FakeElement
    Node = FakeNode
    Event = class FakeEvent {
      type: string
      constructor(type: string) {
        this.type = type
      }
    }
    CompositionEvent = FakeCompositionEvent
    getComputedStyle = () => ({ getPropertyValue: () => "" })
    requestAnimationFrame = (cb: FrameRequestCallback) => {
      cb(0)
      return 1
    }
    cancelAnimationFrame = () => {}
    matchMedia = () => ({ matches: false, addEventListener: () => {}, removeEventListener: () => {} })

    constructor(doc: FakeDocument) {
      this.document = doc
    }

    addEventListener(type: string, listener: Listener, options?: boolean | AddEventListenerOptions) {
      const capture = typeof options === "boolean" ? options : Boolean(options?.capture)
      const set = this.listeners.get(type) ?? new Set<{ fn: Listener; capture: boolean }>()
      set.add({ fn: listener, capture })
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
  }

  class FakeVideoDecoder {
    state: "unconfigured" | "configured" | "closed" = "unconfigured"
    decodeQueueSize = 0
    private output: (frame: { displayWidth: number; displayHeight: number; close: () => void }) => void

    constructor(init: { output: (frame: { displayWidth: number; displayHeight: number; close: () => void }) => void }) {
      this.output = init.output
    }

    configure() {
      this.state = "configured"
    }

    decode() {
      this.output({ displayWidth: 1280, displayHeight: 720, close() {} })
    }

    reset() {
      this.state = "unconfigured"
    }

    close() {
      this.state = "closed"
    }
  }

  class FakeEncodedVideoChunk {
    constructor(public init: Record<string, unknown>) {}
  }

  class FakeResizeObserver {
    observe() {}
    disconnect() {}
  }

  const doc = new FakeDocument()
  const win = new FakeWindow(doc)
  doc.defaultView = win

  const dispatch = (target: FakeNode | FakeWindow, type: string, init: Record<string, unknown> = {}) => {
    const flags = { defaultPrevented: false, propagationStopped: false }
    const event: Record<string, unknown> = {
      type,
      target,
      currentTarget: target,
      bubbles: true,
      cancelable: true,
      metaKey: false,
      ctrlKey: false,
      altKey: false,
      shiftKey: false,
      repeat: false,
      isComposing: false,
      getModifierState: () => false,
      get defaultPrevented() {
        return flags.defaultPrevented
      },
      preventDefault() {
        flags.defaultPrevented = true
      },
      stopPropagation() {
        flags.propagationStopped = true
      },
      ...init,
    }
    if (target instanceof FakeWindow) {
      for (const entry of [...(win.listeners.get(type) ?? [])]) {
        entry.fn(event)
      }
      return event
    }
    const chain: FakeNode[] = []
    for (let current: FakeNode | null = target; current; current = current.parentNode) chain.push(current)
    for (const entry of [...(win.listeners.get(type) ?? [])]) {
      if (entry.capture) {
        event.currentTarget = win
        entry.fn(event)
      }
    }
    const stopped = (): boolean => flags.propagationStopped
    if (stopped()) return event
    for (let index = chain.length - 1; index >= 0; index -= 1) {
      const node = chain[index]
      for (const entry of [...(node?.listeners.get(type) ?? [])]) {
        if (entry.capture) {
          event.currentTarget = node
          entry.fn(event)
        }
      }
      if (stopped()) return event
    }
    for (const node of chain) {
      for (const entry of [...(node.listeners.get(type) ?? [])]) {
        if (!entry.capture) {
          event.currentTarget = node
          entry.fn(event)
        }
      }
      if (stopped()) return event
    }
    for (const entry of [...(win.listeners.get(type) ?? [])]) {
      if (!entry.capture) {
        event.currentTarget = win
        entry.fn(event)
      }
    }
    return event
  }

  Object.assign(globalThis, {
    IS_REACT_ACT_ENVIRONMENT: true,
    window: win,
    document: doc,
    HTMLElement: FakeElement,
    HTMLCanvasElement: FakeElement,
    HTMLInputElement: FakeElement,
    HTMLTextAreaElement: FakeElement,
    HTMLIFrameElement: FakeIFrame,
    SVGElement: FakeElement,
    getComputedStyle: win.getComputedStyle,
    requestAnimationFrame: win.requestAnimationFrame,
    cancelAnimationFrame: win.cancelAnimationFrame,
    matchMedia: win.matchMedia,
    Node: FakeNode,
    Element: FakeElement,
    Event: win.Event,
    CompositionEvent: FakeCompositionEvent,
    ResizeObserver: FakeResizeObserver,
    VideoDecoder: FakeVideoDecoder,
    EncodedVideoChunk: FakeEncodedVideoChunk,
  })

  return { doc, win, dispatch, FakeElement }
})

const ipcMock = vi.hoisted(() => {
  let onFrame: ((tag: number, bytes: Uint8Array) => void) | null = null
  const sent: unknown[] = []
  const batches: unknown[][] = []
  let held: Promise<void> | null = null
  let open: (() => void) | null = null
  const pasteCalls: number[] = []
  let pasteResult: "delivered" | "released" | "empty" = "delivered"

  return {
    sent,
    batches,
    pasteCalls,
    hold() {
      held = new Promise((resolve) => {
        open = resolve
      })
    },
    unhold() {
      open?.()
      held = null
      open = null
    },
    setPasteResult(next: "delivered" | "released" | "empty") {
      pasteResult = next
    },
    emitKeyFrame() {
      onFrame?.(0, new Uint8Array([0, 0, 0, 1, 0x67, 0x42, 0x00, 0x1f]))
    },
    reset() {
      onFrame = null
      sent.length = 0
      batches.length = 0
      held = null
      open = null
      pasteCalls.length = 0
      pasteResult = "delivered"
    },
    watchDisplay: vi.fn((_target: unknown, _browser: boolean, _size: unknown, cb: (tag: number, bytes: Uint8Array) => void) => {
      onFrame = cb
      return Promise.resolve(42)
    }),
    unwatchDisplay: vi.fn(() => Promise.resolve()),
    resizeDisplay: vi.fn(() => Promise.resolve()),
    controlDisplay: vi.fn((_viewer: number, take: boolean) => Promise.resolve(take ? "controlled" : "released")),
    sendDisplayInputs: vi.fn(async (_viewer: number, inputs: unknown[]) => {
      batches.push(inputs)
      sent.push(...inputs)
      if (held) await held
      return "delivered"
    }),
    pasteDisplay: vi.fn((viewer: number) => {
      pasteCalls.push(viewer)
      return Promise.resolve(pasteResult)
    }),
    isDisplayPageOnly: vi.fn(() => Promise.resolve(true)),
    openDisplayUrl: vi.fn(() => Promise.resolve()),
  }
})

vi.mock("@/lib/ipc", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/ipc")>()),
  DISPLAY_KEY: 0,
  DISPLAY_DELTA: 1,
  DISPLAY_LIVE: 2,
  DISPLAY_LOST: 3,
  DISPLAY_ENDED: 4,
  DISPLAY_FAILED: 5,
  DISPLAY_PAGE: 6,
  parseDisplayPage: () => null,
  watchDisplay: ipcMock.watchDisplay,
  unwatchDisplay: ipcMock.unwatchDisplay,
  resizeDisplay: ipcMock.resizeDisplay,
  controlDisplay: ipcMock.controlDisplay,
  sendDisplayInputs: ipcMock.sendDisplayInputs,
  pasteDisplay: ipcMock.pasteDisplay,
  isDisplayPageOnly: ipcMock.isDisplayPageOnly,
  openDisplayUrl: ipcMock.openDisplayUrl,
}))

vi.mock("@/lib/platform", () => ({
  IS_MAC: true,
  IS_MOBILE: false,
}))

import { DisplayViewer } from "./display-viewer"
import { installShortcuts } from "@/install-shortcuts"
import { controlStore } from "@/state/display-control"

async function flush() {
  await act(async () => {
    for (let step = 0; step < 8; step += 1) await Promise.resolve()
  })
}

async function mountLiveControlledViewer() {
  const container = harness.doc.createElement("div")
  harness.doc.body.appendChild(container)
  const root = createRoot(container as unknown as Element)
  act(() => {
    root.render(<DisplayViewer browser target={{ kind: "session", place: "local", session: 1 }} />)
  })
  await flush()
  act(() => {
    ipcMock.emitKeyFrame()
  })
  await flush()
  const button = container.queryAll("button").find((el) => el.textContent.includes("Take control"))
  if (!button) throw new Error("Take control button not found")
  act(() => {
    harness.dispatch(button, "click")
  })
  await flush()
  const canvas = container.queryAll("canvas")[0]
  const input = container.queryAll("input")[0]
  if (!canvas || !input) throw new Error("canvas or address input not found")
  return { root, container, canvas, input }
}

describe("DisplayViewer keyboard, @, focus, and paste", () => {
  let root: ReturnType<typeof createRoot> | null = null

  beforeEach(() => {
    ipcMock.reset()
    controlStore.set(false)
    harness.doc.body.childNodes = []
    harness.doc.activeElement = null
  })

  afterEach(() => {
    if (root) {
      act(() => {
        root?.unmount()
      })
      root = null
    }
  })

  it("focuses the canvas on Take control and refocuses it on pointerdown after using the address bar", async () => {
    const mounted = await mountLiveControlledViewer()
    root = mounted.root
    expect(harness.doc.activeElement).toBe(mounted.canvas)

    mounted.input.focus()
    expect(harness.doc.activeElement).toBe(mounted.input)

    act(() => {
      harness.dispatch(mounted.canvas, "pointerdown", { button: 0, pointerId: 1, clientX: 100, clientY: 100 })
    })
    await flush()

    expect(harness.doc.activeElement).toBe(mounted.canvas)
    expect(ipcMock.sent).toEqual([
      { PointerMove: { x: 100, y: 100 } },
      { Button: { button: "Left", pressed: true } },
    ])
  })

  it("types @ with Shift+2 even when Shift is released first and with macOS Option layouts", async () => {
    const mounted = await mountLiveControlledViewer()
    root = mounted.root

    act(() => {
      harness.dispatch(mounted.canvas, "keydown", { key: "Shift", code: "ShiftLeft", shiftKey: true })
      harness.dispatch(mounted.canvas, "keydown", { key: "@", code: "Digit2", shiftKey: true })
      harness.dispatch(mounted.canvas, "keyup", { key: "Shift", code: "ShiftLeft", shiftKey: false })
      harness.dispatch(mounted.canvas, "keyup", { key: "2", code: "Digit2", shiftKey: false })
      harness.dispatch(mounted.canvas, "keydown", { key: "Alt", code: "AltLeft", altKey: true })
      harness.dispatch(mounted.canvas, "keydown", { key: "@", code: "KeyQ", altKey: true })
      harness.dispatch(mounted.canvas, "keyup", { key: "q", code: "KeyQ", altKey: false })
      harness.dispatch(mounted.canvas, "keyup", { key: "Alt", code: "AltLeft", altKey: false })
    })
    await flush()

    expect(ipcMock.sent).toEqual([
      { Key: { keysym: 0xffe1, pressed: true } },
      { Key: { keysym: 0x40, pressed: true } },
      { Key: { keysym: 0xffe1, pressed: false } },
      { Key: { keysym: 0x40, pressed: false } },
      { Key: { keysym: 0xffe9, pressed: true } },
      { Text: "@" },
      { Key: { keysym: 0xffe9, pressed: false } },
    ])
  })

  it("pastes clipboard via Cmd+V once and swallows the follow-up native paste event", async () => {
    const mounted = await mountLiveControlledViewer()
    root = mounted.root

    act(() => {
      harness.dispatch(mounted.canvas, "keydown", { key: "Meta", code: "MetaLeft", metaKey: true })
      harness.dispatch(mounted.canvas, "keydown", { key: "v", code: "KeyV", metaKey: true })
      const nativePaste = harness.dispatch(mounted.canvas, "paste", {
        clipboardData: { getData: () => "hello@world.com" },
      })
      expect(nativePaste.defaultPrevented).toBe(true)
      harness.dispatch(mounted.canvas, "keyup", { key: "v", code: "KeyV", metaKey: true })
      harness.dispatch(mounted.canvas, "keyup", { key: "Meta", code: "MetaLeft", metaKey: false })
    })
    await flush()

    expect(ipcMock.pasteCalls).toEqual([42])
    expect(ipcMock.sent).toEqual([
      { Key: { keysym: 0xffe3, pressed: true } },
      { Key: { keysym: 0xffe3, pressed: false } },
    ])
  })

  it("pastes from native paste events (Edit -> Paste) and leaves address bar paste alone", async () => {
    const mounted = await mountLiveControlledViewer()
    root = mounted.root

    act(() => {
      const pasteEvent = harness.dispatch(mounted.canvas, "paste", {
        clipboardData: { getData: (type: string) => (type === "text/plain" ? "pasted@example.com" : "") },
      })
      expect(pasteEvent.defaultPrevented).toBe(true)
    })
    await flush()
    expect(ipcMock.sent).toEqual([{ Text: "pasted@example.com" }])

    act(() => {
      const emptyPaste = harness.dispatch(mounted.canvas, "paste", {
        clipboardData: { getData: () => "" },
      })
      expect(emptyPaste.defaultPrevented).toBe(true)
    })
    await flush()
    expect(ipcMock.pasteCalls).toEqual([42])

    mounted.input.focus()
    act(() => {
      const addressPaste = harness.dispatch(mounted.input, "paste", {
        clipboardData: { getData: () => "https://example.com" },
      })
      expect(addressPaste.defaultPrevented).toBe(false)
    })
    await flush()
    expect(ipcMock.sent).toEqual([{ Text: "pasted@example.com" }])
    expect(ipcMock.pasteCalls).toEqual([42])
  })

  it("falls back to KeyV when clipboard has no text and forwards compositionend text", async () => {
    ipcMock.setPasteResult("empty")
    const mounted = await mountLiveControlledViewer()
    root = mounted.root

    act(() => {
      harness.dispatch(mounted.canvas, "keydown", { key: "Meta", code: "MetaLeft", metaKey: true })
      harness.dispatch(mounted.canvas, "keydown", { key: "v", code: "KeyV", metaKey: true })
      harness.dispatch(mounted.canvas, "keyup", { key: "v", code: "KeyV", metaKey: true })
      harness.dispatch(mounted.canvas, "keyup", { key: "Meta", code: "MetaLeft", metaKey: false })
      harness.dispatch(mounted.canvas, "compositionstart", { data: "" })
      harness.dispatch(mounted.canvas, "compositionend", { data: "á@" })
    })
    await flush()

    expect(ipcMock.pasteCalls).toEqual([42])
    expect(ipcMock.sent).toEqual([
      { Key: { keysym: 0xffe3, pressed: true } },
      { Key: { keysym: 0x76, pressed: true } },
      { Key: { keysym: 0x76, pressed: false } },
      { Key: { keysym: 0xffe3, pressed: false } },
      { Text: "á@" },
    ])
  })

  it("does not allow global shortcuts to swallow keys while the display has control", async () => {
    const openPalette = vi.fn()
    const uninstall = installShortcuts(openPalette)
    try {
      const mounted = await mountLiveControlledViewer()
      root = mounted.root

      act(() => {
        harness.dispatch(mounted.canvas, "keydown", { key: "k", code: "KeyK", metaKey: true })
        harness.dispatch(mounted.canvas, "keydown", { key: "@", code: "Digit2", shiftKey: true })
      })
      await flush()

      expect(openPalette).not.toHaveBeenCalled()
      expect(ipcMock.sent).toEqual([
        { Key: { keysym: 0x6b, pressed: true } },
        { Key: { keysym: 0x40, pressed: true } },
      ])
    } finally {
      uninstall()
    }
  })
})

describe("DisplayViewer input pipeline", () => {
  let root: ReturnType<typeof createRoot> | null = null

  beforeEach(() => {
    ipcMock.reset()
    controlStore.set(false)
    harness.doc.body.childNodes = []
    harness.doc.activeElement = null
  })

  afterEach(() => {
    if (root) {
      act(() => {
        root?.unmount()
      })
      root = null
    }
  })

  it("sends input that arrives during a request as one batch with pointer moves coalesced", async () => {
    const mounted = await mountLiveControlledViewer()
    root = mounted.root
    ipcMock.hold()

    act(() => {
      harness.dispatch(mounted.canvas, "pointermove", { pointerId: 1, clientX: 10, clientY: 10 })
    })
    await flush()
    act(() => {
      harness.dispatch(mounted.canvas, "pointermove", { pointerId: 1, clientX: 20, clientY: 20 })
      harness.dispatch(mounted.canvas, "pointermove", { pointerId: 1, clientX: 30, clientY: 30 })
      harness.dispatch(mounted.canvas, "keydown", { key: "a", code: "KeyA" })
      harness.dispatch(mounted.canvas, "pointermove", { pointerId: 1, clientX: 40, clientY: 40 })
      harness.dispatch(mounted.canvas, "pointermove", { pointerId: 1, clientX: 50, clientY: 50 })
    })
    await flush()
    expect(ipcMock.batches).toHaveLength(1)
    ipcMock.unhold()
    await flush()

    expect(ipcMock.batches).toEqual([
      [{ PointerMove: { x: 10, y: 10 } }],
      [{ PointerMove: { x: 30, y: 30 } }, { Key: { keysym: 0x61, pressed: true } }, { PointerMove: { x: 50, y: 50 } }],
    ])
  })

  it("sends every wheel notch of one wheel event in a single request", async () => {
    const mounted = await mountLiveControlledViewer()
    root = mounted.root

    act(() => {
      harness.dispatch(mounted.canvas, "wheel", { deltaX: 0, deltaY: 350, deltaMode: 0 })
    })
    await flush()
    act(() => {
      harness.dispatch(mounted.canvas, "wheel", { deltaX: 0, deltaY: -40, deltaMode: 0 })
      harness.dispatch(mounted.canvas, "wheel", { deltaX: 0, deltaY: -10, deltaMode: 0 })
      harness.dispatch(mounted.canvas, "wheel", { deltaX: 0, deltaY: -110, deltaMode: 0 })
    })
    await flush()

    expect(ipcMock.batches).toEqual([[{ Scroll: "Down" }, { Scroll: "Down" }, { Scroll: "Down" }], [{ Scroll: "Up" }]])
  })

  it("scrolls with a one finger drag and clicks with a tap", async () => {
    const mounted = await mountLiveControlledViewer()
    root = mounted.root
    const touch = { pointerType: "touch", pointerId: 7, button: 0 }

    act(() => {
      harness.dispatch(mounted.canvas, "pointerdown", { ...touch, clientX: 100, clientY: 400 })
      harness.dispatch(mounted.canvas, "pointermove", { ...touch, clientX: 100, clientY: 396 })
      harness.dispatch(mounted.canvas, "pointermove", { ...touch, clientX: 100, clientY: 340 })
      harness.dispatch(mounted.canvas, "pointermove", { ...touch, clientX: 100, clientY: 240 })
      harness.dispatch(mounted.canvas, "pointerup", { ...touch, clientX: 100, clientY: 240 })
    })
    await flush()
    expect(ipcMock.sent).toEqual([{ PointerMove: { x: 100, y: 340 } }, { Scroll: "Down" }])

    ipcMock.sent.length = 0
    act(() => {
      harness.dispatch(mounted.canvas, "pointerdown", { ...touch, clientX: 200, clientY: 300 })
      harness.dispatch(mounted.canvas, "pointermove", { ...touch, clientX: 203, clientY: 302 })
      harness.dispatch(mounted.canvas, "pointerup", { ...touch, clientX: 203, clientY: 302 })
    })
    await flush()

    expect(ipcMock.sent).toEqual([
      { PointerMove: { x: 203, y: 302 } },
      { Button: { button: "Left", pressed: true } },
      { Button: { button: "Left", pressed: false } },
    ])
  })

  it("follows only the first finger and ignores a second one", async () => {
    const mounted = await mountLiveControlledViewer()
    root = mounted.root
    const first = { pointerType: "touch", pointerId: 1, button: 0 }
    const second = { pointerType: "touch", pointerId: 2, button: 0 }

    act(() => {
      harness.dispatch(mounted.canvas, "pointerdown", { ...first, clientX: 100, clientY: 400 })
      harness.dispatch(mounted.canvas, "pointerdown", { ...second, clientX: 300, clientY: 400 })
      harness.dispatch(mounted.canvas, "pointermove", { ...second, clientX: 300, clientY: 100 })
      harness.dispatch(mounted.canvas, "pointerup", { ...second, clientX: 300, clientY: 100 })
      harness.dispatch(mounted.canvas, "pointermove", { ...first, clientX: 100, clientY: 280 })
      harness.dispatch(mounted.canvas, "pointerup", { ...first, clientX: 100, clientY: 280 })
    })
    await flush()

    expect(ipcMock.sent).toEqual([{ PointerMove: { x: 100, y: 280 } }, { Scroll: "Down" }])
  })
})
