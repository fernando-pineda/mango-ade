import { describe, expect, it } from "vitest"

import type { MessageDto } from "./ipc"
import { isUiOptionSelection, selectionText } from "./ui-option-selection"

describe("isUiOptionSelection", () => {
  const user = (...parts: MessageDto["parts"]): MessageDto => ({ role: "user", parts, sentAtMs: 1 })
  const text = (value: string): MessageDto["parts"][number] => ({ type: "text", text: value })

  it("matches exactly what selectionText sends, including quotes, brackets and hyphenated ids", () => {
    const titles = ['Compact', 'The "Big" one', "Dense (v2)", "[Draft]"]
    for (const [index, title] of titles.entries()) {
      for (const id of ["compact", "dark-mode", "opt_2", String(index)]) {
        expect(isUiOptionSelection(user(text(selectionText({ id, title, preview: { type: "html", html: "<p></p>", height: 100 } }))))).toBe(true)
      }
    }
    expect(isUiOptionSelection(user(text('  [Selected UI option "Photo" (photo)]\n')))).toBe(true)
  })

  it("keeps real messages visible", () => {
    const pick = '[Selected UI option "Photo" (photo)]'
    expect(isUiOptionSelection(user(text(`I chose ${pick} because it is airy`)))).toBe(false)
    expect(isUiOptionSelection(user(text(`${pick}\nbut make it darker`)))).toBe(false)
    expect(isUiOptionSelection(user(text(pick), text("and more")))).toBe(false)
    expect(isUiOptionSelection(user(text(pick), { type: "image", mimeType: "image/png", data: "" }))).toBe(false)
    expect(isUiOptionSelection(user(text('[Selected UI option "Photo" (two words)]')))).toBe(false)
    expect(isUiOptionSelection(user(text('[Selected UI option "" ()]')))).toBe(false)
    expect(isUiOptionSelection({ role: "assistant", parts: [{ type: "text", text: pick }], sentAtMs: 1 })).toBe(false)
    expect(isUiOptionSelection({ role: "user", kind: "notice", parts: [{ type: "text", text: pick }], sentAtMs: 1 })).toBe(false)
    expect(isUiOptionSelection(user())).toBe(false)
  })
})
