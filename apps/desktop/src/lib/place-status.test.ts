import { describe, expect, it } from "vitest"

import type { PlaceSnapshot, Settings } from "@/lib/ipc"

import { placeAddress, placeChoices, placeDot, placeText } from "./place-status"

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
