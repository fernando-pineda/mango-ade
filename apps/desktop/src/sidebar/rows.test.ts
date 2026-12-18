import { describe, expect, it } from "vitest"

import type { AvatarState } from "@/bots/bot-avatar"
import type { Session } from "@/lib/ipc"
import type { SessionEntry } from "@/state/places"

import {
  botRollupIndicator,
  botRollupSection,
  botRowKey,
  pinnedBotEntries,
  sectionOf,
  folderRowKey,
  selectedRowKey,
  sidebarRows,
  visibleSessionRowKey,
  type BotEntry,
  type GroupEntry,
  type Organized,
} from "./rows"

const NOW = 1_000_000

function entry(
  id: number,
  parent: number | null,
  state: Session["state"] = null,
  lastActivityMs = 0,
  ownerBot: number | null = null,
): SessionEntry {
  return {
    key: `local:${String(id)}`,
    place: "local",
    placeLabel: "local",
    parentKey: parent === null ? null : `local:${String(parent)}`,
    agentKey: `local:${String(parent ?? id)}`,
    session: {
      id,
      parent,
      name: `s${String(id)}`,
      cwd: "/",
      state,
      statusText: null,
      lastActivityMs,
      program: null,
      running: true,
      mobileViewing: false,
      ownerBot,
    },
  }
}

function botEntry(
  id: number,
  name: string,
  avatarState: AvatarState,
  options: { unseen?: boolean; place?: string; placeLabel?: string } = {},
): BotEntry {
  const place = options.place ?? "local"
  return {
    key: `${place}:${String(id)}`,
    place,
    placeLabel: options.placeLabel ?? place,
    listed: {
      bot: {
        id,
        spec: {
          name,
          avatar: { shape: "circle", color: "#ff6a1a" },
          provider: "demo",
          model: null,
          effort: null,
          soul: "",
          instructions: "",
          extra_args: "",
        },
      },
      replying: avatarState === "working",
    },
    avatarState,
    unseen: options.unseen ?? false,
  }
}

function labels(rows: ReturnType<typeof sidebarRows>): string[] {
  return rows.map((row) => {
    if (row.kind === "section") return `${row.title} ${String(row.count)}`
    if (row.kind === "bot") return `${"-".repeat(row.guides.length)}bot:${row.entry.listed.bot.spec.name}`
    if (row.kind === "folder") return `folder:${row.entry.folder.name} ${String(row.count)}${row.collapsed ? " closed" : ""} ${row.indicator}`
    if (row.kind === "group") return `${"-".repeat(row.guides.length)}group:${row.entry.listed.group.spec.name}`
    return `${"-".repeat(row.depth)}${row.entry.session.name}`
  })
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

describe("merged bot rows", () => {
  it("lists a bot's workers as leaf rows under the bot row", () => {
    const bot = botEntry(1, "Builder", "idle")
    const rows = sidebarRows(
      [entry(10, null, "working", 0, 1), entry(11, null, "done", 0, 1)],
      new Set(),
      new Set(),
      [bot],
    )
    expect(labels(rows)).toEqual(["Working 1", "bot:Builder", "-s10", "-s11"])
    expect(rows[1]).toMatchObject({ kind: "bot", hasChildren: true, collapsed: false })
    expect(rows[2]).toMatchObject({ kind: "session", hasChildren: false, guides: [true] })
    expect(rows[3]).toMatchObject({ kind: "session", hasChildren: false, guides: [false] })
  })

  it("places a worker whose parent is not owned directly under the bot", () => {
    const bot = botEntry(1, "Builder", "idle")
    const rows = sidebarRows(
      [entry(10, 99, "working", 0, 1), entry(99, null, "done")],
      new Set(),
      new Set(),
      [bot],
    )
    expect(labels(rows)).toEqual(["Working 1", "bot:Builder", "-s10", "Done 1", "s99"])
  })

  it("keeps sessions without a bot at the top level", () => {
    const bot = botEntry(1, "Builder", "idle")
    const rows = sidebarRows(
      [entry(10, null, "working", 0, 1), entry(20, 10, "done"), entry(21, null, "done")],
      new Set(),
      new Set(),
      [bot],
    )
    expect(labels(rows)).toEqual(["Working 1", "bot:Builder", "-s10", "Done 2", "s20", "s21"])
  })

  it("rolls a bot up to Working when any worker works or it is replying", () => {
    const bot = botEntry(1, "Builder", "idle")
    const working = botRollupSection(bot, [{ ...entry(10, null, "working", 0, 1).session }])
    expect(working).toBe("working")
    expect(botRollupSection(bot, [{ ...entry(10, null, null, 0, 1).session }])).toBe("idle")
    expect(botRollupSection(botEntry(1, "Builder", "working"), [])).toBe("working")
    expect(botRollupIndicator(bot, [{ ...entry(10, null, "working", 0, 1).session }])).toBe("working")
  })

  it("rolls a bot up to Waiting when a worker waits and nothing works", () => {
    const bot = botEntry(1, "Builder", "idle")
    const workers = [{ ...entry(10, null, "waiting", 0, 1).session }]
    expect(botRollupSection(bot, workers)).toBe("waiting")
    expect(botRollupIndicator(bot, workers)).toBe("waiting")
    expect(botRollupSection(bot, [entry(11, null, "done", 0, 1).session])).toBe("idle")
  })

  it("uses the bot's own done or idle state when no worker is active", () => {
    expect(botRollupSection(botEntry(1, "Done", "done"), [])).toBe("done")
    expect(botRollupSection(botEntry(2, "Idle", "idle", { unseen: true }), [])).toBe("idle")
    expect(botRollupIndicator(botEntry(2, "Idle", "idle", { unseen: true }), [])).toBe("unseen")
  })

  it("hides workers under a collapsed bot and keeps the bot row", () => {
    const bot = botEntry(1, "Builder", "working")
    const rows = sidebarRows(
      [entry(10, null, "working", 0, 1), entry(11, 10, "working", 0, 1)],
      new Set(),
      new Set([botRowKey(bot)]),
      [bot],
    )
    expect(labels(rows)).toEqual(["Working 1", "bot:Builder"])
    expect(rows[1]).toMatchObject({ kind: "bot", hasChildren: true, collapsed: true })
  })

  it("puts pinned bots in Pinned in pin order and unpinned bots in their sections", () => {
    const bots = [
      botEntry(1, "One", "idle"),
      botEntry(2, "Two", "working"),
      botEntry(3, "Three", "done"),
    ]
    const rows = sidebarRows([], new Set(), new Set(), bots, ["local:3", "local:1"])
    expect(labels(rows)).toEqual(["Pinned 2", "bot:Three", "bot:One", "Working 1", "bot:Two"])
    expect(pinnedBotEntries(bots, ["local:3", "local:1"]).map((item) => item.key)).toEqual([
      "local:3",
      "local:1",
    ])
  })

  it("counts only top-level rows in section counts", () => {
    const bot = botEntry(1, "Builder", "working")
    const rows = sidebarRows(
      [entry(10, null, "working", 0, 1), entry(11, null, "working", 0, 1), entry(20, null, "done")],
      new Set(),
      new Set(),
      [bot],
    )
    expect(labels(rows)).toEqual(["Working 1", "bot:Builder", "-s10", "-s11", "Done 1", "s20"])
  })

  it("selects the bot row when a worker is hidden under a collapsed bot", () => {
    const bot = botEntry(1, "Builder", "working")
    const sessions = [entry(10, null, "working", 0, 1), entry(11, null, "working", 0, 1)]
    const rows = sidebarRows(sessions, new Set(), new Set([botRowKey(bot)]), [bot])
    expect(visibleSessionRowKey(rows, sessions, "local:11", [bot])).toBe(botRowKey(bot))
    expect(rows[1]).toMatchObject({ kind: "bot", rowKey: botRowKey(bot) })
  })
})

function inFolder(bot: BotEntry, folder: number | null): BotEntry {
  return { ...bot, listed: { ...bot.listed, folder } }
}

function groupEntry(id: number, name: string, folder: number | null, options: { replying?: number[]; unseen?: boolean } = {}): GroupEntry {
  return {
    key: `group:local:${String(id)}`,
    place: "local",
    placeLabel: "local",
    listed: { group: { id, spec: { name, members: [{ bot: 1, reply_without_mention: false }] }, folder }, replying: options.replying ?? [] },
    members: [],
    unseen: options.unseen ?? false,
  }
}

function organized(groups: GroupEntry[], folders: [number, string][] = [[7, "Ops"]]): Organized {
  return {
    folders: folders.map(([id, name]) => ({ key: `local:${String(id)}`, place: "local", placeLabel: "local", folder: { id, name } })),
    groups,
  }
}

describe("sidebar folders and groups", () => {
  it("nests foldered agents and groups under their folder and keeps the rest at the root", () => {
    const bots = [inFolder(botEntry(1, "Ada", "idle"), 7), botEntry(2, "Bob", "idle"), inFolder(botEntry(3, "Cy", "idle"), 99)]
    const rows = sidebarRows([], new Set(), new Set(), bots, [], organized([groupEntry(4, "Launch", 7), groupEntry(5, "Ship", null)]))
    expect(labels(rows)).toEqual([
      "Folders 1",
      "folder:Ops 2 idle",
      "-group:Launch",
      "-bot:Ada",
      "Groups 1",
      "group:Ship",
      "Idle 2",
      "bot:Bob",
      "bot:Cy",
    ])
    expect(rows.find((row) => row.kind === "bot" && row.entry.listed.bot.id === 1)).toMatchObject({ guides: [false] })
    expect(rows.find((row) => row.kind === "group" && row.rowKey === "group:local:4")).toMatchObject({ guides: [true] })
  })

  it("collapses a folder, rolls up working and unseen states, and selects the folder for a hidden agent", () => {
    const folder = folderRowKey("local", 7)
    const working = sidebarRows([], new Set(), new Set([folder]), [inFolder(botEntry(1, "Ada", "working"), 7)], [], organized([]))
    expect(labels(working)).toEqual(["Folders 1", "folder:Ops 1 closed working"])
    expect(selectedRowKey(working, new Map(), undefined, { botRow: botRowKey("local:1") })).toBe(folder)
    const unseen = sidebarRows([], new Set(), new Set([folder]), [], [], organized([groupEntry(4, "Launch", 7, { unseen: true })]))
    expect(labels(unseen)).toEqual(["Folders 1", "folder:Ops 1 closed unseen"])
    const replying = sidebarRows([], new Set(), new Set([folder]), [inFolder(botEntry(1, "Ada", "idle", { unseen: true }), 7)], [], organized([groupEntry(4, "Launch", 7, { replying: [1] })]))
    expect(labels(replying)).toEqual(["Folders 1", "folder:Ops 2 closed working"])
  })

  it("keeps a pinned agent in Pinned even when it sits in a folder and shows empty folders", () => {
    const rows = sidebarRows([], new Set(), new Set(), [inFolder(botEntry(1, "Ada", "idle"), 7)], ["local:1"], organized([], [[7, "Ops"], [8, "Empty"]]))
    expect(labels(rows)).toEqual(["Pinned 1", "bot:Ada", "Folders 2", "folder:Ops 0 idle", "folder:Empty 0 idle"])
  })
})
