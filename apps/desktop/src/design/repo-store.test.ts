import { describe, expect, it } from "vitest"

import { writeBatches } from "./repo-store"

describe("repo sync batches", () => {
  it("splits large syncs under the daemon file and byte limits", () => {
    const many = Array.from({ length: 250 }, (_, at) => ({ path: `src/design/P${String(at)}.tsx`, text: "x" }))
    expect(writeBatches(many).map((batch) => batch.length)).toEqual([100, 100, 50])
    const big = "y".repeat(3 * 1024 * 1024)
    expect(writeBatches([{ path: "a.tsx", text: big }, { path: "b.tsx", text: big }]).map((batch) => batch.length)).toEqual([1, 1])
  })
})
