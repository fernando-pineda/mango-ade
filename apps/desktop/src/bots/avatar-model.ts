import { EYES, FOLD_CONFIG, FOLD_SHAPES, type AvatarConfig } from "@/components/application/agent-avatar/model"

import type { BotSpec } from "./ipc"

export type AvatarState = "idle" | "thinking" | "working" | "waiting" | "blocked" | "done"

type Silhouette = AvatarConfig["foldShape"]

const PAPER_LIGHTNESS = 76

const PALETTE = [
  { name: "Blue", hue: 220, saturation: 85 },
  { name: "Teal", hue: 181, saturation: 49 },
  { name: "Violet", hue: 259, saturation: 75 },
  { name: "Pink", hue: 321, saturation: 74 },
  { name: "Red", hue: 0, saturation: 78 },
  { name: "Orange", hue: 31, saturation: 89 },
  { name: "Cyan", hue: 193, saturation: 78 },
  { name: "Lime", hue: 78, saturation: 72 },
  { name: "Green", hue: 145, saturation: 51 },
] as const

const EYES_BY_STATE: Record<AvatarState, AvatarConfig["eyes"]> = {
  idle: "neutral",
  thinking: "thinking",
  working: "focused",
  waiting: "curious",
  blocked: "worried",
  done: "happy",
}

const HEX_COLOR = /^#[0-9a-f]{6}$/i

function hslToHex(hue: number, saturation: number, lightness: number): string {
  const light = lightness / 100
  const chroma = (saturation / 100) * Math.min(light, 1 - light)
  const channel = (offset: number) => {
    const k = (offset + hue / 30) % 12
    const value = light - chroma * Math.max(-1, Math.min(k - 3, 9 - k, 1))
    return Math.round(255 * value)
      .toString(16)
      .padStart(2, "0")
  }
  return `#${channel(0)}${channel(8)}${channel(4)}`
}

function hexToAppearance(hex: string): Pick<AvatarConfig, "hue" | "saturation" | "lightness" | "lightEyes"> {
  const [red = 0, green = 0, blue = 0] = [1, 3, 5].map((index) => parseInt(hex.slice(index, index + 2), 16) / 255)
  const max = Math.max(red, green, blue)
  const min = Math.min(red, green, blue)
  const delta = max - min
  const light = (max + min) / 2
  let hue = 0
  if (delta > 0) {
    hue = max === red ? ((green - blue) / delta + 6) % 6 : max === green ? (blue - red) / delta + 2 : (red - green) / delta + 4
  }
  return {
    hue: hue * 60,
    saturation: delta > 0 ? (delta / (1 - Math.abs(2 * light - 1))) * 100 : 0,
    lightness: light * 100,
    lightEyes: light < 0.35,
  }
}

function isSilhouette(shape: string): shape is Silhouette {
  return (FOLD_SHAPES as readonly string[]).includes(shape)
}

function isEyes(eyes: string): eyes is AvatarConfig["eyes"] {
  return (EYES as readonly string[]).includes(eyes)
}

function hashOf(text: string): number {
  let hash = 0x811c9dc5
  for (let index = 0; index < text.length; index++) {
    hash = Math.imul(hash ^ text.charCodeAt(index), 0x01000193) >>> 0
  }
  return hash
}

export const AVATAR_COLORS = PALETTE.map(({ name, hue, saturation }) => ({ color: hslToHex(hue, saturation, PAPER_LIGHTNESS), name }))

export const DEFAULT_AVATAR: BotSpec["avatar"] = {
  shape: FOLD_CONFIG.foldShape,
  color: AVATAR_COLORS.find((swatch) => swatch.name === "Orange")?.color ?? "#ff9d4a",
  eyes: EYES_BY_STATE.idle,
}

export function resolveEyes(eyes?: string | null): AvatarConfig["eyes"] {
  return eyes != null && isEyes(eyes) ? eyes : EYES_BY_STATE.idle
}

export function resolveSilhouette(shape: string): Silhouette {
  if (isSilhouette(shape)) return shape
  return FOLD_SHAPES[hashOf(shape) % FOLD_SHAPES.length] ?? FOLD_CONFIG.foldShape
}

export function avatarHex(color: string): string {
  return HEX_COLOR.test(color) ? color : DEFAULT_AVATAR.color
}

export function avatarAppearance(color: string): Pick<AvatarConfig, "hue" | "saturation" | "lightness" | "lightEyes"> {
  return hexToAppearance(avatarHex(color))
}

export function avatarConfig(avatar: BotSpec["avatar"], state: AvatarState): AvatarConfig {
  return {
    ...FOLD_CONFIG,
    ...avatarAppearance(avatar.color),
    foldShape: resolveSilhouette(avatar.shape),
    eyes: state === "idle" ? resolveEyes(avatar.eyes) : EYES_BY_STATE[state],
  }
}

export function isBotActiveAvatarState(state: AvatarState): boolean {
  return state === "working" || state === "thinking"
}
