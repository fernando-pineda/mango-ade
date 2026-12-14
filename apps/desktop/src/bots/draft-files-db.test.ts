import { describe, expect, it } from "vitest"

import { indexedDbDraftFiles, type DraftFilesPersistence } from "./draft-files-db"

type Row = unknown

function fakeFactory(rows: Map<string, Row>, failOpen = false): IDBFactory {
  const settle = (run: () => void) => {
    queueMicrotask(run)
  }
  const request = <T,>(result: T) => {
    const req = {} as { result: T; onsuccess?: () => void; error?: Error }
    req.result = result
    settle(() => {
      req.onsuccess?.()
    })
    return req as unknown as IDBRequest<T>
  }
  const objectStore = () => ({
    getAllKeys: () => request([...rows.keys()]),
    getAll: () => request([...rows.values()]),
    put: (value: Row, key: string) => {
      rows.set(key, structuredClone(value))
    },
    delete: (key: string) => {
      rows.delete(key)
    },
  })
  const database = {
    createObjectStore: () => objectStore(),
    transaction: () => {
      const tx = { objectStore, oncomplete: undefined as undefined | (() => void) }
      settle(() => {
        settle(() => tx.oncomplete?.())
      })
      return tx
    },
  }
  return {
    open: () => {
      const req = { result: database } as {
        result: typeof database
        onupgradeneeded?: () => void
        onsuccess?: () => void
        onerror?: () => void
      }
      settle(() => {
        req.onupgradeneeded?.()
        if (failOpen) {
          Object.defineProperty(req, "error", { value: new Error("denied") })
          req.onerror?.()
        } else req.onsuccess?.()
      })
      return req as unknown as IDBOpenDBRequest
    },
  } as unknown as IDBFactory
}

function persistenceOver(factory: IDBFactory): DraftFilesPersistence {
  const persistence = indexedDbDraftFiles(factory)
  if (persistence === null) throw new Error("expected a persistence layer")
  return persistence
}

describe("indexedDbDraftFiles", () => {
  it("saves, loads and deletes the attachments of an agent", async () => {
    const rows = new Map<string, Row>()
    const persistence = persistenceOver(fakeFactory(rows))
    const file = new File(["png"], "cat.png", { type: "image/png" })
    await persistence.save("host:1", [{ id: "a", file }])
    expect(await persistence.load()).toEqual(new Map([["host:1", [{ id: "a", file }]]]))
    await persistence.save("host:1", [])
    expect(rows.size).toBe(0)
  })

  it("is unavailable without IndexedDB and rejects when it cannot open", async () => {
    expect(indexedDbDraftFiles(undefined)).toBeNull()
    const blocked = persistenceOver(fakeFactory(new Map(), true))
    await expect(blocked.load()).rejects.toThrow("denied")
  })
})
