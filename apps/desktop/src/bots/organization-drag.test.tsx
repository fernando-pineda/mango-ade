// @vitest-environment jsdom
import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from "vitest"

vi.mock("open-bot-avatar/dom", () => ({
  mountAvatar: () => ({ update: () => {}, destroy: () => {} }),
}))

vi.mock("@tauri-apps/api/core", () => ({
  invoke: vi.fn(() => new Promise(() => {})),
}))

vi.mock("./bot-avatar", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./bot-avatar")>()),
  BotStatusAvatar: () => null,
  BotAvatar: () => null,
}))

vi.mock("./group-avatar", () => ({ GroupAvatar: () => null }))

vi.mock("./organization", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./organization")>()),
  moveItem: vi.fn(() => Promise.resolve()),
}))

import { sidebarRowKey, sidebarRows, type BotEntry, type GroupEntry, type Organized, type SidebarRow } from "@/sidebar/rows"
import type { SessionEntry } from "@/state/places"
import { workspaceStore } from "@/state/workspace"

import { BotRow } from "./bot-row"
import { moveItem } from "./organization"
import {
  arrange,
  commitDrop,
  dragItemOf,
  locateDrop,
  organizationErrorStore,
  pendingPlacementStore,
  resolveDrop,
  restoreKey,
  sidebarDragStore,
  startSidebarDrag,
  useArrangedRows,
  type DragItem,
  type DragSurface,
  type DropTarget,
  type RowMetrics,
} from "./organization-drag"
import { FolderRow, SidebarDragOverlay } from "./organization-rows"

const METRICS: RowMetrics = { heightOf: (row) => (row.kind === "section" ? 28 : 32), gap: 2 }

function bot(id: number, name: string, folder: number | null, place = "local"): BotEntry {
  return {
    key: `${place}:${String(id)}`,
    place,
    placeLabel: place,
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
      replying: false,
      folder,
    },
    avatarState: "idle",
    unseen: false,
  }
}

function group(id: number, name: string, folder: number | null): GroupEntry {
  return {
    key: `group:local:${String(id)}`,
    place: "local",
    placeLabel: "local",
    listed: { group: { id, spec: { name, members: [{ bot: 1, reply_without_mention: false }] }, folder }, replying: [] },
    members: [],
    unseen: false,
  }
}

const PIN = bot(9, "Pia", null)
const ADA = bot(1, "Ada", 7)
const BOB = bot(2, "Bob", null)
const CY = bot(3, "Cy", null)
const VEE = bot(4, "Vee", null, "vps")
const LAUNCH = group(5, "Launch", 7)
const BOTS = [PIN, ADA, BOB, CY, VEE]
const ORGANIZED: Organized = {
  folders: [
    { place: "local", placeLabel: "local", folder: { id: 7, name: "Ops" } },
    { place: "local", placeLabel: "local", folder: { id: 8, name: "Empty" } },
  ],
  groups: [LAUNCH],
}

function rowsOf(collapsed: readonly string[] = [], order: readonly string[] = [], pinnedBots: readonly string[] = ["local:9"]): SidebarRow[] {
  return sidebarRows([], new Set(), new Set(collapsed), BOTS, pinnedBots, ORGANIZED, { order })
}

function itemFor(rows: readonly SidebarRow[], key: string): DragItem {
  const row = rows.find((candidate) => sidebarRowKey(candidate) === key)
  const item = row === undefined ? null : dragItemOf(row)
  if (item === null) throw new Error(`no draggable row ${key}`)
  return item
}

function base(item: DragItem, collapsed: readonly string[] = []): SidebarRow[] {
  return rowsOf([...collapsed, item.rowKey]).filter((row) => sidebarRowKey(row) !== item.rowKey)
}

function previewFor(item: DragItem, target: DropTarget | null, collapsed: readonly string[] = []): SidebarRow[] {
  const shown = [...collapsed, item.rowKey]
  if (target === null) return rowsOf(shown)
  const next = arrange(base(item, collapsed), item, target, [], ["local:9"])
  return sidebarRows([], new Set(), new Set(shown), BOTS, next.pinnedBots, ORGANIZED, {
    order: next.order,
    placement: next.placement === undefined ? new Map() : new Map([[item.rowKey, next.placement]]),
  })
}

function yOf(rows: readonly SidebarRow[], key: string, part: "top" | "middle" | "bottom"): number {
  let top = 0
  for (const row of rows) {
    const height = METRICS.heightOf(row)
    if (sidebarRowKey(row) === key) return top + (part === "top" ? 4 : part === "middle" ? height / 2 : height - 4)
    top += height + METRICS.gap
  }
  throw new Error(`no row ${key}`)
}

function labels(rows: readonly SidebarRow[]): string[] {
  return rows.map((row) => {
    if (row.kind === "folder") return `[${row.entry.name}]`
    if (row.kind === "bot") return `${row.guides.length > 0 ? "-" : ""}${row.entry.listed.bot.spec.name}`
    if (row.kind === "group") return `${row.guides.length > 0 ? "-" : ""}${row.entry.listed.group.spec.name}`
    if (row.kind === "section") return row.title
    return row.entry.session.name
  })
}

describe("sidebar rows layout", () => {
  it("lists pinned agents, folders with their items, then root items", () => {
    expect(labels(rowsOf())).toEqual(["Pinned", "Pia", "[Ops]", "-Launch", "-Ada", "[Empty]", "Bob", "Cy", "Vee"])
  })
})

describe("resolveDrop", () => {
  const bob = itemFor(rowsOf(), "bot:local:2")
  const rows = base(bob)

  it("drops an item into a folder when it hovers the folder row", () => {
    expect(resolveDrop(rows, bob, yOf(rows, "folder:ops", "middle"), METRICS)).toEqual({ container: "folder:ops", before: null, into: true })
    expect(resolveDrop(rows, bob, yOf(rows, "folder:empty", "top"), METRICS)).toEqual({ container: "folder:empty", before: null, into: true })
  })

  it("places an item before or after a sibling inside a folder", () => {
    expect(resolveDrop(rows, bob, yOf(rows, "bot:local:1", "top"), METRICS)).toEqual({ container: "folder:ops", before: "bot:local:1" })
    expect(resolveDrop(rows, bob, yOf(rows, "group:local:5", "bottom"), METRICS)).toEqual({ container: "folder:ops", before: "bot:local:1" })
    expect(resolveDrop(rows, bob, yOf(rows, "bot:local:1", "bottom"), METRICS)).toEqual({ container: "folder:ops", before: null })
  })

  it("places an item between root rows and at the end of the root below the list", () => {
    expect(resolveDrop(rows, bob, yOf(rows, "bot:local:3", "top"), METRICS)).toEqual({ container: "root", before: "bot:local:3" })
    expect(resolveDrop(rows, bob, yOf(rows, "bot:vps:4", "bottom"), METRICS)).toEqual({ container: "root", before: null })
    expect(resolveDrop(rows, bob, 2000, METRICS)).toEqual({ container: "root", before: null })
  })

  it("lets only agents land in Pinned", () => {
    expect(resolveDrop(rows, bob, yOf(rows, "pinned", "middle"), METRICS)).toEqual({ container: "pinned", before: "bot:local:9" })
    expect(resolveDrop(rows, bob, yOf(rows, "bot:local:9", "bottom"), METRICS)).toEqual({ container: "pinned", before: null })
    const launch = itemFor(rowsOf(), "group:local:5")
    const groupRows = base(launch)
    expect(resolveDrop(groupRows, launch, yOf(groupRows, "bot:local:9", "middle"), METRICS)).toBeNull()
  })

  it("only targets folder positions when a folder is dragged", () => {
    const empty = itemFor(rowsOf(), "folder:empty")
    const folderRows = base(empty)
    expect(resolveDrop(folderRows, empty, yOf(folderRows, "folder:ops", "top"), METRICS)).toEqual({ container: "folders", before: "folder:ops" })
    expect(resolveDrop(folderRows, empty, yOf(folderRows, "bot:local:9", "middle"), METRICS)).toEqual({ container: "folders", before: "folder:ops" })
    expect(resolveDrop(folderRows, empty, yOf(folderRows, "bot:local:1", "middle"), METRICS)).toEqual({ container: "folders", before: null })
    expect(resolveDrop(folderRows, empty, yOf(folderRows, "bot:local:2", "middle"), METRICS)).toEqual({ container: "folders", before: null })
    const ops = itemFor(rowsOf(), "folder:ops")
    const opsRows = base(ops)
    expect(opsRows.some((row) => row.kind === "bot" && row.container === "folder:ops")).toBe(false)
    expect(resolveDrop(opsRows, ops, yOf(opsRows, "folder:empty", "bottom"), METRICS)).toEqual({ container: "folders", before: null })
  })
})

describe("resolveDrop over session rows", () => {
  const worker = (id: number, owner: number | null, pinned = false): SessionEntry => ({
    key: `local:${String(id)}`,
    place: "local",
    placeLabel: "local",
    parentKey: null,
    agentKey: `local:${String(id)}`,
    session: { id, parent: null, name: `s${String(id)}`, cwd: "/", state: null, statusText: null, lastActivityMs: 0, program: null, running: true, mobileViewing: false, ownerBot: pinned ? null : owner },
  })

  it("treats a worker row in a folder as its agent and a pinned session as the end of Pinned", () => {
    const sessions = [worker(30, 1), worker(31, null, true), worker(32, null)]
    const all = sidebarRows(sessions, new Set(["local:31"]), new Set(), BOTS, ["local:9"], ORGANIZED)
    const empty = itemFor(all, "folder:empty")
    const folderRows = sidebarRows(sessions, new Set(["local:31"]), new Set(["folder:empty"]), BOTS, ["local:9"], ORGANIZED).filter((row) => sidebarRowKey(row) !== "folder:empty")
    expect(resolveDrop(folderRows, empty, yOf(folderRows, "local:30", "middle"), METRICS)).toEqual({ container: "folders", before: null })
    const opsWorker = sidebarRows(sessions, new Set(["local:31"]), new Set([empty.rowKey]), BOTS, ["local:9"], { ...ORGANIZED, folders: [...ORGANIZED.folders, { place: "local", placeLabel: "local", folder: { id: 6, name: "Zed" } }] }, { order: ["folder:ops", "folder:zed"] }).filter((row) => sidebarRowKey(row) !== empty.rowKey)
    expect(resolveDrop(opsWorker, empty, yOf(opsWorker, "local:30", "middle"), METRICS)).toEqual({ container: "folders", before: "folder:zed" })
    const bob = itemFor(all, "bot:local:2")
    const itemRows = sidebarRows(sessions, new Set(["local:31"]), new Set([bob.rowKey]), BOTS, ["local:9"], ORGANIZED).filter((row) => sidebarRowKey(row) !== bob.rowKey)
    expect(resolveDrop(itemRows, bob, yOf(itemRows, "local:31", "middle"), METRICS)).toEqual({ container: "pinned", before: null })
    expect(resolveDrop(itemRows, bob, yOf(itemRows, "local:30", "middle"), METRICS)).toEqual({ container: "folder:ops", before: null })
    expect(resolveDrop(itemRows, bob, yOf(itemRows, "local:32", "middle"), METRICS)).toEqual({ container: "root", before: null })
    const launch = itemFor(all, "group:local:5")
    const groupRows = sidebarRows(sessions, new Set(["local:31"]), new Set([launch.rowKey]), BOTS, ["local:9"], ORGANIZED).filter((row) => sidebarRowKey(row) !== launch.rowKey)
    expect(resolveDrop(groupRows, launch, yOf(groupRows, "local:31", "middle"), METRICS)).toBeNull()
  })
})

describe("locateDrop", () => {
  it("reads the pointer through the open slot so a drop lands where the slot shows", () => {
    const ada = itemFor(rowsOf(), "bot:local:1")
    const rows = base(ada)
    const preview = rowsOf([ada.rowKey])
    const visual = yOf(preview, "bot:local:3", "top")
    expect(resolveDrop(rows, ada, visual, METRICS)).toEqual({ container: "root", before: "bot:vps:4" })
    expect(locateDrop(preview, ada, null, visual, METRICS)).toEqual({ container: "root", before: "bot:local:3" })
    expect(locateDrop(preview, ada, null, yOf(preview, "bot:local:1", "bottom"), METRICS)).toBeNull()
    const target = { container: "root", before: "bot:local:3" }
    const shown = previewFor(ada, target)
    expect(locateDrop(shown, ada, target, yOf(shown, "bot:local:1", "middle"), METRICS)).toBe(target)
    expect(locateDrop(shown, ada, target, yOf(shown, "bot:local:3", "bottom"), METRICS)).toEqual({ container: "root", before: "bot:vps:4" })
  })

  it("stays aligned when the only pinned agent leaves Pinned and the section disappears", () => {
    const pia = itemFor(rowsOf(), "bot:local:9")
    const target = { container: "root", before: "bot:local:3" }
    const shown = previewFor(pia, target)
    expect(shown.some((row) => row.kind === "section")).toBe(false)
    expect(locateDrop(shown, pia, target, yOf(shown, "bot:local:9", "middle"), METRICS)).toBe(target)
    expect(locateDrop(shown, pia, target, yOf(shown, "bot:local:2", "top"), METRICS)).toEqual({ container: "root", before: "bot:local:2" })
  })
})

describe("arrange", () => {
  it("reorders root items and keeps the rest of the saved order", () => {
    const cy = itemFor(rowsOf(), "bot:local:3")
    const next = arrange(base(cy), cy, { container: "root", before: "bot:local:2" }, ["folder:ops"], ["local:9"])
    expect(next).toEqual({ order: ["folder:ops", "bot:local:3", "bot:local:2", "bot:vps:4"], pinnedBots: ["local:9"], placement: null })
    expect(labels(rowsOf([], next.order))).toEqual(["Pinned", "Pia", "[Ops]", "-Launch", "-Ada", "[Empty]", "Cy", "Bob", "Vee"])
  })

  it("moves an agent from another machine into a folder at an exact slot", () => {
    const vee = itemFor(rowsOf(), "bot:vps:4")
    const next = arrange(base(vee), vee, { container: "folder:ops", before: "bot:local:1" }, [], ["local:9"])
    expect(next.placement).toBe("folder:ops")
    expect(next.order).toEqual(["group:local:5", "bot:vps:4", "bot:local:1"])
    const rows = sidebarRows([], new Set(), new Set(), BOTS, next.pinnedBots, ORGANIZED, { order: next.order, placement: new Map([[vee.rowKey, next.placement ?? null]]) })
    expect(labels(rows)).toEqual(["Pinned", "Pia", "[Ops]", "-Launch", "-Vee", "-Ada", "[Empty]", "Bob", "Cy"])
  })

  it("unpins an agent dragged into a folder so it shows up there", () => {
    const pia = itemFor(rowsOf(), "bot:local:9")
    const next = arrange(base(pia), pia, { container: "folder:empty", before: null, into: true }, [], ["local:9"])
    expect(next).toEqual({ order: ["bot:local:9"], pinnedBots: [], placement: "folder:empty" })
    const rows = sidebarRows([], new Set(), new Set(), BOTS, next.pinnedBots, ORGANIZED, { order: next.order, placement: new Map([[pia.rowKey, "folder:empty"]]) })
    expect(labels(rows)).toEqual(["[Ops]", "-Launch", "-Ada", "[Empty]", "-Pia", "Bob", "Cy", "Vee"])
  })

  it("reorders pinned agents through the pin list", () => {
    const pinned = ["local:9", "local:2"]
    const bob = itemFor(rowsOf([], [], pinned), "bot:local:2")
    const rows = rowsOf([bob.rowKey], [], pinned).filter((row) => sidebarRowKey(row) !== bob.rowKey)
    expect(arrange(rows, bob, { container: "pinned", before: "bot:local:9" }, [], pinned)).toEqual({ order: [], pinnedBots: ["local:2", "local:9"], placement: undefined })
  })

  it("reorders folders without touching their contents", () => {
    const empty = itemFor(rowsOf(), "folder:empty")
    const next = arrange(base(empty), empty, { container: "folders", before: "folder:ops" }, [], ["local:9"])
    expect(next).toEqual({ order: ["folder:empty", "folder:ops"], pinnedBots: ["local:9"], placement: undefined })
    expect(labels(rowsOf([], next.order))).toEqual(["Pinned", "Pia", "[Empty]", "[Ops]", "-Launch", "-Ada", "Bob", "Cy", "Vee"])
  })
})

describe("restoreKey", () => {
  it("puts a key back before the key that followed it, or drops it when it had no saved place", () => {
    expect(restoreKey(["a", "c", "x"], ["a", "x", "c"], "x")).toEqual(["a", "x", "c"])
    expect(restoreKey(["a", "c"], ["a", "c", "x"], "x")).toEqual(["a", "c", "x"])
    expect(restoreKey(["a", "x"], ["a"], "x")).toEqual(["a"])
  })
})

describe("commitDrop", () => {
  beforeEach(() => {
    vi.mocked(moveItem).mockReset()
    vi.mocked(moveItem).mockResolvedValue(undefined)
    organizationErrorStore.set(null)
    pendingPlacementStore.set(new Map())
    workspaceStore.set({ ...workspaceStore.get(), sidebarOrder: [], pinnedBots: ["local:9"], collapsed: [] })
  })

  it("persists the new order at once, keeps the item placed while the move is in flight, then clears the override", async () => {
    let finish = () => {}
    vi.mocked(moveItem).mockReturnValueOnce(
      new Promise<void>((resolve) => {
        finish = resolve
      }),
    )
    const vee = itemFor(rowsOf(), "bot:vps:4")
    const done = commitDrop(base(vee), vee, { container: "folder:ops", before: null, into: true })
    expect(workspaceStore.get().sidebarOrder).toEqual(["group:local:5", "bot:local:1", "bot:vps:4"])
    expect(JSON.parse(localStorage.getItem("mango.workspace.v1") ?? "{}")).toMatchObject({ sidebarOrder: ["group:local:5", "bot:local:1", "bot:vps:4"] })
    expect(pendingPlacementStore.get().get("bot:vps:4")).toBe("folder:ops")
    await Promise.resolve()
    expect(moveItem).toHaveBeenCalledWith("vps", { kind: "bot", id: 4, name: "Vee", folder: null }, "Ops")
    finish()
    await done
    expect(pendingPlacementStore.get().has("bot:vps:4")).toBe(false)
  })

  it("moves an item out of a folder to the root", async () => {
    const ada = itemFor(rowsOf(), "bot:local:1")
    await commitDrop(base(ada), ada, { container: "root", before: "bot:local:2" })
    expect(moveItem).toHaveBeenCalledWith("local", { kind: "bot", id: 1, name: "Ada", folder: 7 }, null)
    expect(workspaceStore.get().sidebarOrder).toEqual(["bot:local:1", "bot:local:2", "bot:local:3", "bot:vps:4"])
  })

  it("reorders folders locally without any daemon call", async () => {
    const empty = itemFor(rowsOf(), "folder:empty")
    await commitDrop(base(empty), empty, { container: "folders", before: "folder:ops" })
    expect(moveItem).not.toHaveBeenCalled()
    expect(workspaceStore.get().sidebarOrder).toEqual(["folder:empty", "folder:ops"])
  })

  it("puts only the failed item back, re-pins it and reports the error, then clears it after the next good move", async () => {
    vi.mocked(moveItem).mockRejectedValueOnce(new Error("boom"))
    workspaceStore.set({ ...workspaceStore.get(), sidebarOrder: ["bot:local:3", "bot:local:9", "bot:vps:4"] })
    const pia = itemFor(rowsOf(), "bot:local:9")
    await commitDrop(base(pia), pia, { container: "folder:ops", before: null, into: true })
    expect(workspaceStore.get().sidebarOrder).toEqual(["bot:local:3", "bot:local:9", "bot:vps:4", "group:local:5", "bot:local:1"])
    expect(workspaceStore.get().pinnedBots).toEqual(["local:9"])
    expect(organizationErrorStore.get()).toBe("Could not move Pia: Error: boom")
    expect(pendingPlacementStore.get().size).toBe(0)
    const cy = itemFor(rowsOf(), "bot:local:3")
    await commitDrop(base(cy), cy, { container: "folder:ops", before: null, into: true })
    expect(organizationErrorStore.get()).toBeNull()
  })

  it("runs moves of the same item in order and keeps it placed until the last one lands", async () => {
    const resolvers: (() => void)[] = []
    vi.mocked(moveItem).mockImplementation(
      () =>
        new Promise<void>((resolve) => {
          resolvers.push(resolve)
        }),
    )
    const bob = itemFor(rowsOf(), "bot:local:2")
    const first = commitDrop(base(bob), bob, { container: "folder:ops", before: null, into: true })
    const second = commitDrop(base(bob), bob, { container: "root", before: null })
    await Promise.resolve()
    expect(moveItem).toHaveBeenCalledTimes(1)
    expect(pendingPlacementStore.get().get("bot:local:2")).toBeNull()
    resolvers[0]?.()
    await first
    expect(pendingPlacementStore.get().get("bot:local:2")).toBeNull()
    await vi.waitFor(() => {
      expect(moveItem).toHaveBeenCalledTimes(2)
    })
    expect(vi.mocked(moveItem).mock.calls.map((call) => call[2])).toEqual(["Ops", null])
    resolvers[1]?.()
    await second
    expect(pendingPlacementStore.get().has("bot:local:2")).toBe(false)
  })
})

function pointer(type: string, x: number, y: number, pointerId = 1): Event {
  const event = new MouseEvent(type, { bubbles: true, cancelable: true, button: 0, clientX: x, clientY: y })
  Object.defineProperty(event, "pointerId", { value: pointerId })
  return event
}

function box(element: HTMLElement, top: number, height: number) {
  element.getBoundingClientRect = () => ({ top, left: 0, right: 260, bottom: top + height, width: 260, height, x: 0, y: top, toJSON: () => ({}) })
}

describe("startSidebarDrag", () => {
  let row: HTMLElement
  let surface: DragSurface
  let item: DragItem
  let rows: SidebarRow[]
  let capture: Mock<(pointerId: number) => void>
  let release: Mock<(pointerId: number) => void>

  const press = (pointerType = "mouse", y = 200) => {
    startSidebarDrag(
      { button: 0, isPrimary: true, pointerType, pointerId: 1, clientX: 20, clientY: y, target: row, currentTarget: row } as unknown as React.PointerEvent<HTMLElement>,
      item,
      surface,
    )
  }
  const move = (y: number, x = 20) => {
    window.dispatchEvent(pointer("pointermove", x, y))
    vi.advanceTimersByTime(16)
  }

  beforeEach(() => {
    vi.useFakeTimers()
    vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) => setTimeout(() => {
      callback(0)
    }, 16))
    vi.stubGlobal("cancelAnimationFrame", (id: ReturnType<typeof setTimeout>) => {
      clearTimeout(id)
    })
    vi.mocked(moveItem).mockReset()
    vi.mocked(moveItem).mockResolvedValue(undefined)
    workspaceStore.set({ ...workspaceStore.get(), sidebarOrder: [], pinnedBots: ["local:9"], collapsed: [] })
    sidebarDragStore.set(null)
    row = document.createElement("div")
    box(row, 196, 32)
    document.body.append(row)
    const scroller = document.createElement("div")
    box(scroller, 0, 600)
    let captured = false
    let scrollTop = 0
    capture = vi.fn<(pointerId: number) => void>(() => {
      captured = true
    })
    release = vi.fn<(pointerId: number) => void>(() => {
      captured = false
    })
    scroller.setPointerCapture = capture
    scroller.hasPointerCapture = () => captured
    scroller.releasePointerCapture = release
    Object.defineProperty(scroller, "scrollTop", {
      get: () => scrollTop,
      set: (value: number) => {
        scrollTop = Math.max(0, Math.min(100, value))
      },
    })
    document.body.append(scroller)
    const content = document.createElement("div")
    box(content, 0, 600)
    rows = rowsOf()
    item = itemFor(rows, "bot:local:2")
    surface = {
      scroller,
      content,
      metrics: METRICS,
      baseRows: (dragged) => base(dragged, workspaceStore.get().collapsed),
      previewRows: (dragged, target) => previewFor(dragged, target, workspaceStore.get().collapsed),
    }
  })

  afterEach(() => {
    window.dispatchEvent(pointer("pointercancel", 0, 0))
    vi.useRealTimers()
    vi.unstubAllGlobals()
    document.body.replaceChildren()
  })

  it("ignores small mouse moves and lets the click through", () => {
    press()
    move(203)
    expect(sidebarDragStore.get()).toBeNull()
    window.dispatchEvent(pointer("pointerup", 20, 203))
    const onClick = vi.fn()
    row.addEventListener("click", onClick)
    row.click()
    expect(onClick).toHaveBeenCalledTimes(1)
    expect(moveItem).not.toHaveBeenCalled()
  })

  it("lifts the item past the threshold, tracks the target, drops into the folder and swallows the click", async () => {
    const target = base(item)
    press()
    move(yOf(target, "folder:ops", "middle"))
    expect(sidebarDragStore.get()).toMatchObject({ item: { rowKey: "bot:local:2" }, target: { container: "folder:ops", into: true }, grab: { offsetX: 20, offsetY: 4, height: 32 } })
    expect(document.body.classList.contains("select-none")).toBe(true)
    window.dispatchEvent(pointer("pointerup", 20, yOf(target, "folder:ops", "middle")))
    expect(sidebarDragStore.get()).toBeNull()
    expect(document.body.classList.contains("select-none")).toBe(false)
    await Promise.resolve()
    expect(moveItem).toHaveBeenCalledWith("local", { kind: "bot", id: 2, name: "Bob", folder: null }, "Ops")
    const onClick = vi.fn()
    row.addEventListener("click", onClick)
    row.click()
    expect(onClick).not.toHaveBeenCalled()
  })

  it("cancels on Escape and on pointercancel without moving anything", () => {
    press()
    move(20)
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }))
    expect(sidebarDragStore.get()).toBeNull()
    press()
    move(20)
    window.dispatchEvent(pointer("pointercancel", 20, 20))
    expect(sidebarDragStore.get()).toBeNull()
    window.dispatchEvent(pointer("pointerup", 20, 20))
    expect(moveItem).not.toHaveBeenCalled()
    expect(workspaceStore.get().sidebarOrder).toEqual([])
  })

  it("drops nothing when released outside the sidebar", () => {
    press()
    move(20)
    move(20, 900)
    expect(sidebarDragStore.get()?.target).toBeNull()
    window.dispatchEvent(pointer("pointerup", 900, 20))
    expect(moveItem).not.toHaveBeenCalled()
    expect(workspaceStore.get().sidebarOrder).toEqual([])
  })

  it("starts a touch drag only after a still long press and then blocks scrolling", () => {
    press("touch")
    window.dispatchEvent(pointer("pointermove", 22, 203))
    vi.advanceTimersByTime(249)
    expect(sidebarDragStore.get()).toBeNull()
    vi.advanceTimersByTime(1)
    expect(sidebarDragStore.get()?.item.rowKey).toBe("bot:local:2")
    const touch = new Event("touchmove", { cancelable: true })
    window.dispatchEvent(touch)
    expect(touch.defaultPrevented).toBe(true)
    window.dispatchEvent(pointer("pointerup", 20, 2000))
    expect(workspaceStore.get().sidebarOrder).toEqual(["bot:local:3", "bot:vps:4", "bot:local:2"])
  })

  it("leaves a touch that moves before the long press to the scroller", () => {
    press("touch")
    window.dispatchEvent(pointer("pointermove", 20, 230))
    vi.advanceTimersByTime(400)
    expect(sidebarDragStore.get()).toBeNull()
    const touch = new Event("touchmove", { cancelable: true })
    window.dispatchEvent(touch)
    expect(touch.defaultPrevented).toBe(false)
  })

  it("scrolls the list while the pointer rests near its bottom edge and releases the pointer capture", () => {
    press()
    move(590)
    vi.advanceTimersByTime(160)
    expect(surface.scroller.scrollTop).toBeGreaterThan(0)
    expect(capture).toHaveBeenCalledWith(1)
    window.dispatchEvent(pointer("pointerup", 20, 590))
    expect(release).toHaveBeenCalledWith(1)
  })

  it("swallows the click that follows releasing the button after Escape", () => {
    press()
    move(20)
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }))
    vi.advanceTimersByTime(1000)
    const onClick = vi.fn()
    row.addEventListener("click", onClick)
    window.dispatchEvent(pointer("pointerup", 20, 20))
    row.click()
    expect(onClick).not.toHaveBeenCalled()
    vi.advanceTimersByTime(400)
    row.click()
    expect(onClick).toHaveBeenCalledTimes(1)
  })

  it("keeps blocking scroll when the touched row leaves the document mid drag and never blocks the menu before a drag", () => {
    const menu = new Event("contextmenu", { cancelable: true })
    press("touch")
    window.dispatchEvent(menu)
    expect(menu.defaultPrevented).toBe(false)
    vi.advanceTimersByTime(250)
    row.remove()
    const touch = new Event("touchmove", { cancelable: true })
    row.dispatchEvent(touch)
    expect(touch.defaultPrevented).toBe(true)
  })

  it("opens a collapsed folder after hovering it for a moment", () => {
    workspaceStore.set({ ...workspaceStore.get(), collapsed: ["folder:ops"] })
    press()
    move(yOf(base(item, ["folder:ops"]), "folder:ops", "middle"))
    vi.advanceTimersByTime(432)
    expect(workspaceStore.get().collapsed).toEqual(["folder:ops"])
    vi.advanceTimersByTime(2)
    expect(workspaceStore.get().collapsed).toEqual([])
  })
})

function Preview({ onRows }: { onRows: (rows: SidebarRow[]) => void }) {
  const { rows } = useArrangedRows({ sessions: [], pinned: new Set(), collapsed: COLLAPSED, bots: BOTS, pinnedBots: PINNED, organized: ORGANIZED })
  onRows(rows)
  return null
}

const COLLAPSED = new Set<string>()
const PINNED = ["local:9"]

describe("live preview", () => {
  let root: Root
  let host: HTMLDivElement

  beforeEach(() => {
    ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
    workspaceStore.set({ ...workspaceStore.get(), sidebarOrder: [], pinnedBots: PINNED, collapsed: [] })
    pendingPlacementStore.set(new Map())
    sidebarDragStore.set(null)
    host = document.createElement("div")
    document.body.append(host)
    root = createRoot(host)
  })

  afterEach(() => {
    act(() => {
      root.unmount()
    })
    host.remove()
    sidebarDragStore.set(null)
    pendingPlacementStore.set(new Map())
  })

  it("opens the slot where the item will land and keeps it there while the move is pending", () => {
    let seen: SidebarRow[] = []
    act(() => {
      root.render(
        <Preview
          onRows={(rows) => {
            seen = rows
          }}
        />,
      )
    })
    const cy = itemFor(rowsOf(), "bot:local:3")
    act(() => {
      sidebarDragStore.set({ item: cy, target: { container: "folder:ops", before: "bot:local:1" }, grab: { offsetX: 0, offsetY: 0, width: 200, height: 32 } })
    })
    expect(labels(seen)).toEqual(["Pinned", "Pia", "[Ops]", "-Launch", "-Cy", "-Ada", "[Empty]", "Bob", "Vee"])
    act(() => {
      sidebarDragStore.set(null)
      workspaceStore.set({ ...workspaceStore.get(), sidebarOrder: ["group:local:5", "bot:local:3", "bot:local:1"] })
      pendingPlacementStore.set(new Map([["bot:local:3", "folder:ops"]]))
    })
    expect(labels(seen)).toEqual(["Pinned", "Pia", "[Ops]", "-Launch", "-Cy", "-Ada", "[Empty]", "Bob", "Vee"])
  })
})

describe("drag visuals", () => {
  let root: Root
  let host: HTMLDivElement

  beforeEach(() => {
    ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
    host = document.createElement("div")
    document.body.append(host)
    root = createRoot(host)
  })

  afterEach(() => {
    act(() => {
      root.unmount()
      sidebarDragStore.set(null)
    })
    host.remove()
  })

  it("highlights the folder under the item, marks the lifted row as a slot and floats a card", () => {
    const folder = rowsOf().find((row) => row.kind === "folder")
    if (folder?.kind !== "folder") throw new Error("expected a folder")
    act(() => {
      root.render(
        <>
          <FolderRow collapsed count={2} entering={false} entry={folder.entry} indicator="idle" rowKey={folder.rowKey} selected={false} />
          <BotRow collapsed={false} entering={false} entry={BOB} hasWorkers={false} selected={false} workers={[]} onToggleCollapse={() => {}} />
          <SidebarDragOverlay />
        </>,
      )
    })
    const folderRow = host.querySelector<HTMLElement>("[data-folder]")
    expect(folderRow?.dataset.dropActive).toBeUndefined()
    act(() => {
      sidebarDragStore.set({ item: itemFor(rowsOf(), "bot:local:2"), target: { container: "folder:ops", before: null, into: true }, grab: { offsetX: 0, offsetY: 0, width: 200, height: 32 } })
    })
    expect(folderRow?.dataset.dropActive).toBe("true")
    expect(folderRow?.className).toContain("ring-2")
    expect(host.querySelector<HTMLElement>('[data-bot="local:2"]')?.dataset.dragging).toBe("true")
    expect(host.querySelector("[data-drag-overlay]")?.textContent).toContain("Bob")
  })
})
