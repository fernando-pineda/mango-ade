import { afterEach, beforeEach, describe, expect, it, vi, type MockInstance } from "vitest"

import { createAttachment } from "@/components/ai-elements/prompt-attachments"

import { indexedDbDraftFiles, type DraftFilesPersistence, type StoredDraftFile } from "./draft-files-db"
import { createDraftFilesStore } from "./drafts"

describe("bot drafts", () => {
  it("keeps a draft per agent across reloads and forgets it once cleared", async () => {
    localStorage.clear()
    const first = await import("./drafts")
    first.setBotDraft("host", 1, "Ship it")
    first.setBotDraft("host", 2, "Other agent")
    expect(JSON.parse(localStorage.getItem(first.BOT_DRAFTS_STORAGE_KEY) ?? "{}")).toEqual({
      "host:1": { text: "Ship it" },
      "host:2": { text: "Other agent" },
    })

    vi.resetModules()
    const reloaded = await import("./drafts")
    expect(reloaded.getBotDraft("host", 1)).toBe("Ship it")
    reloaded.setBotDraft("host", 1, "")
    reloaded.setBotDraft("host", 2, "")
    expect(localStorage.getItem(reloaded.BOT_DRAFTS_STORAGE_KEY)).toBeNull()
  })

  it("ignores a corrupted store", async () => {
    localStorage.setItem("mango.bot-drafts.v1", "{not json")
    vi.resetModules()
    const drafts = await import("./drafts")
    expect(drafts.getBotDraft("host", 1)).toBe("")
  })
})

const memoryPersistence = (initial: ReadonlyMap<string, readonly StoredDraftFile[]> = new Map()) => {
  const rows = new Map(initial)
  const saves: string[] = []
  const persistence: DraftFilesPersistence = {
    load: () => Promise.resolve(new Map(rows)),
    save: (key, files) => {
      saves.push(key)
      if (files.length === 0) rows.delete(key)
      else rows.set(key, files)
      return Promise.resolve()
    },
  }
  return { rows, saves, persistence }
}

const flushQueue = () => new Promise<void>((resolve) => { setTimeout(resolve, 0) })

const attach = (name: string, type = "image/png") => createAttachment(new File([name], name, { type }))

describe("bot draft attachments", () => {
  let revoke: MockInstance<typeof URL.revokeObjectURL>

  beforeEach(() => {
    revoke = vi.spyOn(URL, "revokeObjectURL")
  })

  afterEach(() => {
    revoke.mockRestore()
  })

  it("keeps attachments per agent and keeps their preview urls alive across reads", () => {
    const store = createDraftFilesStore(null)
    const cat = attach("cat.png")
    const dog = attach("dog.png")
    store.set("host:1", [cat])
    store.set("host:2", [dog])
    expect(store.get("host:1")).toEqual([cat])
    expect(store.get("host:2")).toEqual([dog])
    expect(store.get("host:3")).toEqual([])
    expect(cat.url.startsWith("blob:")).toBe(true)
    expect(revoke).not.toHaveBeenCalled()
  })

  it("returns the same empty list for an agent without attachments", () => {
    const store = createDraftFilesStore(null)
    expect(store.get("host:1")).toBe(store.get("host:2"))
  })

  it("restores detached attachments in front of newer ones without duplicating", () => {
    const store = createDraftFilesStore(null)
    const first = attach("first.png")
    const second = attach("second.png")
    store.set("host:1", [second])
    store.restore("host:1", [first, second])
    expect(store.get("host:1").map((item) => item.name)).toEqual(["first.png", "second.png"])
  })

  it("revokes every preview url when an agent is discarded", () => {
    const store = createDraftFilesStore(null)
    const cat = attach("cat.png")
    const dog = attach("dog.png")
    store.set("host:1", [cat, dog])
    store.discard("host:1")
    expect(store.get("host:1")).toEqual([])
    expect(revoke).toHaveBeenCalledWith(cat.url)
    expect(revoke).toHaveBeenCalledWith(dog.url)
  })

  it("persists attachments and rebuilds them with live preview urls after a reload", async () => {
    const disk = memoryPersistence()
    const store = createDraftFilesStore(disk.persistence)
    const cat = attach("cat.png")
    store.set("host:1", [cat])
    await flushQueue()
    expect([...disk.rows.keys()]).toEqual(["host:1"])

    const reloaded = createDraftFilesStore(disk.persistence)
    await flushQueue()
    const [restored] = reloaded.get("host:1")
    expect(restored).toMatchObject({ id: cat.id, name: "cat.png", mediaType: "image/png", size: cat.size })
    expect(restored?.url.startsWith("blob:")).toBe(true)
    expect(restored?.url).not.toBe(cat.url)
    expect(await restored?.file.text()).toBe("cat.png")
  })

  it("forgets persisted attachments once they are removed", async () => {
    const disk = memoryPersistence()
    const store = createDraftFilesStore(disk.persistence)
    store.set("host:1", [attach("cat.png")])
    store.set("host:1", [])
    await flushQueue()
    expect(disk.rows.size).toBe(0)
  })

  it("keeps what the user changed while stored attachments were still loading", async () => {
    const stored = new Map([["host:1", [{ id: "old", file: new File(["old"], "old.png", { type: "image/png" }) }]]])
    const disk = memoryPersistence(stored)
    const store = createDraftFilesStore(disk.persistence)
    store.set("host:1", [attach("fresh.png")])
    store.set("host:1", [])
    await flushQueue()
    expect(store.get("host:1")).toEqual([])
    expect(disk.rows.size).toBe(0)
  })

  it("does not touch the store when there was nothing to clear", async () => {
    const disk = memoryPersistence()
    const store = createDraftFilesStore(disk.persistence)
    await flushQueue()
    store.set("host:1", [])
    store.discard("host:1")
    await flushQueue()
    expect(disk.saves).toEqual([])
  })

  it("works without a store and when the store fails", async () => {
    const failing: DraftFilesPersistence = {
      load: () => Promise.reject(new Error("blocked")),
      save: () => Promise.reject(new Error("blocked")),
    }
    const store = createDraftFilesStore(failing)
    const cat = attach("cat.png")
    store.set("host:1", [cat])
    await flushQueue()
    expect(store.get("host:1")).toEqual([cat])
    expect(indexedDbDraftFiles(undefined)).toBeNull()
  })
})
