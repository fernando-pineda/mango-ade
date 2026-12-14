import type { Direction } from "@/layout/tree"
import type { ZoomChange } from "@/lib/ipc"
import { IS_MAC } from "@/lib/platform"

export type Action =
  | { kind: "palette" }
  | { kind: "split"; edge: "right" | "down" }
  | { kind: "focus"; direction: Direction }
  | { kind: "zoom" }
  | { kind: "appZoom"; change: ZoomChange }
  | { kind: "liveControl" }

type Keys = Pick<KeyboardEvent, "key" | "metaKey" | "ctrlKey" | "shiftKey" | "altKey">

const ARROWS: Record<string, Direction> = {
  ArrowLeft: "left",
  ArrowRight: "right",
  ArrowUp: "up",
  ArrowDown: "down",
}

const APP_ZOOM_KEYS: Record<string, ZoomChange> = {
  "=": "in",
  "+": "in",
  "-": "out",
  "0": "reset",
}

function appZoomFor(keys: Keys, mac: boolean): ZoomChange | null {
  const modifier = mac ? keys.metaKey && !keys.ctrlKey : keys.ctrlKey && !keys.metaKey
  if (!modifier || keys.altKey) return null
  return APP_ZOOM_KEYS[keys.key] ?? null
}

export function actionFor(keys: Keys, mac: boolean): Action | null {
  const change = appZoomFor(keys, mac)
  if (change) return { kind: "appZoom", change }
  const modifier = mac ? keys.metaKey && !keys.ctrlKey : keys.ctrlKey && keys.shiftKey && !keys.metaKey
  if (!modifier) return null
  const refine = mac ? keys.shiftKey : keys.altKey
  const option = keys.altKey
  const key = keys.key.length === 1 ? keys.key.toLowerCase() : keys.key
  const arrow = ARROWS[key]
  if (arrow) return option && (mac ? !keys.shiftKey : true) ? { kind: "focus", direction: arrow } : null
  if (key === "k" && !refine && !(mac && option)) return { kind: "palette" }
  if (key === "d" && !(mac && option)) return { kind: "split", edge: refine ? "down" : "right" }
  if (key === "Enter" && refine && !(mac && option)) return { kind: "zoom" }
  if (key === " " && keys.shiftKey && !option) return { kind: "liveControl" }
  return null
}

export type Surface = "terminals" | "display" | "bot" | "control" | "live"

export function actionOn(surface: Surface, keys: Keys, mac: boolean): Action | null {
  if (surface === "control") return null
  const action = actionFor(keys, mac)
  if (surface !== "terminals" && action && action.kind !== "palette" && action.kind !== "appZoom" && action.kind !== "liveControl") return null
  return action
}

export const PALETTE_SHORTCUT = IS_MAC ? "⌘K" : "Ctrl+Shift+K"

export const LIVE_SHORTCUT = IS_MAC ? "⌘⇧Space" : "Ctrl+Shift+Space"
