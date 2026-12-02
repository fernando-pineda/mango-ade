import { describe, expect, it } from "vitest"

import type { Session } from "@/lib/ipc"
import type { SessionEntry } from "@/state/places"

import type { AvatarState } from "open-bot-avatar"

import { botIndicatorState, botSectionOf, botSidebarRows, pinnedBotEntries, sectionOf, sidebarRows, type BotEntry } from "./rows"

const NOW = 1_000_000

function entry(id: number, parent: number | null, state: Session["state"] = null, lastActivityMs = 0): SessionEntry {
  return {
    key: `local:${String(id)}`,
    place: "local",
    placeLabel: "local",
    parentKey: parent === null ? null : `local:${String(parent)}`,
    agentKey: `local:${String(parent ?? id)}`,
    session: { id, parent, name: `s${String(id)}`, cwd: "/", state, statusText: null, lastActivityMs, program: null, running: true, mobileViewing: false },
  }
}

function labels(rows: ReturnType<typeof sidebarRows>): string[] {
  return rows.map((row) =>
    row.kind === "section" ? `${row.title} ${String(row.count)}` : `${"-".repeat(row.depth)}${row.entry.session.name}`,
  )
}

describe("sidebar rows", () => {
  it("keeps children under a pinned agent", () => {
    const rows = sidebarRows([entry(1, null, "working"), entry(2, 1, "done")], new Set(["local:1"]), new Set())
    expect(labels(rows)).toEqual(["Pinned 1", "s1", "-s2"])
  })

  it("shows a child whose parent is not listed as top-level", () => {
    const orphan = { ...entry(5, 9, "working"), parentKey: null }
    expect(labels(sidebarRows([orphan], new Set(), new Set()))).toEqual(["Working 1", "s5"])
  })

  it("hides descendants of a collapsed agent and keeps the count", () => {
    const rows = sidebarRows(
      [entry(1, null, "done"), entry(2, 1), entry(3, 2), entry(4, null, "done")],
      new Set(),
      new Set(["local:1"]),
    )
    expect(labels(rows)).toEqual(["Done 2", "s1", "s4"])
    expect(rows[1]).toMatchObject({ hasChildren: true, collapsed: true })
  })

  it("tells each nested row which ancestor lines continue past it", () => {
    const rows = sidebarRows(
      [entry(1, null, "working"), entry(2, 1), entry(4, 2), entry(3, 1)],
      new Set(),
      new Set(),
    )
    expect(labels(rows)).toEqual(["Working 1", "s1", "-s2", "--s4", "-s3"])
    expect(rows.map((row) => (row.kind === "session" ? row.guides : null))).toEqual([
      null,
      [],
      [true],
      [true, false],
      [false],
    ])
  })

  it("lists waiting agents in their own section above Working", () => {
    const rows = sidebarRows([entry(1, null, "working"), entry(2, null, "waiting"), entry(3, null, "done")], new Set(), new Set())
    expect(labels(rows)).toEqual(["Waiting 1", "s2", "Working 1", "s1", "Done 1", "s3"])
  })

  it("keeps an agent that never reported in Idle even right after output", () => {
    expect(sectionOf(entry(1, null, null, NOW).session, false)).toBe("idle")
  })

  it("groups an idle parent under Working while a direct child is working", () => {
    const rows = sidebarRows([entry(1, null, null), entry(2, 1, "working")], new Set(), new Set())
    expect(labels(rows)).toEqual(["Working 1", "s1", "-s2"])
  })

  it("groups a done parent under Working while a direct child is working", () => {
    const rows = sidebarRows([entry(1, null, "done"), entry(2, 1, "working")], new Set(), new Set())
    expect(labels(rows)).toEqual(["Working 1", "s1", "-s2"])
  })

  it("groups an idle or done parent under Working while a nested grandchild is working", () => {
    const rows = sidebarRows(
      [
        entry(1, null, null),
        entry(2, 1, "done"),
        entry(3, 2, "working"),
        entry(4, null, "done"),
        entry(5, 4, null),
        entry(6, 5, "working"),
      ],
      new Set(),
      new Set(),
    )
    expect(labels(rows)).toEqual(["Working 2", "s1", "-s2", "--s3", "s4", "-s5", "--s6"])
  })

  it("keeps a waiting parent in Waiting above Working even when a child is working", () => {
    const rows = sidebarRows(
      [entry(1, null, "waiting"), entry(2, 1, "working"), entry(3, null, null), entry(4, 3, "working")],
      new Set(),
      new Set(),
    )
    expect(labels(rows)).toEqual(["Waiting 1", "s1", "-s2", "Working 1", "s3", "-s4"])
  })

  it("keeps a pinned parent in Pinned even when a child is working", () => {
    const rows = sidebarRows([entry(1, null, null), entry(2, 1, "working")], new Set(["local:1"]), new Set())
    expect(labels(rows)).toEqual(["Pinned 1", "s1", "-s2"])
  })

  it("leaves a done or idle parent in Done or Idle when all children are done or idle", () => {
    const rows = sidebarRows(
      [entry(1, null, "done"), entry(2, 1, "done"), entry(3, 1, null), entry(4, null, null), entry(5, 4, "done")],
      new Set(),
      new Set(),
    )
    expect(labels(rows)).toEqual(["Done 1", "s1", "-s2", "-s3", "Idle 1", "s4", "-s5"])
  })

  it("marks mobileViewing on the viewed row and on a collapsed parent when a child is viewed on mobile", () => {
    const parent = entry(1, null, "working")
    const child = { ...entry(2, 1, "working"), session: { ...entry(2, 1, "working").session, mobileViewing: true } }

    const expanded = sidebarRows([parent, child], new Set(), new Set())
    expect(expanded[1]).toMatchObject({ kind: "session", mobileViewing: false })
    expect(expanded[2]).toMatchObject({ kind: "session", mobileViewing: true })

    const collapsed = sidebarRows([parent, child], new Set(), new Set(["local:1"]))
    expect(collapsed).toHaveLength(2)
    expect(collapsed[1]).toMatchObject({ kind: "session", collapsed: true, mobileViewing: true })
  })
})

function botEntry(id: number, avatarState: AvatarState, unseen = false): BotEntry {
  return {
    key: `local:${String(id)}`,
    place: "local",
    placeLabel: "local",
    listed: {
      bot: {
        id,
        spec: {
          name: `bot${String(id)}`,
          avatar: { shape: "circle", color: "#ff6a1a" },
          provider: "demo",
          model: null,
          effort: null,
          soul: "",
          instructions: "",
          turn_reminder: "",
        },
      },
      replying: avatarState === "working" || avatarState === "thinking",
    },
    avatarState,
    unseen,
  }
}

describe("bot sidebar rows", () => {
  it("groups bots into Waiting, Working, Done, and Idle sections with counts and omits empty sections", () => {
    const rows = botSidebarRows([
      botEntry(1, "idle", true),
      botEntry(2, "working"),
      botEntry(3, "thinking"),
      botEntry(4, "blocked"),
      botEntry(5, "done"),
      botEntry(6, "waiting"),
      botEntry(7, "idle"),
    ])

    expect(
      rows.map((row) => (row.kind === "section" ? `${row.title} ${String(row.count)}` : row.entry.listed.bot.spec.name)),
    ).toEqual(["Waiting 2", "bot4", "bot6", "Working 2", "bot2", "bot3", "Done 1", "bot5", "Idle 2", "bot1", "bot7"])
  })

  it("maps bot avatar states to sections and unseen indicator states consistently with agents", () => {
    expect(botSectionOf("thinking")).toBe("working")
    expect(botSectionOf("blocked")).toBe("waiting")
    expect(botSectionOf("done")).toBe("done")
    expect(botSectionOf("idle")).toBe("idle")

    expect(botIndicatorState("working", true)).toBe("working")
    expect(botIndicatorState("thinking", true)).toBe("working")
    expect(botIndicatorState("waiting", true)).toBe("waiting")
    expect(botIndicatorState("blocked", true)).toBe("waiting")
    expect(botIndicatorState("idle", true)).toBe("unseen")
    expect(botIndicatorState("done", true)).toBe("unseen")
    expect(botIndicatorState("done", false)).toBe("done")
    expect(botIndicatorState("idle", false)).toBe("idle")
  })

  it("extracts pinned bots in pin order and excludes them from grouped sections", () => {
    const entries = [
      botEntry(1, "working"),
      botEntry(2, "waiting"),
      botEntry(3, "idle", true),
      botEntry(4, "done"),
    ]
    const pinnedKeys = ["local:3", "local:99", "local:1", "local:3"]

    expect(pinnedBotEntries(entries, pinnedKeys).map((item) => item.key)).toEqual(["local:3", "local:1"])

    const unpinnedRows = botSidebarRows(entries, new Set(pinnedKeys))
    expect(
      unpinnedRows.map((row) => (row.kind === "section" ? `${row.title} ${String(row.count)}` : row.entry.key)),
    ).toEqual(["Waiting 1", "local:2", "Done 1", "local:4"])
  })
})
