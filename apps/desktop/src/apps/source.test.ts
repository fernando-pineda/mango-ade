import { describe, expect, it } from "vitest"

import { changedFiles, mergeFiles } from "./source"

const file = (path: string, text: string | null) => ({ path, bytes: text?.length ?? 4, text, base64: text === null ? "AAAA" : null })

describe("app source edits", () => {
  it("lists only text files whose content changed", () => {
    const files = [file("index.html", "<p>"), file("app.js", "1")]
    expect(changedFiles(files, new Map([["index.html", "<p>"], ["app.js", "2"], ["new.css", ""]]))).toEqual([
      { path: "app.js", text: "2" },
      { path: "new.css", text: "" },
    ])
  })

  it("keeps unsaved edits and new files when the app changes underneath", () => {
    const before = [file("index.html", "<p>v1"), file("app.js", "1"), file("draft.css", "")]
    const fresh = [file("index.html", "<p>v2"), file("logo.png", null)]
    const edits = new Map([["index.html", "<p>mine"], ["app.js", "1"], ["draft.css", "a{}"]])
    const merged = mergeFiles(before, fresh, edits)
    expect(merged.files.map((entry) => entry.path)).toEqual(["index.html", "logo.png", "draft.css"])
    expect([...merged.edits]).toEqual([["index.html", "<p>mine"], ["draft.css", "a{}"]])
    expect(mergeFiles(before, [file("index.html", "<p>mine")], new Map([["index.html", "<p>mine"]])).edits.size).toBe(0)
  })
})
