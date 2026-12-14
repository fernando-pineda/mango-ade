import { describe, expect, it } from "vitest"

import { claimLiveSlot, GRANTS_PER_FRAME, liveSlots, MAX_LIVE_CODE, rebalanceLiveSlots, releaseLiveSlot, setLiveRanks } from "./live-slots"

function settle() {
  for (let frame = 0; frame < 40; frame += 1) rebalanceLiveSlots()
}

describe("live code slots", () => {
  it("grants a few frames per animation frame up to the cap and keeps the closest pages", () => {
    const keys = Array.from({ length: MAX_LIVE_CODE + 6 }, (_, at) => `n${String(at)}`)
    keys.forEach((key, at) => {
      claimLiveSlot(key, at < 10 ? 99 : 1)
    })
    rebalanceLiveSlots()
    expect(liveSlots()).toHaveLength(GRANTS_PER_FRAME)
    setLiveRanks(new Map([[1, 0], [99, 1]]))
    settle()
    expect(liveSlots()).toHaveLength(MAX_LIVE_CODE)
    expect(liveSlots().filter((key) => Number(key.slice(1)) >= 10)).toHaveLength(MAX_LIVE_CODE - 4)
    setLiveRanks(new Map([[99, 0], [1, 1]]))
    settle()
    for (let at = 0; at < 10; at += 1) expect(liveSlots()).toContain(`n${String(at)}`)
    keys.forEach((key, at) => {
      releaseLiveSlot(key, at < 10 ? 99 : 1)
    })
    settle()
    expect(liveSlots()).toHaveLength(0)
  })

  it("keeps every HTML layer of a five-screen project live at once", () => {
    const keys = Array.from({ length: 24 }, (_, at) => `kora${String(at)}`)
    keys.forEach((key, at) => {
      claimLiveSlot(key, at % 5)
    })
    settle()
    expect(liveSlots()).toHaveLength(24)
    keys.forEach((key, at) => {
      releaseLiveSlot(key, at % 5)
    })
    settle()
  })

  it("counts holders so the canvas and the preview share one frame", () => {
    claimLiveSlot("shared", 1)
    claimLiveSlot("shared", null)
    settle()
    releaseLiveSlot("shared", null)
    settle()
    expect(liveSlots()).toEqual(["shared"])
    releaseLiveSlot("shared", 1)
    settle()
    expect(liveSlots()).toEqual([])
  })

  it("drops the preview priority once the preview closes", () => {
    const far = Array.from({ length: MAX_LIVE_CODE }, (_, at) => `far${String(at)}`)
    setLiveRanks(new Map([[1, 0], [2, 5]]))
    for (const key of far) {
      claimLiveSlot(key, 2)
      claimLiveSlot(key, null)
    }
    claimLiveSlot("near", 1)
    settle()
    expect(liveSlots()).not.toContain("near")
    for (const key of far) releaseLiveSlot(key, null)
    settle()
    expect(liveSlots()).toContain("near")
    for (const key of far) releaseLiveSlot(key, 2)
    releaseLiveSlot("near", 1)
    settle()
  })
})
