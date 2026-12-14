import { describe, expect, it } from "vitest"

import { COMMENT_HOTSPOT, commentCursorSvg, cursorFor, SELECT_HOTSPOT, selectCursorSvg } from "./cursors"

describe("custom cursors", () => {
  it("uses crisp SVG cursors with real hotspots per mode", () => {
    const comment = cursorFor("comment", "light", "idle")
    expect(comment).toMatch(/^url\("data:image\/svg\+xml,/)
    expect(comment.endsWith(` ${String(COMMENT_HOTSPOT[0])} ${String(COMMENT_HOTSPOT[1])}, crosshair`)).toBe(true)
    const select = cursorFor("select", "dark", "idle")
    expect(select.endsWith(` ${String(SELECT_HOTSPOT[0])} ${String(SELECT_HOTSPOT[1])}, default`)).toBe(true)
  })

  it("matches the canvas theme and only shows the hand while panning", () => {
    expect(commentCursorSvg("light")).not.toBe(commentCursorSvg("dark"))
    expect(selectCursorSvg("light")).toContain('fill="#111113"')
    expect(selectCursorSvg("dark")).toContain('fill="#f4f4f5"')
    expect(cursorFor("select", "light", "ready")).toBe("grab")
    expect(cursorFor("comment", "dark", "active")).toBe("grabbing")
  })
})
