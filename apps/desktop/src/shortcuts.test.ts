import { describe, expect, it } from "vitest"

import type { ZoomChange } from "@/lib/ipc"

import { actionFor } from "./shortcuts"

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
