import { describe, expect, it } from "vitest"

import type { PlaceSnapshot } from "@/lib/ipc"

import { placeChoices, placeDot, placeText } from "./place-status"

describe("place choices", () => {
  it("disables a place that is not connected and names its state", () => {
    const places: PlaceSnapshot[] = [
      { place: "host", label: "vps", status: { kind: "unreachable", reason: "connection refused" }, sessions: [] },
      { place: "local", label: "mac", status: { kind: "connected", daemonVersion: "1.0.0", display: false }, sessions: [] },
    ]
    expect(placeChoices(places)).toEqual([
      { value: "host", label: "vps · unreachable", disabled: true },
      { value: "local", label: "mac", disabled: false },
    ])
  })

  it("says Local is not running when its daemon is unreachable", () => {
    const local: PlaceSnapshot = { place: "local", label: "mac", status: { kind: "unreachable", reason: "gone" }, sessions: [] }
    expect(placeChoices([local])).toEqual([{ value: "local", label: "mac · not running", disabled: true }])
  })

  it("treats an updating daemon as a calm primary state", () => {
    const targeted: PlaceSnapshot = {
      place: "host",
      label: "vps",
      status: { kind: "updating", targetVersion: "1.5.0" },
      sessions: [],
    }
    const untargeted: PlaceSnapshot = {
      place: "local",
      label: "mac",
      status: { kind: "updating", targetVersion: null },
      sessions: [],
    }
    expect(placeDot(targeted)).toBe("bg-primary")
    expect(placeText(targeted)).toBe("updating to 1.5.0")
    expect(placeText(untargeted)).toBe("updating")
    expect(placeChoices([targeted])).toEqual([{ value: "host", label: "vps · updating to 1.5.0", disabled: true }])
  })
})
