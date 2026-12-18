// @vitest-environment jsdom
import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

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
  moveToFolder: vi.fn(() => Promise.resolve()),
}))

import type { BotEntry, GroupEntry } from "@/sidebar/rows"

import { BotRow } from "./bot-row"
import { moveToFolder } from "./organization"
import { dropTargetAt, organizationDragStore, organizationErrorStore, type DragSource } from "./organization-drag"
import { FolderRow, GroupRow, OrganizationDragPill } from "./organization-rows"

const SOURCE: DragSource = { place: "local", key: "local:1", target: { kind: "bot", id: 1, name: "Ada", folder: null } }

function html(markup: string): Element {
  const host = document.createElement("div")
  host.innerHTML = markup
  return host.firstElementChild as Element
}

describe("dropTargetAt", () => {
  it("targets a folder row or any row nested in it, but only on the same place", () => {
    expect(dropTargetAt(html('<div data-drop-folder="7" data-drop-place="local"><span></span></div>').firstElementChild, SOURCE)).toEqual({ kind: "folder", folder: 7 })
    expect(dropTargetAt(html('<div data-drop-folder="7" data-drop-place="vps"></div>'), SOURCE)).toBeNull()
  })

  it("ignores the folder the item is already in", () => {
    const inFolder: DragSource = { ...SOURCE, target: { ...SOURCE.target, folder: 7 } }
    expect(dropTargetAt(html('<div data-drop-folder="7" data-drop-place="local"></div>'), inFolder)).toBeNull()
  })

  it("targets the root only for an item that sits in a folder", () => {
    const root = html("<div data-drop-root><b></b></div>")
    const inFolder: DragSource = { ...SOURCE, target: { ...SOURCE.target, folder: 7 } }
    expect(dropTargetAt(root.firstElementChild, inFolder)).toEqual({ kind: "root" })
    expect(dropTargetAt(root.firstElementChild, SOURCE)).toBeNull()
    expect(dropTargetAt(null, inFolder)).toBeNull()
  })
})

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

const GROUP: GroupEntry = {
  key: "group:local:5",
  place: "local",
  placeLabel: "local",
  listed: { group: { id: 5, spec: { name: "Launch", members: [{ bot: 1, reply_without_mention: false }] }, folder: null }, replying: [] },
  members: [],
  unseen: false,
}

function pointer(type: string, x: number, y: number): Event {
  return new MouseEvent(type, { bubbles: true, cancelable: true, button: 0, clientX: x, clientY: y })
}

describe("sidebar drag and drop", () => {
  let root: Root
  let host: HTMLDivElement
  let target: Element | null

  const render = (place = "local") => {
    act(() => {
      root.render(
        <div data-agents-list="" data-drop-root="">
          <FolderRow collapsed={false} count={1} entering={false} entry={{ key: `${place}:7`, place, placeLabel: place, folder: { id: 7, name: "Ops" } }} indicator="idle" rowKey="folder:local:7" selected={false} />
          <BotRow collapsed={false} entering={false} entry={bot(1, "Ada", null)} hasWorkers={false} selected={false} workers={[]} onToggleCollapse={() => {}} />
          <BotRow collapsed={false} entering={false} entry={bot(2, "Bob", 7)} guides={[false]} hasWorkers={false} selected={false} workers={[]} onToggleCollapse={() => {}} />
          <GroupRow entering={false} entry={GROUP} guides={[]} selected={false} />
          <OrganizationDragPill />
        </div>,
      )
    })
  }

  const row = (selector: string) => host.querySelector<HTMLElement>(selector) as HTMLElement
  const press = (selector: string) => {
    act(() => {
      row(selector).dispatchEvent(pointer("pointerdown", 10, 10))
    })
  }
  const move = (x: number, y: number) => {
    act(() => {
      window.dispatchEvent(pointer("pointermove", x, y))
    })
  }
  const release = () => {
    act(() => {
      window.dispatchEvent(pointer("pointerup", 10, 60))
    })
  }

  beforeEach(() => {
    ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
    vi.mocked(moveToFolder).mockClear()
    organizationErrorStore.set(null)
    document.elementFromPoint = () => target
    target = null
    host = document.createElement("div")
    document.body.append(host)
    root = createRoot(host)
    render()
  })

  afterEach(async () => {
    act(() => {
      root.unmount()
    })
    host.remove()
    await new Promise((resolve) => setTimeout(resolve, 0))
  })

  it("moves an unfiled agent into the folder it is dropped on and highlights it while hovering", () => {
    press('[data-bot="local:1"]')
    target = row("[data-folder]")
    move(10, 60)
    expect(row("[data-folder]").dataset.dropActive).toBe("true")
    expect(row('[data-bot="local:1"]').className).toContain("opacity-40")
    expect(host.querySelector("[data-drag-pill]")?.textContent).toBe("Ada")
    release()
    expect(moveToFolder).toHaveBeenCalledWith("local", { kind: "bot", id: 1, name: "Ada", folder: null }, 7)
    expect(organizationDragStore.get()).toBeNull()
    expect(row("[data-folder]").dataset.dropActive).toBeUndefined()
  })

  it("moves a group into a folder when it is dropped on a row nested inside that folder", () => {
    press('[data-group="group:local:5"]')
    target = row('[data-bot="local:2"]')
    move(10, 60)
    release()
    expect(moveToFolder).toHaveBeenCalledWith("local", { kind: "group", id: 5, name: "Launch", folder: null }, 7)
  })

  it("moves a foldered agent back to the root when it is dropped outside any folder", () => {
    press('[data-bot="local:2"]')
    target = row("[data-agents-list]")
    move(10, 60)
    expect(organizationDragStore.get()?.over).toEqual({ kind: "root" })
    release()
    expect(moveToFolder).toHaveBeenCalledWith("local", { kind: "bot", id: 2, name: "Bob", folder: 7 }, null)
  })

  it("does nothing for the folder it is already in, an unfiled agent dropped on the root, or another place", () => {
    press('[data-bot="local:2"]')
    target = row('[data-bot="local:2"]')
    move(10, 60)
    release()
    press('[data-bot="local:1"]')
    target = row("[data-agents-list]")
    move(10, 60)
    release()
    render("vps")
    press('[data-bot="local:1"]')
    target = row("[data-folder]")
    move(10, 60)
    expect(row("[data-folder]").dataset.dropActive).toBeUndefined()
    release()
    expect(moveToFolder).not.toHaveBeenCalled()
  })

  it("leaves a click without movement alone and lets the click through", () => {
    const onClick = vi.fn()
    row('[data-bot="local:1"]').addEventListener("click", onClick)
    press('[data-bot="local:1"]')
    target = row("[data-folder]")
    move(11, 11)
    release()
    act(() => {
      row('[data-bot="local:1"]').click()
    })
    expect(moveToFolder).not.toHaveBeenCalled()
    expect(onClick).toHaveBeenCalledTimes(1)
  })

  it("swallows the click that ends a drag so the dropped row does not open", () => {
    const onClick = vi.fn()
    row('[data-bot="local:1"]').addEventListener("click", onClick)
    press('[data-bot="local:1"]')
    target = row("[data-folder]")
    move(10, 60)
    release()
    act(() => {
      row('[data-bot="local:1"]').click()
    })
    expect(onClick).not.toHaveBeenCalled()
  })

  it("reports a failed move in the sidebar", async () => {
    vi.mocked(moveToFolder).mockRejectedValueOnce(new Error("boom"))
    press('[data-bot="local:1"]')
    target = row("[data-folder]")
    move(10, 60)
    release()
    await act(async () => {
      await Promise.resolve()
    })
    expect(organizationErrorStore.get()).toContain("Could not move Ada")
  })
})
