import type { Rect } from "./types"

type Styled = { style: Pick<CSSStyleDeclaration, "width" | "height" | "left" | "top" | "transform"> }
type StyleKey = keyof Styled["style"]

const NODE_KEYS: readonly StyleKey[] = ["width", "height", "left", "top"]
const LABEL_KEYS: readonly StyleKey[] = ["transform", "width"]

type Saved = { target: Styled; key: StyleKey; value: string; painted: string | null }

export type ResizeDom = { element: Styled | null; label: Styled | null; flex: boolean; saved: Saved[]; rect: Rect | null }

export const LABEL_GAP = 6

export function labelTransform(x: number, y: number): string {
  return `translate3d(calc(${String(x)}px * var(--zoom) + var(--cam-x)), calc(${String(y)}px * var(--zoom) + var(--cam-y)), 0) translateY(calc(-100% - ${String(LABEL_GAP)}px))`
}

export function labelWidth(width: number): string {
  return `calc(${String(width)}px * var(--zoom))`
}

export function beginResizeDom(element: Styled | null, label: Styled | null, flex: boolean): ResizeDom {
  const saved: Saved[] = []
  if (element !== null) for (const key of NODE_KEYS) saved.push({ target: element, key, value: element.style[key], painted: null })
  if (label !== null) for (const key of LABEL_KEYS) saved.push({ target: label, key, value: label.style[key], painted: null })
  return { element, label, flex, saved, rect: null }
}

function write(dom: ResizeDom, target: Styled, key: StyleKey, value: string) {
  target.style[key] = value
  const entry = dom.saved.find((item) => item.target === target && item.key === key)
  if (entry !== undefined) entry.painted = target.style[key]
}

export function paintResizeDom(dom: ResizeDom, rect: Rect) {
  dom.rect = rect
  if (dom.element !== null) {
    write(dom, dom.element, "width", `${String(rect.width)}px`)
    write(dom, dom.element, "height", `${String(rect.height)}px`)
    if (!dom.flex) {
      write(dom, dom.element, "left", `${String(rect.x)}px`)
      write(dom, dom.element, "top", `${String(rect.y)}px`)
    }
  }
  if (dom.label !== null) {
    write(dom, dom.label, "transform", labelTransform(rect.x, rect.y))
    write(dom, dom.label, "width", labelWidth(rect.width))
  }
}

export function syncResizeDom(dom: ResizeDom) {
  let overwritten = false
  for (const entry of dom.saved) {
    const current = entry.target.style[entry.key]
    if (entry.painted === null || current === entry.painted) continue
    entry.value = current
    overwritten = true
  }
  if (overwritten && dom.rect !== null) paintResizeDom(dom, dom.rect)
}

export function restoreResizeDom(dom: ResizeDom) {
  for (const { target, key, value } of dom.saved) target.style[key] = value
}
