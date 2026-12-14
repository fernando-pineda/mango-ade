import { describe, expect, it } from "vitest"

import type { ZoomChange } from "@/lib/ipc"

import { actionFor, actionOn } from "./shortcuts"

const CASES: [string, ZoomChange][] = [
  ["=", "in"],
  ["+", "in"],
  ["-", "out"],
  ["0", "reset"],
]

const NONE = { metaKey: false, ctrlKey: false, shiftKey: false, altKey: false }

describe("app zoom shortcuts", () => {
  it("zooms with Cmd on macOS and Ctrl on Linux", () => {
    for (const [key, change] of CASES) {
      expect(actionFor({ ...NONE, key, metaKey: true }, true)).toEqual({ kind: "appZoom", change })
      expect(actionFor({ ...NONE, key, ctrlKey: true }, false)).toEqual({ kind: "appZoom", change })
    }
  })

  it("leaves the keys to the terminal without the platform modifier", () => {
    expect(actionFor({ ...NONE, key: "-", ctrlKey: true }, true)).toBeNull()
    expect(actionFor({ ...NONE, key: "0", metaKey: true }, false)).toBeNull()
    expect(actionFor({ ...NONE, key: "=" }, true)).toBeNull()
  })
})

describe("shortcuts on a display", () => {
  const split = { ...NONE, key: "D", ctrlKey: true, shiftKey: true }
  const zoom = { ...NONE, key: "Enter", ctrlKey: true, shiftKey: true, altKey: true }
  const palette = { ...NONE, key: "K", ctrlKey: true, shiftKey: true }

  it("keeps the palette and drops split and zoom while a display is shown", () => {
    expect(actionOn("display", split, false)).toBeNull()
    expect(actionOn("display", zoom, false)).toBeNull()
    expect(actionOn("display", palette, false)).toEqual({ kind: "palette" })
  })

  it("keeps the palette and drops split and zoom while a bot is shown", () => {
    expect(actionOn("bot", split, false)).toBeNull()
    expect(actionOn("bot", zoom, false)).toBeNull()
    expect(actionOn("bot", palette, false)).toEqual({ kind: "palette" })
    expect(actionOn("bot", { ...NONE, key: "=", ctrlKey: true }, false)).toEqual({ kind: "appZoom", change: "in" })
  })

  it("leaves every key to the display while the owner has control", () => {
    expect(actionOn("control", palette, false)).toBeNull()
    expect(actionOn("control", { ...NONE, key: "=", ctrlKey: true }, false)).toBeNull()
  })
})

describe("Live Control shortcut", () => {
  it("opens with Cmd+Shift+Space on macOS and Ctrl+Shift+Space on Linux, also from other surfaces", () => {
    expect(actionFor({ ...NONE, key: " ", metaKey: true, shiftKey: true }, true)).toEqual({ kind: "liveControl" })
    expect(actionFor({ ...NONE, key: " ", ctrlKey: true, shiftKey: true }, false)).toEqual({ kind: "liveControl" })
    expect(actionFor({ ...NONE, key: " ", metaKey: true }, true)).toBeNull()
    expect(actionOn("live", { ...NONE, key: " ", metaKey: true, shiftKey: true }, true)).toEqual({ kind: "liveControl" })
    expect(actionOn("live", { ...NONE, key: "d", metaKey: true }, true)).toBeNull()
  })
})
