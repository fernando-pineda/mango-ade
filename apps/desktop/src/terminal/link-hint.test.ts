import type { IBufferRange } from "@xterm/xterm"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

import { linkHint, type LinkHintTerminal, type MediaPreviewSource } from "./link-hint"

type Listener = (event: FakeEvent) => void

type FakeEvent = {
  type: string
  metaKey?: boolean
  ctrlKey?: boolean
}

class FakeElement {
  readonly tagName: string
  className = ""
  hidden = false
  textContent: string | null = null
  dataset: Record<string, string> = {}
  style: Record<string, string> = {}
  children: FakeElement[] = []
  attributes = new Map<string, string>()
  clientWidth = 800
  clientHeight = 400
  offsetHeight = 24
  rectWidth = 140
  rectHeight = 24
  src = ""
  alt = ""
  muted = false
  defaultMuted = false
  autoplay = false
  loop = false
  playsInline = false
  paused = true
  pauseCalls = 0
  loadCalls = 0
  removed = false
  private listeners = new Map<string, Set<Listener>>()

  constructor(tagName: string) {
    this.tagName = tagName.toUpperCase()
  }

  append(...nodes: (FakeElement | string)[]) {
    for (const node of nodes) {
      if (typeof node === "string") {
        this.textContent = (this.textContent ?? "") + node
      } else {
        this.children.push(node)
      }
    }
  }

  replaceChildren(...nodes: (FakeElement | string)[]) {
    this.children = []
    this.append(...nodes)
  }

  remove() {
    this.removed = true
  }

  setAttribute(name: string, value: string) {
    this.attributes.set(name, value)
    if (name === "src") this.src = value
  }

  removeAttribute(name: string) {
    this.attributes.delete(name)
    if (name === "src") this.src = ""
  }

  getAttribute(name: string): string | null {
    return this.attributes.get(name) ?? null
  }

  querySelector(selector: string): FakeElement | null {
    const classMatch = selector.startsWith(".") ? selector.slice(1) : null
    const slotMatch = /^\[data-slot="([^"]+)"\]$/.exec(selector)?.[1] ?? null
    for (const child of this.children) {
      if (classMatch !== null && child.className.split(/\s+/).includes(classMatch)) return child
      if (slotMatch !== null && child.dataset.slot === slotMatch) return child
      if (child.tagName.toLowerCase() === selector.toLowerCase()) return child
      const nested = child.querySelector(selector)
      if (nested !== null) return nested
    }
    return null
  }

  addEventListener(type: string, listener: Listener) {
    let set = this.listeners.get(type)
    if (!set) {
      set = new Set()
      this.listeners.set(type, set)
    }
    set.add(listener)
  }

  removeEventListener(type: string, listener: Listener) {
    this.listeners.get(type)?.delete(listener)
  }

  dispatch(type: string, extra: Partial<FakeEvent> = {}) {
    const event: FakeEvent = { type, ...extra }
    for (const listener of [...(this.listeners.get(type) ?? [])]) listener(event)
  }

  getBoundingClientRect() {
    return { width: this.rectWidth, height: this.rectHeight }
  }

  pause() {
    this.paused = true
    this.pauseCalls += 1
  }

  load() {
    this.loadCalls += 1
  }
}

function deferred<T>() {
  let resolve: (value: T) => void = () => {}
  const promise = new Promise<T>((done) => {
    resolve = done
  })
  return { promise, resolve }
}

function makeFakeTerm(screen: FakeElement): LinkHintTerminal {
  const root = new FakeElement("div")
  root.append(screen)
  return {
    element: root,
    cols: 80,
    rows: 20,
    buffer: { active: { viewportY: 0 } },
  }
}

function rangeAt(x: number, y: number): IBufferRange {
  return { start: { x, y }, end: { x: x + 8, y } }
}

describe("linkHint media preview", () => {
  let screen: FakeElement
  let windowListeners: Map<string, Set<Listener>>

  beforeEach(() => {
    screen = new FakeElement("div")
    screen.className = "xterm-screen"
    windowListeners = new Map()

    vi.stubGlobal("HTMLElement", FakeElement)
    vi.stubGlobal("document", {
      createElement: (tag: string) => new FakeElement(tag),
    })
    vi.stubGlobal("window", {
      addEventListener: (type: string, listener: Listener) => {
        let set = windowListeners.get(type)
        if (!set) {
          set = new Set()
          windowListeners.set(type, set)
        }
        set.add(listener)
      },
      removeEventListener: (type: string, listener: Listener) => {
        windowListeners.get(type)?.delete(listener)
      },
    })
  })

  afterEach(() => {
    vi.unstubAllGlobals()
  })

  function emitWindow(type: string, event: Partial<FakeEvent> = {}) {
    const payload: FakeEvent = { type, ...event }
    for (const listener of [...(windowListeners.get(type) ?? [])]) listener(payload)
  }

  function hoverBox(): FakeElement {
    const el = screen.querySelector(".xterm-hover")
    if (!el) throw new Error("missing .xterm-hover")
    return el
  }

  it("keeps compact tooltip without loading media when modifier is not held", () => {
    const term = makeFakeTerm(screen)
    const hint = linkHint(term)
    const media: MediaPreviewSource = {
      getCached: vi.fn(() => ({ kind: "image" as const, url: "blob:img/1", bytes: 42 })),
      load: vi.fn(() => Promise.resolve(null)),
    }

    hint.show(rangeAt(1, 2), "Show in Files", { modifier: false, media })
    const box = hoverBox()
    expect(box.hidden).toBe(false)
    expect(box.querySelector("img")).toBeNull()
    expect(box.querySelector("video")).toBeNull()
    expect(media.getCached).not.toHaveBeenCalled()
    expect(media.load).not.toHaveBeenCalled()
    hint.dispose()
  })

  it("shows preloaded image immediately on modifier+hover without loading state", () => {
    const term = makeFakeTerm(screen)
    const hint = linkHint(term)
    const media: MediaPreviewSource = {
      getCached: () => ({ kind: "image", url: "blob:img/cached", bytes: 100 }),
      load: vi.fn(() => Promise.resolve(null)),
    }

    hint.show(rangeAt(1, 2), "Show in Files", { modifier: true, media })
    const box = hoverBox()
    const img = box.querySelector("img")
    expect(img).not.toBeNull()
    expect(img?.src).toBe("blob:img/cached")
    expect(box.textContent ?? "").not.toContain("Loading preview")
    expect(media.load).not.toHaveBeenCalled()
    hint.dispose()
  })

  it("shows loading placeholder then swaps in video and cleans up decoder on hide", async () => {
    const term = makeFakeTerm(screen)
    const hint = linkHint(term)
    const gate = deferred<{ kind: "video"; url: string; bytes: number } | null>()
    const media: MediaPreviewSource = {
      getCached: () => null,
      load: () => gate.promise,
    }

    hint.show(rangeAt(1, 2), "Show in Files", { modifier: true, media })
    const box = hoverBox()
    expect(box.querySelector('[data-slot="media-loading"]')).not.toBeNull()

    gate.resolve({ kind: "video", url: "blob:vid/1", bytes: 2048 })
    await Promise.resolve()
    await Promise.resolve()

    const video = box.querySelector("video")
    expect(video).not.toBeNull()
    expect(video?.src).toBe("blob:vid/1")
    expect(video?.muted).toBe(true)
    expect(video?.defaultMuted).toBe(true)
    expect(video?.autoplay).toBe(true)
    expect(video?.loop).toBe(true)
    expect(video?.playsInline).toBe(true)

    hint.hide()
    expect(box.hidden).toBe(true)
    expect(video?.pauseCalls).toBeGreaterThanOrEqual(1)
    expect(video?.src).toBe("")
    expect(video?.loadCalls).toBeGreaterThanOrEqual(1)
    hint.dispose()
  })

  it("ignores stale async resolution after hide() or modifier release", async () => {
    const term = makeFakeTerm(screen)
    const hint = linkHint(term)
    const gate = deferred<{ kind: "image"; url: string; bytes: number } | null>()
    const media: MediaPreviewSource = {
      getCached: () => null,
      load: () => gate.promise,
    }

    hint.show(rangeAt(1, 2), "Show in Files", { modifier: true, media })
    emitWindow("keyup", { ctrlKey: false })
    const box = hoverBox()
    expect(box.querySelector('[data-slot="media-loading"]')).toBeNull()

    gate.resolve({ kind: "image", url: "blob:img/late", bytes: 50 })
    await Promise.resolve()
    await Promise.resolve()
    expect(box.querySelector("img")).toBeNull()

    hint.show(rangeAt(1, 2), "Show in Files", { modifier: true, media })
    hint.hide()
    expect(box.hidden).toBe(true)
    hint.dispose()
  })

  it("expands on modifier keydown while already hovering and collapses on blur", () => {
    const term = makeFakeTerm(screen)
    const hint = linkHint(term)
    const media: MediaPreviewSource = {
      getCached: () => ({ kind: "image", url: "blob:img/toggle", bytes: 80 }),
      load: () => Promise.resolve(null),
    }

    hint.show(rangeAt(1, 2), "Show in Files", { modifier: false, media })
    const box = hoverBox()
    expect(box.querySelector("img")).toBeNull()

    emitWindow("keydown", { ctrlKey: true })
    expect(box.querySelector("img")?.src).toBe("blob:img/toggle")

    emitWindow("blur")
    expect(box.querySelector("img")).toBeNull()
    expect(box.hidden).toBe(false)
    hint.dispose()
  })

  it("collapses preview cleanly when media fails to decode or load returns null", async () => {
    const term = makeFakeTerm(screen)
    const hint = linkHint(term)
    const gate = deferred<{ kind: "image"; url: string; bytes: number } | null>()
    const media: MediaPreviewSource = {
      getCached: () => null,
      load: () => gate.promise,
    }

    hint.show(rangeAt(1, 2), "Show in Files", { modifier: true, media })
    const box = hoverBox()
    expect(box.querySelector('[data-slot="media-loading"]')).not.toBeNull()

    gate.resolve(null)
    await Promise.resolve()
    await Promise.resolve()
    expect(box.querySelector('[data-slot="media-loading"]')).toBeNull()
    expect(box.querySelector("img")).toBeNull()
    expect(box.hidden).toBe(false)

    const brokenMedia: MediaPreviewSource = {
      getCached: () => ({ kind: "image", url: "blob:img/broken", bytes: 10 }),
      load: () => Promise.resolve(null),
    }
    hint.show(rangeAt(1, 2), "Show in Files", { modifier: true, media: brokenMedia })
    const img = box.querySelector("img")
    expect(img).not.toBeNull()
    img?.dispatch("error")
    expect(box.querySelector("img")).toBeNull()
    expect(box.hidden).toBe(false)
    hint.dispose()
  })

  it("flips tooltip above link and clamps within screen bounds when media expands near bottom-right", () => {
    const term = makeFakeTerm(screen)
    const hint = linkHint(term)
    const box = hoverBox()
    const media: MediaPreviewSource = {
      getCached: () => ({ kind: "image", url: "blob:img/big", bytes: 500 }),
      load: () => Promise.resolve(null),
    }

    box.offsetHeight = 200
    box.rectHeight = 200
    box.rectWidth = 300
    hint.show(rangeAt(75, 18), "Show in Files", { modifier: true, media })

    const topPx = Number.parseFloat(box.style.top ?? "")
    const leftPx = Number.parseFloat(box.style.left ?? "")
    expect(topPx).toBeGreaterThanOrEqual(0)
    expect(topPx + 200).toBeLessThanOrEqual(screen.clientHeight)
    expect(leftPx).toBeGreaterThanOrEqual(0)
    expect(leftPx + 300).toBeLessThanOrEqual(screen.clientWidth)

    box.offsetHeight = 240
    box.rectHeight = 240
    box.querySelector("img")?.dispatch("load")
    const updatedTop = Number.parseFloat(box.style.top ?? "")
    expect(updatedTop + 240).toBeLessThanOrEqual(screen.clientHeight)
    hint.dispose()
  })

  it("detaches window listeners on dispose()", () => {
    const term = makeFakeTerm(screen)
    const hint = linkHint(term)
    expect(windowListeners.get("keydown")?.size ?? 0).toBeGreaterThan(0)
    hint.dispose()
    expect(windowListeners.get("keydown")?.size ?? 0).toBe(0)
    expect(windowListeners.get("keyup")?.size ?? 0).toBe(0)
    expect(windowListeners.get("blur")?.size ?? 0).toBe(0)
  })
})
