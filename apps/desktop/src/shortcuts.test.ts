import { describe, expect, it } from "vitest"

import { actionFor } from "./shortcuts"

const none = { metaKey: false, ctrlKey: false, shiftKey: false, altKey: false }

describe("shortcuts", () => {
  it("maps Cmd chords on macOS", () => {
    expect(actionFor({ ...none, key: "d", metaKey: true }, true)).toEqual({ kind: "split", edge: "right" })
    expect(actionFor({ ...none, key: "D", metaKey: true, shiftKey: true }, true)).toEqual({ kind: "split", edge: "down" })
    expect(actionFor({ ...none, key: "ArrowLeft", metaKey: true, altKey: true }, true)).toEqual({ kind: "focus", direction: "left" })
    expect(actionFor({ ...none, key: "Enter", metaKey: true, shiftKey: true }, true)).toEqual({ kind: "zoom" })
    expect(actionFor({ ...none, key: "k", metaKey: true }, true)).toEqual({ kind: "palette" })
  })

  it("maps Ctrl+Shift chords on Linux, Alt standing in for Shift", () => {
    expect(actionFor({ ...none, key: "D", ctrlKey: true, shiftKey: true }, false)).toEqual({ kind: "split", edge: "right" })
    expect(actionFor({ ...none, key: "D", ctrlKey: true, shiftKey: true, altKey: true }, false)).toEqual({ kind: "split", edge: "down" })
    expect(actionFor({ ...none, key: "ArrowUp", ctrlKey: true, shiftKey: true, altKey: true }, false)).toEqual({ kind: "focus", direction: "up" })
    expect(actionFor({ ...none, key: "Enter", ctrlKey: true, shiftKey: true, altKey: true }, false)).toEqual({ kind: "zoom" })
    expect(actionFor({ ...none, key: "K", ctrlKey: true, shiftKey: true }, false)).toEqual({ kind: "palette" })
  })

  it("leaves terminal keys alone", () => {
    expect(actionFor({ ...none, key: "d", ctrlKey: true }, false)).toBeNull()
    expect(actionFor({ ...none, key: "k", ctrlKey: true }, true)).toBeNull()
    expect(actionFor({ ...none, key: "ArrowLeft", metaKey: true }, true)).toBeNull()
    expect(actionFor({ ...none, key: "x", metaKey: true }, true)).toBeNull()
  })
})
