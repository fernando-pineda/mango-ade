import { describe, expect, it } from "vitest"

import type { PlaceSnapshot, Settings } from "@/lib/ipc"

import { machinesDot, placeAddress, placeChoices, placeDot, placeText } from "./place-status"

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
    expect(placeDot(targeted)).toBe("bg-accent-500")
    expect(placeText(targeted)).toBe("updating to 1.5.0")
    expect(placeText(untargeted)).toBe("updating")
    expect(placeChoices([targeted])).toEqual([{ value: "host", label: "vps · updating to 1.5.0", disabled: true }])
  })
})

describe("placeAddress", () => {
  const settings: Settings = {
    host: { address: "100.64.0.7:4433", name: "vps" },
    hosts: [
      { id: "host", address: "100.64.0.7:4433", name: "vps" },
      { id: "mac", address: "100.64.0.8:4433", name: "Mac" },
    ],
    hostError: null,
    localRemoteAccess: false,
    skillFolders: [],
    appVersion: "1.5.0",
    protocolVersion: 3,
  }

  it("resolves local and configured remote addresses", () => {
    expect(placeAddress("local", settings)).toBe("this computer")
    expect(placeAddress("host", settings)).toBe("100.64.0.7:4433")
    expect(placeAddress("mac", settings)).toBe("100.64.0.8:4433")
    expect(placeAddress("missing", settings)).toBe("not set")
  })

  it("falls back to the legacy host address for the host place", () => {
    expect(placeAddress("host", { ...settings, hosts: [] })).toBe("100.64.0.7:4433")
  })
})

describe("machines dot", () => {
  const connected = (place: string): PlaceSnapshot => ({ place, label: place, status: { kind: "connected", daemonVersion: "1", display: false }, sessions: [] })
  const lost = (place: string): PlaceSnapshot => ({ place, label: place, status: { kind: "lost", reason: "gone" }, sessions: [] })
  const invalid = (place: string): PlaceSnapshot => ({ place, label: place, status: { kind: "invalid", reason: "bad" }, sessions: [] })

  it("has no dot without machines", () => {
    expect(machinesDot([])).toBeNull()
  })

  it("is green when every machine is connected", () => {
    expect(machinesDot([connected("host"), connected("mac")])).toBe("bg-emerald-400")
  })

  it("is the transitional color when any machine is not connected", () => {
    expect(machinesDot([connected("host"), lost("mac")])).toBe("bg-accent-500")
  })

  it("is red when any machine is misconfigured", () => {
    expect(machinesDot([lost("host"), invalid("mac")])).toBe("bg-red-500")
  })
})
