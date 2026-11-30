import { describe, expect, it, vi } from "vitest"

import type { PlaceSnapshot } from "@/lib/ipc"

let push: (snapshot: PlaceSnapshot) => void = () => undefined

vi.mock("@/lib/ipc", () => ({
  onPlace: (listener: (snapshot: PlaceSnapshot) => void) => {
    push = listener
    return Promise.resolve(() => undefined)
  },
  loadPlaces: () => Promise.resolve([]),
}))

const { hasDisplay, startPlaces } = await import("@/state/places")

function host(status: PlaceSnapshot["status"]): PlaceSnapshot {
  return { place: "host", label: "vps", status, sessions: [] }
}

describe("places", () => {
  it("keeps a place's displays while its connection is lost", async () => {
    await startPlaces()
    push(host({ kind: "connected", daemonVersion: "1", display: true }))
    push(host({ kind: "lost", reason: "network" }))
    push(host({ kind: "connecting" }))
    expect(hasDisplay("host:4")).toBe(true)

    push(host({ kind: "connected", daemonVersion: "1", display: false }))
    expect(hasDisplay("host:4")).toBe(false)
  })
})
