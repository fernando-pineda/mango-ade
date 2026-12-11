import { describe, expect, it } from "vitest"

import { EYES } from "@/components/application/agent-avatar/model"

import { emotionKeyTarget } from "./emotion-picker"
import { SHAPE_ARC_REACH, shapeArcOpacity, shapeArcPoint } from "./shape-arc"

const STAGE_HEIGHT = 360
const ARC_HEIGHT = 126
const SLOT_TOP = 35
const SLOT_SIZE = 56
const NARROWEST_STAGE = 356

describe("shape arc", () => {
  const distances = Array.from({ length: 801 }, (_, index) => -4 + index / 100)

  it("draws every visible shape whole inside the narrowest stage", () => {
    for (const distance of distances.filter((value) => shapeArcOpacity(value) > 0)) {
      const { x, y } = shapeArcPoint(distance)
      const top = STAGE_HEIGHT - ARC_HEIGHT + SLOT_TOP + y
      expect(Math.abs(x) + SLOT_SIZE / 2, `distance ${distance}`).toBeLessThanOrEqual(NARROWEST_STAGE / 2)
      expect(top, `distance ${distance}`).toBeGreaterThanOrEqual(0)
      expect(top + SLOT_SIZE, `distance ${distance}`).toBeLessThanOrEqual(STAGE_HEIGHT)
    }
  })

  it("shows the centered shape and two neighbours on each side fully, and hides the rest", () => {
    for (const distance of [-2, -1, 0, 1, 2]) expect(shapeArcOpacity(distance)).toBe(1)
    for (const distance of [-3, -SHAPE_ARC_REACH, SHAPE_ARC_REACH, 3, 4]) expect(shapeArcOpacity(distance)).toBe(0)
  })
})

describe("emotion picker keys", () => {
  it("moves through the chips with the arrow keys and wraps around", () => {
    expect(emotionKeyTarget("ArrowRight", 0)).toBe(1)
    expect(emotionKeyTarget("ArrowDown", 3)).toBe(4)
    expect(emotionKeyTarget("ArrowLeft", 0)).toBe(EYES.length - 1)
    expect(emotionKeyTarget("ArrowUp", 5)).toBe(4)
    expect(emotionKeyTarget("ArrowRight", EYES.length - 1)).toBe(0)
  })

  it("jumps to the ends and ignores other keys", () => {
    expect(emotionKeyTarget("Home", 7)).toBe(0)
    expect(emotionKeyTarget("End", 7)).toBe(EYES.length - 1)
    expect(emotionKeyTarget("Enter", 7)).toBeNull()
  })

  it("starts from the first chip when none has focus", () => {
    expect(emotionKeyTarget("ArrowRight", -1)).toBe(0)
  })
})
