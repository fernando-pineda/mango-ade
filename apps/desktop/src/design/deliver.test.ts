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

import { agentMessage, frameShots, resendComment, submitComment } from "./deliver"
import { sampleComment, sampleJourney } from "./fixture"
import * as ipc from "./ipc"
import { designStore, update } from "./store"

beforeEach(() => {
  vi.clearAllMocks()
  vi.mocked(steersNext).mockReturnValue(false)
  update(() => ({ place: "local", journey: sampleJourney(), comments: [], selection: ["welcome", "email"], draft: null, notice: null, error: null }))
  vi.mocked(ipc.getAsset).mockImplementation((_place, _journey, asset) => Promise.resolve({ asset: { id: asset, mime: "image/png", width: 390, height: 844, size: 3 }, bytes: `bytes-${asset}` }))
})

describe("comment delivery", () => {
  it("describes a pinned comment with frame, pin, theme and the tools to finish it", () => {
    const text = agentMessage(sampleJourney(), sampleComment(), "dark")
    expect(text).toContain('review comment #1 on journey "Sign in" (journey 7, comment 11)')
    expect(text).toContain('Frame: "welcome" (node welcome), pin at x 42%, y 80% of the screenshot, dark theme.')
    expect(text).toContain("Make the button larger")
    expect(text).toContain('design_update_journey {"journey": 7}')
    expect(text).toContain('design_resolve_comment {"journey": 7, "comment": 11}')
  })

  it("lists every frame of a bulk comment and picks each frame's capture", () => {
    const journey = sampleJourney()
    const bulk = sampleComment({ pin: null, targetNodeIds: ["welcome", "email"] })
    expect(agentMessage(journey, bulk, "light")).toContain('Frames (2, light theme):\n- "welcome" (node welcome)\n- "email" (node email)')
    expect(frameShots(journey, ["welcome", "email", "method"], "dark")).toEqual([
      { nodeId: "welcome", title: "welcome", theme: "dark", missing: false, assetId: "a2", mime: "image/png" },
      { nodeId: "email", title: "email", theme: "light", missing: true, assetId: "b1", mime: "image/png" },
    ])
  })

  it("saves the comment, sends it with the frame screenshots to the author and marks it delivered", async () => {
    const saved = sampleComment()
    vi.mocked(ipc.addComment).mockResolvedValue(saved)
    vi.mocked(ipc.markDelivered).mockResolvedValue({ ...saved, deliveredAtMs: 9 })
    await submitComment({ targetNodeIds: ["welcome"], pin: { nodeId: "welcome", xPct: 42, yPct: 80, theme: "dark" }, body: "Make the button larger" }, "dark", 3, "Builder")
    expect(ipc.addComment).toHaveBeenCalledWith("local", 7, { targetNodeIds: ["welcome"], pin: { nodeId: "welcome", xPct: 42, yPct: 80, theme: "dark" }, body: "Make the button larger" })
    expect(ipc.updateJourney).not.toHaveBeenCalled()
    const [place, bot, outgoing] = vi.mocked(sendChat).mock.calls[0] ?? []
    expect([place, bot]).toEqual(["local", 3])
    expect(outgoing?.images).toEqual([{ mimeType: "image/png", name: "welcome-dark.png", dataBase64: "bytes-a2" }])
    expect(outgoing?.text).toContain("comment #1")
    expect(ipc.markDelivered).toHaveBeenCalledWith("local", 7, 11)
    expect(designStore.get().comments[0]?.deliveredAtMs).toBe(9)
    expect(designStore.get().notice).toBe("Sent to Builder")
  })

  it("remembers a newly picked author and queues behind a busy agent", async () => {
    const journey = { ...sampleJourney(), authorBotId: null }
    update(() => ({ journey }))
    vi.mocked(ipc.updateJourney).mockResolvedValue({ ...journey, authorBotId: 5 })
    vi.mocked(ipc.addComment).mockResolvedValue(sampleComment({ pin: null, targetNodeIds: ["welcome", "email"] }))
    vi.mocked(ipc.markDelivered).mockResolvedValue(sampleComment())
    vi.mocked(steersNext).mockReturnValue(true)
    await submitComment({ targetNodeIds: ["welcome", "email"], pin: null, body: "Tighten spacing" }, "light", 5, "Pixel")
    expect(ipc.updateJourney).toHaveBeenCalledWith("local", 7, { authorBotId: 5 })
    expect(sendChat).not.toHaveBeenCalled()
    expect(vi.mocked(steerChat).mock.calls[0]?.[2].images.map((image) => image.name)).toEqual(["welcome-light.png", "email-light.png"])
    expect(designStore.get().selection).toEqual([])
  })

  it("leaves the comment unsent when the agent refuses the turn", async () => {
    vi.mocked(ipc.addComment).mockResolvedValue(sampleComment())
    vi.mocked(sendChat).mockRejectedValueOnce(new Error("the agent is still replying"))
    await submitComment({ targetNodeIds: ["welcome"], pin: null, body: "Bigger" }, "light", 3, "Builder")
    expect(ipc.markDelivered).not.toHaveBeenCalled()
    expect(designStore.get().error).toBe("the agent is still replying")
    expect(designStore.get().comments[0]?.deliveredAtMs).toBeNull()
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
  })

  it("names the frames whose screenshots did not fit in the message", () => {
    expect(agentMessage(sampleJourney(), sampleComment({ pin: null }), "light", ["email"])).toContain("1 more frames have none: email.")
  })
})
