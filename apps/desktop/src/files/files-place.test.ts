import { describe, expect, it } from "vitest"

import type { FileEntry, PlaceSnapshot } from "@/lib/ipc"

import { fileActions, hasTransfers, shownPlace } from "./files-place"

const CONNECTED: PlaceSnapshot["status"] = { kind: "connected", daemonVersion: "1.0.0", display: false }

function snapshot(place: PlaceSnapshot["place"], status: PlaceSnapshot["status"]): PlaceSnapshot {
  return { place, label: place === "host" ? "vps" : "mac", status, sessions: [] }
}

function entry(kind: FileEntry["kind"], readable = true): FileEntry {
  return { name: "report.pdf", kind, size: 10, modifiedMs: 0, readable }
}

describe("shown place", () => {
  it("shows the remembered place when it is connected", () => {
    const places = [snapshot("host", CONNECTED), snapshot("local", CONNECTED)]
    expect(shownPlace(places, "host")?.place).toBe("host")
    expect(shownPlace(places, "local")?.place).toBe("local")
  })

  it("keeps the remembered Host while it connects, updates, or reconnects", () => {
    const states: PlaceSnapshot["status"][] = [
      { kind: "connecting" },
      { kind: "updating", targetVersion: "1.5.0" },
      { kind: "lost", reason: "reset" },
    ]
    for (const status of states) {
      expect(shownPlace([snapshot("host", status), snapshot("local", CONNECTED)], "host")?.place).toBe("host")
    }
  })

  it("shows Local when the remembered Host cannot be reached", () => {
    const states: PlaceSnapshot["status"][] = [
      { kind: "unreachable", reason: "connection refused" },
      { kind: "mismatch", client: 2, daemon: 1, update: "daemon" },
      { kind: "invalid", reason: "bad address" },
    ]
    for (const status of states) {
      expect(shownPlace([snapshot("host", status), snapshot("local", CONNECTED)], "host")?.place).toBe("local")
    }
  })

  it("shows Local when no Host is configured", () => {
    expect(shownPlace([snapshot("local", CONNECTED)], "host")?.place).toBe("local")
  })

  it("shows nothing when no place can be shown", () => {
    const places = [snapshot("host", { kind: "unsupported" }), snapshot("local", { kind: "unreachable", reason: "gone" })]
    expect(shownPlace(places, "local")).toBeUndefined()
  })
})

describe("file actions", () => {
  it("offers download from the Host only for a readable file", () => {
    const download = (selected: FileEntry | null) =>
      fileActions("host", selected).find((action) => action.action === "download")?.enabled
    expect(download(entry("file"))).toBe(true)
    expect(download(entry("file", false))).toBe(false)
    expect(download(entry("directory"))).toBe(false)
    expect(download(null)).toBe(false)
  })

  it("leaves download out on Local and keeps terminal and send", () => {
    expect(fileActions("local", entry("file"))).toEqual([
      { action: "terminal", enabled: true },
      { action: "send", enabled: true },
    ])
  })
})

describe("remote transfers", () => {
  it("treats every non-local place as a transfer-capable machine", () => {
    expect(hasTransfers("host")).toBe(true)
    expect(hasTransfers("mac")).toBe(true)
    expect(hasTransfers("local")).toBe(false)
    expect(fileActions("mac", entry("file")).map((action) => action.action)).toEqual([
      "download",
      "terminal",
      "send",
    ])
  })
})
