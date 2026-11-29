import { describe, expect, it } from "vitest"

import type { Session } from "@/lib/ipc"
import type { SessionEntry } from "@/state/places"

import { ACTIVITY_WINDOW_MS, sectionOf, sidebarRows } from "./rows"

const NOW = 1_000_000

function entry(id: number, parent: number | null, state: Session["state"] = null, lastActivityMs = 0): SessionEntry {
  return {
    key: `local:${String(id)}`,
    place: "local",
    placeLabel: "local",
    parentKey: parent === null ? null : `local:${String(parent)}`,
    agentKey: `local:${String(parent ?? id)}`,
    session: { id, parent, name: `s${String(id)}`, cwd: "/", state, statusText: null, lastActivityMs },
  }
}

function labels(rows: ReturnType<typeof sidebarRows>): string[] {
  return rows.map((row) =>
    row.kind === "section" ? `${row.title} ${String(row.count)}` : `${"-".repeat(row.depth)}${row.entry.session.name}`,
  )
}

describe("sidebar rows", () => {
  it("keeps children under a pinned agent", () => {
    const rows = sidebarRows([entry(1, null, "working"), entry(2, 1, "done")], new Set(["local:1"]), new Set(), NOW)
    expect(labels(rows)).toEqual(["Pinned 1", "s1", "-s2"])
  })

  it("shows a child whose parent is not listed as top-level", () => {
    const orphan = { ...entry(5, 9, "working"), parentKey: null }
    expect(labels(sidebarRows([orphan], new Set(), new Set(), NOW))).toEqual(["Working 1", "s5"])
  })

  it("hides descendants of a collapsed agent and keeps the count", () => {
    const rows = sidebarRows(
      [entry(1, null, "done"), entry(2, 1), entry(3, 2), entry(4, null, "done")],
      new Set(),
      new Set(["local:1"]),
      NOW,
    )
    expect(labels(rows)).toEqual(["Done 2", "s1", "s4"])
    expect(rows[1]).toMatchObject({ hasChildren: true, collapsed: true })
  })

  it("puts waiting agents in Done", () => {
    expect(sectionOf(entry(1, null, "waiting").session, false, NOW)).toBe("done")
  })

  it("moves an unreported agent from Working to Idle at the activity window", () => {
    const fresh = entry(1, null, null, NOW - ACTIVITY_WINDOW_MS + 1).session
    const stale = entry(1, null, null, NOW - ACTIVITY_WINDOW_MS).session
    expect(sectionOf(fresh, false, NOW)).toBe("working")
    expect(sectionOf(stale, false, NOW)).toBe("idle")
  })
})
