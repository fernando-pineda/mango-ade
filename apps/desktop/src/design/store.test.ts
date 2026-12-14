import { beforeEach, describe, expect, it, vi } from "vitest"

vi.mock("./ipc", () => ({ getJourney: vi.fn(), listComments: vi.fn() }))

import { sampleComment, sampleJourney } from "./fixture"
import * as ipc from "./ipc"
import { designStore, handleEvent, openJourney, selectFrame, selectFrames, setMode, startBulk, startPin, update } from "./store"
import type { DesignComment, Journey } from "./types"

function deferred<T>() {
  let resolve: (value: T) => void = () => undefined
  const promise = new Promise<T>((done) => {
    resolve = done
  })
  return { promise, resolve }
}

beforeEach(() => {
  update(() => ({ place: "local", journey: sampleJourney(), journeys: [], comments: [], selection: [], draft: null, thread: null, mode: "comment" }))
})

describe("design store", () => {
  it("selects one frame, toggles with shift and merges marquee selections", () => {
    selectFrame("welcome", false)
    selectFrame("email", true)
    expect(designStore.get().selection).toEqual(["welcome", "email"])
    selectFrame("welcome", true)
    expect(designStore.get().selection).toEqual(["email"])
    selectFrames(["welcome", "email"], true)
    expect(designStore.get().selection).toEqual(["email", "welcome"])
    startBulk()
    expect(designStore.get().draft).toEqual({ kind: "bulk", nodeIds: ["email", "welcome"] })
  })

  it("rounds pin positions and drops a pending pin when switching to select mode", () => {
    startPin("welcome", 42.345, 120)
    expect(designStore.get().draft).toEqual({ kind: "pin", nodeId: "welcome", xPct: 42.3, yPct: 100 })
    setMode("select")
    expect(designStore.get().draft).toBeNull()
  })

  it("applies live comment and journey events", () => {
    handleEvent({ comment_added: sampleComment() })
    expect(designStore.get().comments).toHaveLength(1)
    handleEvent({ comment_resolved: sampleComment({ status: "resolved" }) })
    expect(designStore.get().comments[0]?.status).toBe("resolved")
    handleEvent({ comment_added: sampleComment({ id: 12, journeyId: 99 }) })
    expect(designStore.get().comments).toHaveLength(1)
    handleEvent({ comment_deleted: { journey: 7, comment: 11 } })
    expect(designStore.get().comments).toEqual([])
    handleEvent({ journey_created: { id: 8, title: "B", subtitle: null, platform: "mobile", authorBotId: null, authorPlace: null, screenCount: 1, openComments: 0, createdAtMs: 5, updatedAtMs: 5 } })
    expect(designStore.get().journeys?.map((item) => item.id)).toEqual([8])
    handleEvent({ journey_deleted: 7 })
    expect(designStore.get().journey).toBeNull()
  })

  it("ignores a journey response that a newer open superseded", async () => {
    const slow = deferred<Journey>()
    vi.mocked(ipc.getJourney).mockImplementation((_place, id) => (id === 7 ? slow.promise : Promise.resolve({ ...sampleJourney(), id: 8, title: "Later" })))
    vi.mocked(ipc.listComments).mockResolvedValue([])
    const first = openJourney(7)
    await openJourney(8)
    slow.resolve(sampleJourney())
    await first
    expect(designStore.get().journey?.title).toBe("Later")
  })

  it("keeps newer local comments and only live frames when the open journey refreshes", async () => {
    const fresh = sampleComment({ id: 12, number: 2, createdAtMs: Date.now() + 1000, updatedAtMs: Date.now() + 1000 })
    const resolved = sampleComment({ status: "resolved", updatedAtMs: 50 })
    update(() => ({ comments: [resolved, fresh], selection: ["welcome", "gone"], draft: { kind: "pin", nodeId: "gone", xPct: 1, yPct: 1 } }))
    vi.mocked(ipc.getJourney).mockResolvedValue(sampleJourney())
    vi.mocked(ipc.listComments).mockResolvedValue([sampleComment({ updatedAtMs: 10 })] as DesignComment[])
    await openJourney(7)
    const state = designStore.get()
    expect(state.comments.map((comment) => [comment.id, comment.status])).toEqual([
      [11, "resolved"],
      [12, "open"],
    ])
    expect(state.selection).toEqual(["welcome"])
    expect(state.draft).toBeNull()
  })
})
