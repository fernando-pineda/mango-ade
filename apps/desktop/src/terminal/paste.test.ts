import { afterEach, describe, expect, it, vi } from "vitest"

import { pasteStore, runPaste } from "./paste"

const KEY = "host:7"

function deferred() {
  let resolve: (text: string) => void = () => {}
  let reject: (error: unknown) => void = () => {}
  const promise = new Promise<string>((done, fail) => {
    resolve = done
    reject = fail
  })
  return { promise, resolve, reject }
}

afterEach(() => {
  vi.useRealTimers()
  pasteStore.set(new Map())
})

describe("runPaste", () => {
  it("inserts the returned text once and clears the progress", async () => {
    const insert = vi.fn()
    await runPaste(
      KEY,
      (onProgress) => {
        onProgress({ name: "shot.png", sent: 5, total: 10 })
        expect(pasteStore.get().get(KEY)).toMatchObject({ kind: "uploading", progress: { sent: 5, total: 10 } })
        return Promise.resolve("/pastes/7/a/shot.png")
      },
      insert,
    )
    expect(insert.mock.calls).toEqual([["/pastes/7/a/shot.png"]])
    expect(pasteStore.get().has(KEY)).toBe(false)
  })

  it("inserts nothing and shows the reason when the upload fails, then hides it", async () => {
    vi.useFakeTimers()
    const insert = vi.fn()
    await runPaste(KEY, () => Promise.reject(new Error("the place is unreachable")), insert)
    expect(insert).not.toHaveBeenCalled()
    expect(pasteStore.get().get(KEY)).toMatchObject({ kind: "failed", reason: "Error: the place is unreachable" })
    vi.advanceTimersByTime(6000)
    expect(pasteStore.get().has(KEY)).toBe(false)
  })

  it("ignores progress that arrives after the paste finished", async () => {
    let late: ((progress: { name: string; sent: number; total: number }) => void) | undefined
    await runPaste(
      KEY,
      (onProgress) => {
        late = onProgress
        return Promise.resolve("/p/x.png")
      },
      vi.fn(),
    )
    late?.({ name: "x.png", sent: 10, total: 10 })
    expect(pasteStore.get().has(KEY)).toBe(false)
  })

  it("does not insert an empty clipboard", async () => {
    const insert = vi.fn()
    await runPaste(KEY, () => Promise.resolve(""), insert)
    expect(insert).not.toHaveBeenCalled()
  })

  it("runs a second paste during a long upload and each paste clears only its own state", async () => {
    const insert = vi.fn()
    const long = deferred()
    const first = runPaste(
      KEY,
      (onProgress) => {
        onProgress({ name: "big.bin", sent: 1, total: 100 })
        return long.promise
      },
      insert,
    )
    await runPaste(KEY, () => Promise.resolve("typed text"), insert)
    expect(insert.mock.calls).toEqual([["typed text"]])
    expect(pasteStore.get().get(KEY)).toMatchObject({ kind: "uploading", progress: { name: "big.bin" } })
    long.resolve("/pastes/7/b/big.bin")
    await first
    expect(insert.mock.calls).toEqual([["typed text"], ["/pastes/7/b/big.bin"]])
    expect(pasteStore.get().has(KEY)).toBe(false)
  })
})
