import { beforeEach, describe, expect, it, vi } from "vitest"

vi.mock("./ipc", () => ({
  addComment: vi.fn(),
  getAsset: vi.fn(),
  markDelivered: vi.fn(),
  updateJourney: vi.fn(),
  exportFramesPng: vi.fn(),
}))
vi.mock("@/bots/chat-store", async () => {
  const { createStore } = await import("@/lib/store")
  return { chatsStore: createStore(new Map()), steerChat: vi.fn(() => Promise.resolve()), steersNext: vi.fn(() => false), sendChat: vi.fn(() => Promise.resolve()) }
})

import { chatsStore, steerChat, steersNext, sendChat, type BotChatState } from "@/bots/chat-store"

import { buildReview, frameShots, pendingUpdates, resendComment, sendUpdates, submitComment } from "./deliver"
import { sampleComment, sampleJourney } from "./fixture"
import * as ipc from "./ipc"
import { designStore, update } from "./store"
import type { Journey } from "./types"

beforeEach(() => {
  vi.clearAllMocks()
  vi.mocked(steersNext).mockReturnValue(false)
  update(() => ({ place: "local", journey: sampleJourney(), comments: [], selection: ["welcome", "email"], draft: null, notice: null, error: null }))
  vi.mocked(ipc.getAsset).mockImplementation((_place, _journey, asset) => Promise.resolve({ asset: { id: asset, mime: "image/png", width: 390, height: 844, size: 3 }, bytes: `bytes-${asset}` }))
})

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

describe("comment delivery", () => {
  it("describes a pinned comment with frame, pin, theme and the tools to finish it", () => {
    const { text } = buildReview(sampleJourney(), [sampleComment()], "dark")
    expect(text).toContain('review comment #1 on journey "Sign in" (journey 7, comment 11)')
    expect(text).toContain('Frame: "welcome" (node welcome), pin at x 42%, y 80% of the screenshot, dark theme.')
    expect(text).toContain("Make the button larger")
    expect(text).toContain('design_update_journey {"journey": 7}')
    expect(text).toContain('design_resolve_comment {"journey": 7, "comment": 11}')
  })

  it("lists every frame of a bulk comment and picks each frame's capture", () => {
    const journey = sampleJourney()
    const bulk = sampleComment({ pin: null, targetNodeIds: ["welcome", "email"] })
    expect(buildReview(journey, [bulk], "light").text).toContain('Frames (2, light theme):\n- "welcome" (node welcome)\n- "email" (node email)')
    expect(frameShots(journey, ["welcome", "email", "method"], "dark")).toEqual([
      { nodeId: "welcome", title: "welcome", theme: "dark", missing: false, assetId: "a2", mime: "image/png" },
      { nodeId: "email", title: "email", theme: "light", missing: true, assetId: "b1", mime: "image/png" },
    ])
  })

  it("captures and labels a bulk comment in the theme it was saved in, whatever theme is active when sent", () => {
    const journey = sampleJourney()
    const savedDark = sampleComment({ pin: null, theme: "dark", targetNodeIds: ["welcome"] })
    const dark = buildReview(journey, [savedDark], "light")
    expect(dark.text).toContain("Frames (1, dark theme):")
    expect(dark.shots.map((shot) => shot.assetId)).toEqual(["a2"])
    const savedLight = sampleComment({ pin: null, theme: "light", targetNodeIds: ["welcome"] })
    const light = buildReview(journey, [savedLight], "dark")
    expect(light.text).toContain("Frames (1, light theme):")
    expect(light.shots.map((shot) => shot.assetId)).toEqual(["a1"])
  })

  it("falls back to the active theme for a bulk comment saved without one", () => {
    const legacy = sampleComment({ pin: null, theme: null, targetNodeIds: ["welcome"] })
    const review = buildReview(sampleJourney(), [legacy], "dark")
    expect(review.text).toContain("Frames (1, dark theme):")
    expect(review.shots.map((shot) => shot.assetId)).toEqual(["a2"])
  })

  it("keeps the pin theme authoritative over the comment theme", () => {
    const pinned = sampleComment({ theme: "light" })
    const review = buildReview(sampleJourney(), [pinned], "light")
    expect(review.text).toContain("dark theme.")
    expect(review.shots.map((shot) => shot.assetId)).toEqual(["a2"])
  })

  it("names the frames whose screenshots did not fit in a single comment", () => {
    const journey = wideJourney(9)
    const comment = sampleComment({ pin: null, targetNodeIds: journey.graph.nodes.map((node) => node.id) })
    const review = buildReview(journey, [comment], "light")
    expect(review.shots).toHaveLength(8)
    expect(review.text).toContain("1 more frames have none: s8.")
  })

  it("only lists open owner comments that were never sent as pending updates, oldest first", () => {
    const comments = [
      sampleComment({ id: 3, number: 3 }),
      sampleComment({ id: 1, number: 1 }),
      sampleComment({ id: 2, number: 2, deliveredAtMs: 5 }),
      sampleComment({ id: 4, number: 4, status: "resolved" }),
      sampleComment({ id: 5, number: 5, author: "agent" }),
    ]
    expect(pendingUpdates(comments).map((comment) => comment.number)).toEqual([1, 3])
  })

  it("saves a comment as pending without sending anything to the agent", async () => {
    const saved = sampleComment()
    vi.mocked(ipc.addComment).mockResolvedValue(saved)
    await submitComment({ targetNodeIds: ["welcome"], pin: { nodeId: "welcome", xPct: 42, yPct: 80, theme: "dark" }, theme: "dark", body: "Make the button larger" }, 3)
    expect(ipc.addComment).toHaveBeenCalledWith("local", 7, { targetNodeIds: ["welcome"], pin: { nodeId: "welcome", xPct: 42, yPct: 80, theme: "dark" }, theme: "dark", body: "Make the button larger" })
    expect(ipc.updateJourney).not.toHaveBeenCalled()
    expect(sendChat).not.toHaveBeenCalled()
    expect(steerChat).not.toHaveBeenCalled()
    expect(ipc.markDelivered).not.toHaveBeenCalled()
    expect(designStore.get().comments[0]?.deliveredAtMs).toBeNull()
    expect(designStore.get().notice).toBe("Comment saved. Send updates to share it.")
  })

  it("remembers a newly picked author when saving", async () => {
    const journey = { ...sampleJourney(), authorBotId: null }
    update(() => ({ journey }))
    vi.mocked(ipc.updateJourney).mockResolvedValue({ ...journey, authorBotId: 5 })
    vi.mocked(ipc.addComment).mockResolvedValue(sampleComment({ pin: null, targetNodeIds: ["welcome", "email"] }))
    await submitComment({ targetNodeIds: ["welcome", "email"], pin: null, theme: "light", body: "Tighten spacing" }, 5)
    expect(ipc.updateJourney).toHaveBeenCalledWith("local", 7, { authorBotId: 5 })
    expect(designStore.get().journey?.authorBotId).toBe(5)
    expect(sendChat).not.toHaveBeenCalled()
    expect(designStore.get().selection).toEqual([])
  })

  it("sends every pending comment in one message with an ordered image legend and marks all delivered", async () => {
    const comments = [
      sampleComment({ id: 11, number: 1 }),
      sampleComment({ id: 12, number: 2, pin: null, targetNodeIds: ["welcome", "email"], body: "Tighten spacing" }),
      sampleComment({ id: 13, number: 3, body: "Same frame again" }),
    ]
    vi.mocked(ipc.markDelivered).mockImplementation((_place, _journey, id) => Promise.resolve({ ...sampleComment({ id }), deliveredAtMs: 9 }))
    await sendUpdates(comments, "light", 3, "Builder")
    expect(sendChat).toHaveBeenCalledTimes(1)
    const [place, bot, outgoing] = vi.mocked(sendChat).mock.calls[0] ?? []
    expect([place, bot]).toEqual(["local", 3])
    expect(outgoing?.images).toEqual([
      { mimeType: "image/png", name: "welcome-dark.png", dataBase64: "bytes-a2" },
      { mimeType: "image/png", name: "welcome-light.png", dataBase64: "bytes-a1" },
      { mimeType: "image/png", name: "email-light.png", dataBase64: "bytes-b1" },
    ])
    const text = outgoing?.text ?? ""
    expect(text).toContain('Mango Design review updates (3 comments) on journey "Sign in" (journey 7).')
    expect(text).toContain('Attached images:\n1. welcome-dark.png — "welcome" (node welcome, dark theme) -> comments #1, #3\n2. welcome-light.png — "welcome" (node welcome, light theme) -> comment #2\n3. email-light.png — "email" (node email, light theme) -> comment #2')
    expect(text).toContain("Comment #1 (comment 11)\nFrame: ")
    expect(text).toContain("Comment #2 (comment 12)\nFrames (2, light theme):")
    expect(text).toContain("Comment #3 (comment 13)")
    expect(text).toContain("design_resolve_comment")
    expect(ipc.markDelivered).toHaveBeenCalledTimes(3)
    expect(vi.mocked(ipc.markDelivered).mock.calls.map((call) => call[2])).toEqual([11, 12, 13])
    expect(designStore.get().notice).toBe("Sent 3 updates to Builder")
  })

  it("caps the attachments at eight and lists the remaining frames as not attached", () => {
    const journey = wideJourney(10)
    const comments = journey.graph.nodes.map((node, index) => sampleComment({ id: 20 + index, number: index + 1, pin: null, targetNodeIds: [node.id], body: `Note ${String(index + 1)}` }))
    const { text, shots } = buildReview(journey, comments, "light")
    expect(shots).toHaveLength(8)
    expect(text).toContain("8. s7-light.png")
    expect(text).not.toContain("9. s8-light.png")
    expect(text).toContain('Not attached (8-image cap):\n- "s8" (node s8, light theme) -> comment #9\n- "s9" (node s9, light theme) -> comment #10')
  })

  it("leaves every comment unsent and reports the error when the agent refuses the turn", async () => {
    vi.mocked(sendChat).mockRejectedValueOnce(new Error("the agent is still replying"))
    await sendUpdates([sampleComment(), sampleComment({ id: 12, number: 2 })], "light", 3, "Builder")
    expect(ipc.markDelivered).not.toHaveBeenCalled()
    expect(designStore.get().error).toBe("the agent is still replying")
    expect(designStore.get().busy).toBe(false)
  })

  it("asks for an agent instead of sending when the journey has none", async () => {
    await sendUpdates([sampleComment()], "light", null, null)
    expect(sendChat).not.toHaveBeenCalled()
    expect(ipc.markDelivered).not.toHaveBeenCalled()
    expect(designStore.get().error).toBe("Pick an agent in a comment before sending updates.")
  })

  it("queues behind a busy agent", async () => {
    vi.mocked(steersNext).mockReturnValue(true)
    vi.mocked(ipc.markDelivered).mockResolvedValue({ ...sampleComment(), deliveredAtMs: 9 })
    await sendUpdates([sampleComment({ pin: null, targetNodeIds: ["welcome", "email"] })], "light", 5, "Pixel")
    expect(sendChat).not.toHaveBeenCalled()
    expect(vi.mocked(steerChat).mock.calls[0]?.[2].images.map((image) => image.name)).toEqual(["welcome-light.png", "email-light.png"])
  })

  it("marks the comment sent once the agent starts replying, before the turn ends", async () => {
    vi.mocked(sendChat).mockReturnValueOnce(new Promise(() => undefined))
    vi.mocked(ipc.markDelivered).mockResolvedValue({ ...sampleComment(), deliveredAtMs: 9 })
    const sending = resendComment(sampleComment({ pin: { nodeId: "welcome", xPct: 1, yPct: 1, theme: "dark" } }), "light", 3, "Builder")
    await vi.waitFor(() => {
      expect(sendChat).toHaveBeenCalled()
    })
    expect(ipc.markDelivered).not.toHaveBeenCalled()
    chatsStore.set(new Map([["local:3", { status: "streaming" } as BotChatState]]))
    await sending
    expect(vi.mocked(sendChat).mock.calls[0]?.[2].images.map((image) => image.name)).toEqual(["welcome-dark.png"])
    expect(ipc.markDelivered).toHaveBeenCalledWith("local", 7, 11)
    expect(designStore.get().notice).toBe("Sent to Builder")
  })
})
