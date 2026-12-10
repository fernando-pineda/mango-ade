import { describe, expect, it } from "vitest"

import { FOLD_SHAPES } from "@/components/application/agent-avatar/model"

import {
  AVATAR_COLORS,
  AVATAR_SHAPES,
  DEFAULT_AVATAR,
  avatarAppearance,
  avatarConfig,
  isBotActiveAvatarState,
  resolveSilhouette,
  silhouetteConfig,
  type AvatarState,
} from "./avatar-model"

const LEGACY_SHAPES = ["controller", "barbell", "mug", "lightbulb", "chat", "sprout", "watering-can", "circle", "blob", "cat", ""]

describe("silhouettes", () => {
  it("offers the nine BoardUI silhouettes", () => {
    expect(AVATAR_SHAPES.map((shape) => shape.id)).toEqual([...FOLD_SHAPES])
    expect(AVATAR_SHAPES).toHaveLength(9)
    expect(AVATAR_SHAPES.map((shape) => shape.name)).toContain("Slender")
  })

  it.each(FOLD_SHAPES)("keeps the %s silhouette as it is stored", (shape) => {
    expect(resolveSilhouette(shape)).toBe(shape)
    expect(avatarConfig({ shape, color: DEFAULT_AVATAR.color }, "idle").foldShape).toBe(shape)
  })

  it.each([
    ["controller", "star"],
    ["barbell", "flower"],
    ["mug", "cloud"],
    ["lightbulb", "diamond"],
    ["chat", "slender"],
    ["sprout", "shield"],
    ["watering-can", "flower"],
    ["circle", "pocket"],
  ])("maps the legacy shape %j onto the %s silhouette", (shape, silhouette) => {
    expect(resolveSilhouette(shape)).toBe(silhouette)
  })

  it.each(LEGACY_SHAPES)("maps the legacy shape %j onto one of the nine silhouettes", (shape) => {
    expect(FOLD_SHAPES).toContain(resolveSilhouette(shape))
  })

  it("spreads the legacy shapes over several silhouettes", () => {
    expect(new Set(LEGACY_SHAPES.map(resolveSilhouette)).size).toBeGreaterThan(4)
  })

  it("draws the silhouette picker tiles without a face or motion", () => {
    expect(silhouetteConfig({ shape: "star", color: DEFAULT_AVATAR.color })).toMatchObject({
      foldShape: "star",
      face: false,
      motion: 0,
      lookAt: "center",
    })
  })
})

describe("colors", () => {
  it("offers nine distinct hex colors", () => {
    expect(AVATAR_COLORS).toHaveLength(9)
    expect(new Set(AVATAR_COLORS.map((color) => color.id)).size).toBe(9)
    for (const color of AVATAR_COLORS) expect(color.id).toMatch(/^#[0-9a-f]{6}$/)
  })

  it("starts new agents on the orange paper", () => {
    expect(DEFAULT_AVATAR.color).toBe(AVATAR_COLORS.find((color) => color.name === "Orange")?.id)
  })

  it("keeps the palette colors on the BoardUI paper lightness", () => {
    for (const color of AVATAR_COLORS) {
      expect(avatarAppearance(color.id).lightness).toBeCloseTo(76, 0)
    }
  })

  it("keeps a stored legacy hex color", () => {
    const appearance = avatarAppearance("#ff6a1a")

    expect(appearance.hue).toBeCloseTo(21, 0)
    expect(appearance.saturation).toBeCloseTo(100, 0)
    expect(appearance.lightness).toBeCloseTo(55, 0)
    expect(appearance.lightEyes).toBe(false)
  })

  it("flips to light eyes on dark colors and keeps greys grey", () => {
    expect(avatarAppearance("#111827").lightEyes).toBe(true)
    expect(avatarAppearance("#e5e5e5")).toMatchObject({ saturation: 0, lightEyes: false })
  })

  it.each(["", "orange", "#fff", "#gggggg"])("falls back to the default color for %j", (color) => {
    expect(avatarAppearance(color)).toEqual(avatarAppearance(DEFAULT_AVATAR.color))
  })
})

describe("states", () => {
  const EYES: Record<AvatarState, string> = {
    idle: "neutral",
    thinking: "thinking",
    working: "focused",
    waiting: "curious",
    blocked: "worried",
    done: "happy",
  }

  it.each(Object.entries(EYES))("shows the %s state with %s eyes", (state, eyes) => {
    expect(avatarConfig(DEFAULT_AVATAR, state as AvatarState)).toMatchObject({ eyes, family: "fold", lookAt: "wander" })
  })

  it("counts thinking and working as active", () => {
    expect((Object.keys(EYES) as AvatarState[]).filter(isBotActiveAvatarState)).toEqual(["thinking", "working"])
  })
})
