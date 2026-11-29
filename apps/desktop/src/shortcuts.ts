import type { Direction } from "@/layout/tree"
import { IS_MAC } from "@/lib/platform"

export type Action =
  | { kind: "palette" }
  | { kind: "split"; edge: "right" | "down" }
  | { kind: "focus"; direction: Direction }
  | { kind: "zoom" }

type Keys = Pick<KeyboardEvent, "key" | "metaKey" | "ctrlKey" | "shiftKey" | "altKey">

const ARROWS: Record<string, Direction> = {
  ArrowLeft: "left",
  ArrowRight: "right",
  ArrowUp: "up",
  ArrowDown: "down",
}

export function actionFor(keys: Keys, mac: boolean): Action | null {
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
  return null
}

export const PALETTE_SHORTCUT = IS_MAC ? "⌘K" : "Ctrl+Shift+K"
