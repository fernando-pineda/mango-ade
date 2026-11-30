import { describe, expect, it } from "vitest"

import type { PlaceId } from "@/lib/ipc"

import { scanOf, statusOf, type Scan } from "./setup"

const CLAUDE = { command: ["claude"], programs: ["claude"] }
const FAL = { command: ["fal"], programs: ["curl"], vault: "fal" }

const scans = (entries: [PlaceId, Scan][]) => new Map(entries)
const found = (programs: string[], vault: string[] = []): Scan => ({ programs: new Set(programs), vault: new Set(vault) })

describe("usage detection", () => {
  it("reads on Host before Local when both are ready", () => {
    expect(statusOf(CLAUDE, scans([["local", found(["claude"])], ["host", found(["claude"])]]))).toEqual({
      kind: "ready",
      places: ["host", "local"],
    })
    expect(statusOf(CLAUDE, scans([["host", found([])], ["local", found(["claude"])]]))).toEqual({ kind: "ready", places: ["local"] })
  })

  it("is ready only where the program and the vault entry are both present", () => {
    expect(statusOf(FAL, scans([["host", found(["curl"])], ["local", found(["curl"], ["fal"])]]))).toEqual({
      kind: "ready",
      places: ["local"],
    })
    expect(statusOf(FAL, scans([["host", found(["curl"])], ["local", found([], ["fal"])]]))).toEqual({
      kind: "vault",
      entry: "fal",
      place: "host",
    })
  })

  it("names the programs that no place has", () => {
    expect(statusOf(CLAUDE, scans([["host", found(["curl"])], ["local", found([])]]))).toEqual({
      kind: "missing",
      programs: ["claude"],
      places: ["host", "local"],
    })
    expect(statusOf(FAL, scans([["local", found([], ["fal"])]]))).toEqual({ kind: "missing", programs: ["curl"], places: ["local"] })
  })

  it("decides from the places that answered and waits when none did", () => {
    expect(statusOf(CLAUDE, scans([["host", { error: "unreachable" }], ["local", found(["claude"])]]))).toEqual({
      kind: "ready",
      places: ["local"],
    })
    expect(statusOf(CLAUDE, scans([["host", { error: "unreachable" }]]))).toEqual({ kind: "unchecked" })
    expect(statusOf(CLAUDE, scans([]))).toEqual({ kind: "unchecked" })
  })

  it("counts only lines that are exactly a known program", () => {
    expect(scanOf("\n/usr/bin/claude\nclaude \nagy\nnotaprogram\n", ["fal"])).toEqual(found(["agy"], ["fal"]))
  })
})
