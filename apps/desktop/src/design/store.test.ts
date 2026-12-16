import { beforeEach, describe, expect, it, vi } from "vitest"

vi.mock("./ipc", () => ({ getJourney: vi.fn(), listComments: vi.fn(), listJourneys: vi.fn(), deleteJourney: vi.fn() }))

import { sampleComment, sampleJourney, sampleSummary } from "./fixture"
import * as ipc from "./ipc"
import { designStore, handleEvent, openJourney, removeJourney, resync, selectFrame, selectFrames, setMode, setPlace, startBulk, startPin, update } from "./store"
import type { DesignComment, Journey, JourneySummary } from "./types"

function deferred<T>() {
  let resolve: (value: T) => void = () => undefined
  let reject: (reason: unknown) => void = () => undefined
  const promise = new Promise<T>((done, fail) => {
    resolve = done
    reject = fail
  })
  return { promise, resolve, reject }
}

beforeEach(() => {
  update(() => ({ place: "local", journey: sampleJourney(), journeys: [], comments: [], selection: [], expanded: [], draft: null, thread: null, mode: "comment", drawer: false, detail: null, palette: false, error: null, notice: null }))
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
    handleEvent({ journey_created: sampleSummary(8) })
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

  it("resync drops an active journey deleted externally without a stale error", async () => {
    vi.mocked(ipc.listJourneys).mockResolvedValue([])
    update(() => ({ journeys: [], expanded: ["auth"], drawer: true, palette: true, detail: "welcome", error: "no journey 7" }))
    await resync()
    const state = designStore.get()
    expect(state.journey).toBeNull()
    expect(state.journeys).toEqual([])
    expect(state.comments).toEqual([])
    expect(state.selection).toEqual([])
    expect(state.expanded).toEqual([])
    expect(state.draft).toBeNull()
    expect(state.thread).toBeNull()
    expect(state.detail).toBeNull()
    expect(state.drawer).toBe(false)
    expect(state.palette).toBe(false)
    expect(state.error).toBeNull()
    expect(ipc.getJourney).not.toHaveBeenCalled()
  })

  it("resync refreshes the active journey when it still exists", async () => {
    vi.mocked(ipc.listJourneys).mockResolvedValue([sampleSummary(7)])
    vi.mocked(ipc.getJourney).mockResolvedValue({ ...sampleJourney(), updatedAtMs: 9 })
    vi.mocked(ipc.listComments).mockResolvedValue([])
    await resync()
    expect(designStore.get().journey?.updatedAtMs).toBe(9)
  })

  it("resync keeps the active journey when listing fails and refreshes it anyway", async () => {
    vi.mocked(ipc.listJourneys).mockRejectedValue("the daemon sent an unexpected response")
    vi.mocked(ipc.getJourney).mockResolvedValue(sampleJourney())
    vi.mocked(ipc.listComments).mockResolvedValue([])
    update(() => ({ journeys: [sampleSummary(7)] }))
    await resync()
    expect(designStore.get().error).toBe("the daemon sent an unexpected response")
    expect(designStore.get().journey?.id).toBe(7)
    expect(ipc.getJourney).toHaveBeenCalledTimes(1)
  })

  it("resync discards an in-flight open of a journey deleted externally", async () => {
    const slow = deferred<Journey>()
    vi.mocked(ipc.getJourney).mockReturnValue(slow.promise)
    vi.mocked(ipc.listComments).mockResolvedValue([])
    vi.mocked(ipc.listJourneys).mockResolvedValue([])
    const pending = openJourney(7)
    await resync()
    slow.resolve(sampleJourney())
    await pending
    expect(designStore.get().journey).toBeNull()
    expect(designStore.get().journeys).toEqual([])
    expect(designStore.get().error).toBeNull()
  })

  it("resync defers to a journey opened while the list refreshes", async () => {
    const list = deferred<JourneySummary[]>()
    const click = deferred<Journey>()
    vi.mocked(ipc.listJourneys).mockReturnValue(list.promise)
    vi.mocked(ipc.getJourney).mockImplementation((_place, id) => (id === 7 ? Promise.resolve(sampleJourney()) : click.promise))
    vi.mocked(ipc.listComments).mockResolvedValue([])
    const syncing = resync()
    const opened = openJourney(8)
    list.resolve([sampleSummary(7), sampleSummary(8)])
    await syncing
    click.resolve({ ...sampleJourney(), id: 8, title: "Later" })
    await opened
    expect(designStore.get().journey?.title).toBe("Later")
  })

  it("ignores a missing-journey rejection from the previous place", async () => {
    const slow = deferred<Journey>()
    vi.mocked(ipc.getJourney).mockReturnValue(slow.promise)
    vi.mocked(ipc.listJourneys).mockResolvedValue([sampleSummary(7)])
    vi.mocked(ipc.listComments).mockResolvedValue([])
    const pending = openJourney(7)
    setPlace("remote")
    update(() => ({ journey: sampleJourney() }))
    slow.reject("no journey 7")
    await pending
    const state = designStore.get()
    expect(state.journey?.id).toBe(7)
    expect(state.journeys?.map((item) => item.id)).toEqual([7])
    expect(state.error).toBeNull()
  })

  it("deleting the only active journey clears it and cancels its in-flight open", async () => {
    const slow = deferred<Journey>()
    vi.mocked(ipc.getJourney).mockReturnValue(slow.promise)
    vi.mocked(ipc.listComments).mockResolvedValue([])
    update(() => ({ journeys: [sampleSummary(7)], expanded: ["auth"], drawer: true, palette: true, error: "no journey 7" }))
    const pending = openJourney(7)
    handleEvent({ journey_deleted: 7 })
    slow.resolve(sampleJourney())
    await pending
    const state = designStore.get()
    expect(state.journey).toBeNull()
    expect(state.journeys).toEqual([])
    expect(state.expanded).toEqual([])
    expect(state.drawer).toBe(false)
    expect(state.palette).toBe(false)
    expect(state.error).toBeNull()
  })

  it("removeJourney drops the active journey and keeps the remaining one listed", async () => {
    vi.mocked(ipc.deleteJourney).mockResolvedValue(undefined)
    const slow = deferred<Journey>()
    vi.mocked(ipc.getJourney).mockReturnValue(slow.promise)
    vi.mocked(ipc.listComments).mockResolvedValue([])
    update(() => ({ journeys: [sampleSummary(7), sampleSummary(8)] }))
    const pending = openJourney(7)
    await removeJourney(7)
    slow.resolve(sampleJourney())
    await pending
    const state = designStore.get()
    expect(state.journey).toBeNull()
    expect(state.journeys?.map((item) => item.id)).toEqual([8])
    expect(state.error).toBeNull()
  })

  it("openJourney on a missing active journey drops it without an error", async () => {
    vi.mocked(ipc.getJourney).mockRejectedValue("no journey 7")
    vi.mocked(ipc.listComments).mockResolvedValue([])
    update(() => ({ journeys: [sampleSummary(7)], drawer: true, palette: true, error: "no journey 7" }))
    await openJourney(7)
    const state = designStore.get()
    expect(state.journey).toBeNull()
    expect(state.journeys).toEqual([])
    expect(state.expanded).toEqual([])
    expect(state.drawer).toBe(false)
    expect(state.palette).toBe(false)
    expect(state.error).toBeNull()
  })

  it("openJourney on a missing background journey only removes it from the list", async () => {
    vi.mocked(ipc.getJourney).mockRejectedValue("no journey 8")
    vi.mocked(ipc.listComments).mockResolvedValue([])
    update(() => ({ journeys: [sampleSummary(7), sampleSummary(8)] }))
    await openJourney(8)
    const state = designStore.get()
    expect(state.journey?.id).toBe(7)
    expect(state.journeys?.map((item) => item.id)).toEqual([7])
    expect(state.error).toBeNull()
  })

  it("openJourney still reports unrelated failures", async () => {
    vi.mocked(ipc.getJourney).mockRejectedValue("design storage failed: disk full")
    vi.mocked(ipc.listComments).mockResolvedValue([])
    await openJourney(7)
    expect(designStore.get().error).toBe("design storage failed: disk full")
    expect(designStore.get().journey?.id).toBe(7)
  })

  it("removeJourney drops a journey the backend no longer knows", async () => {
    vi.mocked(ipc.deleteJourney).mockRejectedValue("no journey 7")
    update(() => ({ journeys: [sampleSummary(7)] }))
    await removeJourney(7)
    const state = designStore.get()
    expect(state.journeys).toEqual([])
    expect(state.journey).toBeNull()
    expect(state.error).toBeNull()
  })
})
