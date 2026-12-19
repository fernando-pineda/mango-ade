// @vitest-environment jsdom
import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

vi.mock("./ipc", () => ({
  botAttachmentRange: vi.fn(),
  peerBots: vi.fn(() => Promise.resolve([])),
}))

import { buildReview } from "@/design/deliver"
import { sampleComment, sampleJourney } from "@/design/fixture"
import type { Journey } from "@/design/types"

import type { MessageDto, PartDto } from "./ipc"
import { UserMessage } from "./user-message"

const owner = { place: "host", bot: 1 }

function wideJourney(count: number): Journey {
  const journey = sampleJourney()
  const ids = Array.from({ length: count }, (_, index) => `s${String(index)}`)
  return {
    ...journey,
    screens: Object.fromEntries(ids.map((id) => [id, { title: id, platform: null, historical: false, versionLabel: null, variants: { light: { assetId: `x-${id}`, mime: "image/png", width: 390, height: 844, sha256: id }, dark: null } }])),
    graph: { ...journey.graph, nodes: ids.map((id, index) => ({ id, kind: "screen" as const, title: id, subtitle: null, x: index * 220, y: 0, width: 200, height: 487, state: null, screen: id })), edges: [] },
    branches: [],
  }
}

function messageOf(text: string, shots: readonly { nodeId: string; theme: string; mime: string }[]): MessageDto {
  const images: PartDto[] = shots.map((shot) => ({ type: "image", mimeType: shot.mime, name: `${shot.nodeId}-${shot.theme}.png`, data: "AAAA" }))
  return { id: 5, role: "user", parts: [{ type: "text", text }, ...images], sentAtMs: 1_700_000_000_000 }
}

let root: Root
let host: HTMLDivElement

function show(message: MessageDto) {
  act(() => {
    root.render(<UserMessage editable editing={false} hasLater={false} message={message} offline={false} owner={owner} onCancel={() => undefined} onEdit={() => undefined} onSave={() => undefined} />)
  })
}

function q(selector: string): HTMLElement {
  const found = host.querySelector<HTMLElement>(selector)
  if (found === null) throw new Error(`missing ${selector}`)
  return found
}

beforeEach(() => {
  Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true)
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

describe("design review card", () => {
  it("renders a batch as a header, a scrollable row per comment and a footer, with a pin on the matching capture", () => {
    const comments = [sampleComment({ id: 11, number: 1 }), sampleComment({ id: 12, number: 2, pin: null, targetNodeIds: ["email"], body: "Bigger CTA" })]
    const review = buildReview(sampleJourney(), comments, "light")
    show(messageOf(review.text, review.shots))
    const card = q("[data-review-card]")
    expect(card.querySelector("header")?.textContent).toContain("Design review · 2 updates")
    expect(card.querySelector("header")?.textContent).toContain("2 frames")
    expect(q("[data-review-list]").className).toContain("overflow-y-auto")
    expect(q("[data-review-list]").className).toContain("max-h-[240px]")
    expect(host.querySelectorAll("[data-review-comment]")).toHaveLength(2)
    const first = q('[data-review-comment="1"]')
    expect(first.textContent).toContain("#1 welcome · Dark · 42%, 80%")
    expect(first.textContent).toContain("Make the button larger")
    expect(first.querySelector("img")?.getAttribute("src")).toBe("data:image/png;base64,AAAA")
    const pin = first.querySelector<HTMLElement>("[data-review-pin]")
    expect([pin?.style.left, pin?.style.top, pin?.textContent]).toEqual(["42%", "80%", "1"])
    expect(q('[data-review-comment="2"]').querySelector("[data-review-pin]")).toBeNull()
    expect(card.querySelector("footer")?.textContent).toContain("Sign in")
    expect(card.querySelector("footer time")).not.toBeNull()
    expect(host.querySelector("p.rounded-2xl")).toBeNull()
  })

  it("shows the shot count and a N/A tile for comments past the eight image cap", () => {
    const journey = wideJourney(9)
    const comments = journey.graph.nodes.map((node, index) => sampleComment({ id: 30 + index, number: index + 1, pin: null, targetNodeIds: [node.id], body: `Note ${String(index + 1)}` }))
    const review = buildReview(journey, comments, "light")
    show(messageOf(review.text, review.shots))
    expect(q("[data-review-card] header").textContent).toContain("8/9 shots")
    expect(host.querySelectorAll('[data-review-tile="capture"]')).toHaveLength(8)
    const missing = q('[data-review-tile="missing"]')
    expect(missing.textContent).toBe("N/A")
    expect(missing.closest("[data-review-comment]")?.textContent).toContain("no capture (cap 8)")
  })

  it("renders a legacy single comment with its number", () => {
    const review = buildReview(sampleJourney(), [sampleComment({ number: 3 })], "dark")
    show(messageOf(review.text, review.shots))
    expect(q("[data-review-card] header").textContent).toContain("Design review · #3")
    expect(q("[data-review-pin]").textContent).toBe("3")
  })

  it("leaves other user messages untouched, including text that merely quotes a review", () => {
    const review = buildReview(sampleJourney(), [sampleComment()], "dark")
    show(messageOf(`Look at this: ${review.text}`, review.shots))
    expect(host.querySelector("[data-review-card]")).toBeNull()
    expect(host.querySelector('[data-message="user"] p')?.textContent).toContain("Look at this")
    show({ id: 6, role: "user", parts: [{ type: "text", text: "Plain message" }], sentAtMs: 1 })
    expect(host.querySelector("[data-review-card]")).toBeNull()
  })
})
