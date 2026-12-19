// @vitest-environment jsdom
import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest"

vi.mock("./ipc", () => ({
  assetUrl: (place: string, journey: number, asset: string) => `mangodesign://localhost/asset/${place}/${String(journey)}/${asset}`,
  watchDesign: vi.fn(() => Promise.resolve(() => undefined)),
  listJourneys: vi.fn(() => Promise.resolve([])),
  getJourney: vi.fn(),
  listComments: vi.fn(() => Promise.resolve([])),
  addComment: vi.fn(),
  getAsset: vi.fn(),
  markDelivered: vi.fn(),
  updateJourney: vi.fn(),
  deleteJourney: vi.fn(),
  exportFramesPng: vi.fn(),
}))
vi.mock("./export", () => ({ exportFrames: vi.fn(() => Promise.resolve()) }))
vi.mock("./deliver", async (importOriginal) => ({ ...(await importOriginal<typeof import("./deliver")>()), submitComment: vi.fn(() => Promise.resolve(null)), sendUpdates: vi.fn(() => Promise.resolve()) }))
vi.mock("@/bots/store", async (importOriginal) => ({ ...(await importOriginal<typeof import("@/bots/store")>()), refreshBots: vi.fn(() => Promise.resolve()) }))
vi.mock("@/components/application/agent-avatar/agent-avatar", () => ({ AgentAvatar: () => null }))

import type { Bot } from "@/bots/ipc"
import { botsStore } from "@/bots/store"
import { schemeStore } from "@/state/theme"

import { camera } from "./canvas"
import { sendUpdates, submitComment } from "./deliver"
import { exportFrames } from "./export"
import { sampleComment, sampleJourney, sampleSummary } from "./fixture"
import * as ipc from "./ipc"
import { JourneyReview } from "./journey-review"
import { designStore, removeJourney, update } from "./store"

const BOT = { id: 3, spec: { name: "Builder", avatar: { shape: "blob", color: "orange", eyes: null } } } as unknown as Bot

let host: HTMLDivElement
let root: Root

beforeAll(() => {
  globalThis.ResizeObserver = class {
    observe() {}
    disconnect() {}
    unobserve() {}
  }
  window.matchMedia = ((query: string) => ({ matches: false, media: query, addEventListener() {}, removeEventListener() {} })) as unknown as typeof window.matchMedia
  HTMLCanvasElement.prototype.getContext = () => null
  Element.prototype.setPointerCapture = () => undefined
  Element.prototype.hasPointerCapture = () => false
  Element.prototype.releasePointerCapture = () => undefined
  globalThis.CSS = { escape: (value: string) => value } as unknown as typeof CSS
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
})

beforeEach(() => {
  vi.clearAllMocks()
  botsStore.set(new Map([["local", { bots: [{ bot: BOT, replying: false }], providers: null, error: null, providersError: null }]]))
  update(() => ({ place: "local", journeys: [], journey: sampleJourney(), comments: [sampleComment()], mode: "comment", theme: "light", selection: [], expanded: [], draft: null, thread: null, drawer: false, detail: null, palette: false, minimap: true, notice: null, error: null }))
  host = document.createElement("div")
  document.body.append(host)
  root = createRoot(host)
})

afterEach(() => {
  act(() => {
    root.unmount()
  })
  host.remove()
})

function render(mobile = false) {
  act(() => {
    root.render(<JourneyReview mobile={mobile} />)
  })
}

function q(selector: string): HTMLElement {
  const element = host.querySelector<HTMLElement>(selector)
  if (element === null) throw new Error(`missing ${selector}`)
  return element
}

function rect(element: Element, box: { left: number; top: number; width: number; height: number }) {
  element.getBoundingClientRect = () => ({ ...box, x: box.left, y: box.top, right: box.left + box.width, bottom: box.top + box.height, toJSON: () => box })
}

function pointer(target: Element, type: string, x: number, y: number, extra: PointerEventInit = {}) {
  act(() => {
    target.dispatchEvent(new PointerEvent(type, { bubbles: true, clientX: x, clientY: y, pointerId: 1, pointerType: "mouse", button: 0, buttons: type === "pointerup" ? 0 : 1, ...extra }))
  })
}

function click(target: Element, x: number, y: number, extra: PointerEventInit = {}) {
  pointer(target, "pointerdown", x, y, extra)
  pointer(target, "pointerup", x, y, extra)
}

function press(key: string) {
  act(() => {
    window.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true }))
  })
}

describe("journey review canvas", () => {
  it("renders frames, decision, labelled and error edges, branch pill, minimap, zoom and a three-tool dock", () => {
    render()
    expect(host.querySelectorAll("[data-shot]")).toHaveLength(2)
    expect(q(".ujr-decision").textContent).toContain("Sign-in method?")
    expect(host.querySelectorAll(".ujr-edge")).toHaveLength(2)
    expect(host.querySelectorAll(".ujr-edge.is-error")).toHaveLength(1)
    expect(q(".ujr-edge-label").textContent).toBe("Continue")
    expect(q('[data-branch-trigger="auth"]').getAttribute("aria-expanded")).toBe("false")
    expect(host.querySelector("[data-minimap]")).not.toBeNull()
    expect(host.querySelector("[data-zoom-controls] [data-fit]")).not.toBeNull()
    const tools = [...host.querySelectorAll("[data-tool]")].map((tool) => tool.getAttribute("data-tool"))
    expect(tools).toEqual(["comment", "select", "send"])
    expect(q("[data-author-pill]").textContent).toContain("Builder")
    expect(q("[data-comments-toggle] .ujr-badge").textContent).toBe("1")
    expect(q('[data-pin="1"]').closest("[data-frame]")?.getAttribute("data-frame")).toBe("welcome")
  })

  it("swaps the custom cursor with the mode and keyboard shortcuts", () => {
    render()
    const canvas = q("[data-canvas]")
    expect(canvas.className).toContain("is-comment-mode")
    expect(canvas.style.cursor).toContain("data:image/svg+xml")
    expect(canvas.style.cursor).toContain("crosshair")
    press("v")
    expect(canvas.className).toContain("is-select-mode")
    expect(canvas.style.cursor).toContain(", default")
    press("c")
    expect(designStore.get().mode).toBe("comment")
  })

  it("drops a numbered pin where the frame was clicked and opens the composer for the author agent", () => {
    render()
    const shot = q('[data-shot="email"]')
    rect(shot, { left: 100, top: 200, width: 200, height: 400 })
    click(shot, 150, 500)
    expect(designStore.get().draft).toEqual({ kind: "pin", nodeId: "email", xPct: 25, yPct: 75 })
    expect(q("[data-draft-pin]").textContent).toBe("2")
    const composer = q("[data-composer]")
    expect(composer.textContent).toContain("Builder")
    const area = q("[data-composer] textarea")
    act(() => {
      Reflect.set(HTMLTextAreaElement.prototype, "value", "Bigger CTA", area)
      area.dispatchEvent(new Event("input", { bubbles: true }))
    })
    act(() => {
      q("[data-send-comment]").click()
    })
    expect(submitComment).toHaveBeenCalledWith({ targetNodeIds: ["email"], pin: { nodeId: "email", xPct: 25, yPct: 75, theme: "light" }, theme: "light", body: "Bigger CTA" }, 3)
    expect(q("[data-send-comment]").textContent).toBe("Save")
  })

  it("keeps Send updates disabled until a pending owner comment exists, then sends all of them as one batch", () => {
    update(() => ({ comments: [sampleComment({ deliveredAtMs: 5 })] }))
    render()
    const button = q('[data-tool="send"]') as HTMLButtonElement
    expect(button.disabled).toBe(true)
    expect(button.querySelector(".ujr-badge")).toBeNull()
    act(() => {
      update(() => ({ comments: [sampleComment({ id: 11, number: 1 }), sampleComment({ id: 12, number: 2 }), sampleComment({ id: 13, number: 3, status: "resolved" }), sampleComment({ id: 14, number: 4, author: "agent" })] }))
    })
    expect(button.disabled).toBe(false)
    expect(button.className).toContain("is-primary")
    expect(button.querySelector(".ujr-badge")?.textContent).toBe("2")
    act(() => {
      button.click()
    })
    expect(sendUpdates).toHaveBeenCalledTimes(1)
    const [sent, theme, bot, name] = vi.mocked(sendUpdates).mock.calls[0] ?? []
    expect(sent?.map((comment) => comment.number)).toEqual([1, 2])
    expect([theme, bot, name]).toEqual(["light", 3, "Builder"])
  })

  it("pins against the captures on screen when the theme follows the app scheme", () => {
    schemeStore.set("dark")
    update(() => ({ theme: null }))
    render()
    const shot = q('[data-shot="email"]')
    rect(shot, { left: 100, top: 200, width: 200, height: 400 })
    click(shot, 150, 500)
    const area = q("[data-composer] textarea")
    act(() => {
      Reflect.set(HTMLTextAreaElement.prototype, "value", "Dark CTA", area)
      area.dispatchEvent(new Event("input", { bubbles: true }))
    })
    act(() => {
      q("[data-send-comment]").click()
    })
    expect(submitComment).toHaveBeenCalledWith({ targetNodeIds: ["email"], pin: { nodeId: "email", xPct: 25, yPct: 75, theme: "dark" }, theme: "dark", body: "Dark CTA" }, 3)
  })

  it("selects frames by click, shift-click and marquee, then offers bulk comment and PNG export", () => {
    render()
    press("v")
    const canvas = q("[data-canvas]")
    rect(canvas, { left: 0, top: 0, width: 1000, height: 700 })
    click(q('[data-shot="welcome"]'), 10, 10)
    expect(designStore.get().selection).toEqual(["welcome"])
    click(q('[data-shot="email"]'), 10, 10, { shiftKey: true })
    expect(designStore.get().selection).toEqual(["welcome", "email"])
    expect(host.querySelectorAll(".ujr-shot.is-selected")).toHaveLength(2)
    expect(host.querySelectorAll(".ujr-check")).toHaveLength(2)
    expect(q("[data-bulk-comment]").textContent).toContain("Comment on 2 frames")
    act(() => {
      q("[data-export-png]").click()
    })
    expect(exportFrames).toHaveBeenCalledWith(["welcome", "email"], "light")
    act(() => {
      q("[data-bulk-comment]").click()
    })
    expect(q("[data-composer]").textContent).toContain("2 frames")
    press("Escape")
    act(() => {
      camera.set({ x: 0, y: 0, scale: 1 })
    })
    click(canvas, 5, 690)
    expect(designStore.get().selection).toEqual([])
    pointer(canvas, "pointerdown", 0, 0)
    pointer(canvas, "pointermove", 700, 600)
    expect(host.querySelector("[data-marquee]")).not.toBeNull()
    pointer(canvas, "pointerup", 700, 600)
    expect(designStore.get().selection).toEqual(["welcome", "email"])
    expect(host.querySelector("[data-marquee]")).toBeNull()
    act(() => {
      q("[data-clear-selection]").click()
    })
    expect(designStore.get().selection).toEqual([])
  })

  it("saves a bulk comment with the theme shown while writing it", () => {
    update(() => ({ theme: "dark", selection: ["welcome", "email"] }))
    render()
    act(() => {
      q("[data-bulk-comment]").click()
    })
    const area = q("[data-composer] textarea")
    act(() => {
      Reflect.set(HTMLTextAreaElement.prototype, "value", "Tighten spacing", area)
      area.dispatchEvent(new Event("input", { bubbles: true }))
    })
    act(() => {
      q("[data-send-comment]").click()
    })
    expect(submitComment).toHaveBeenCalledWith({ targetNodeIds: ["welcome", "email"], pin: null, theme: "dark", body: "Tighten spacing" }, 3)
  })

  it("switches every frame between light and dark captures and flags a missing theme", () => {
    render()
    expect((q('[data-shot="welcome"] img') as HTMLImageElement).src).toContain("/a1")
    act(() => {
      q('[data-theme-option="dark"]').click()
    })
    expect(q("[data-design-review]").dataset.theme).toBe("dark")
    expect((q('[data-shot="welcome"] img') as HTMLImageElement).src).toContain("/a2")
    expect(q('[data-shot="email"] .ujr-missing').textContent).toBe("No dark capture")
  })

  it("expands and collapses a branch under its screen", () => {
    render()
    act(() => {
      q('[data-branch-trigger="auth"]').click()
    })
    expect(q('[data-branch="auth"]').textContent).toContain("1 screen")
    expect(host.querySelector('[data-shot="error"]')).not.toBeNull()
    act(() => {
      q('[data-branch="auth"] button').click()
    })
    expect(host.querySelector('[data-shot="error"]')).toBeNull()
  })

  it("hides the minimap with M and opens the comments drawer and quick jump", () => {
    render()
    press("m")
    expect(q("[data-minimap]").className).toContain("is-hidden")
    act(() => {
      q("[data-comments-toggle]").click()
    })
    expect(q("[data-comments-drawer]").textContent).toContain("Make the button larger")
    act(() => {
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "k", metaKey: true }))
    })
    expect(document.body.querySelector("[data-palette]")).not.toBeNull()
  })

  it("renders the same canvas, tools and comment sheet on a 390 px phone", () => {
    Object.defineProperty(window, "innerWidth", { configurable: true, value: 390 })
    render(true)
    expect(q("[data-design-review]").className).toContain("is-mobile")
    expect([...host.querySelectorAll("[data-tool]")].map((tool) => tool.textContent)).toEqual(["CommentC", "Select framesV", "Send updates1"])
    expect(host.querySelectorAll("[data-shot]")).toHaveLength(2)
    act(() => {
      q("[data-comments-toggle]").click()
    })
    expect(host.querySelector("[data-comments-drawer]")).not.toBeNull()
  })

  it("returns to the empty home with a clean header when the only active journey is deleted", async () => {
    render()
    expect(host.querySelectorAll("[data-shot]")).toHaveLength(2)
    await act(async () => {
      await removeJourney(7)
    })
    expect(q("[data-design-home]").textContent).toContain("No journeys yet")
    expect(host.querySelector("[data-shot]")).toBeNull()
    expect(host.querySelector("[data-minimap]")).toBeNull()
    expect(host.querySelector("[data-zoom-controls]")).toBeNull()
    expect(q("[data-design-header] h1").textContent).toBe("Mango Design")
    expect(designStore.get().error).toBeNull()
  })

  it("falls back to the same empty home on mobile after deleting the active journey", async () => {
    render(true)
    expect(host.querySelectorAll("[data-shot]")).toHaveLength(2)
    await act(async () => {
      await removeJourney(7)
    })
    expect(q("[data-design-home]").textContent).toContain("No journeys yet")
    expect(host.querySelector("[data-shot]")).toBeNull()
    expect(q("[data-design-header] h1").textContent).toBe("Mango Design")
  })

  it("opens the remaining journey after the active one is deleted", async () => {
    update(() => ({ journeys: [sampleSummary(7), sampleSummary(8)] }))
    let list = [sampleSummary(7), sampleSummary(8)]
    vi.mocked(ipc.listJourneys).mockImplementation(() => Promise.resolve(list))
    vi.mocked(ipc.getJourney).mockImplementation((_place, id) => Promise.resolve({ ...sampleJourney(), id, title: id === 7 ? "Sign in" : "Other" }))
    render()
    expect(q("[data-design-header] h1").textContent).toBe("Sign in")
    await act(async () => {})
    list = [sampleSummary(8)]
    vi.mocked(ipc.getJourney).mockImplementation((_place, id) => (id === 7 ? Promise.reject(new Error("no journey 7")) : Promise.resolve({ ...sampleJourney(), id, title: "Other" })))
    await act(async () => {
      await removeJourney(7)
    })
    await act(async () => {})
    expect(q("[data-design-header] h1").textContent).toBe("Other")
    expect(host.querySelectorAll("[data-shot]")).toHaveLength(2)
    expect(designStore.get().error).toBeNull()
  })
})
