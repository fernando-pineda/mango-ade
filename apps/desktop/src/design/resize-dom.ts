import type { Rect } from "./types"

type Styled = { style: Pick<CSSStyleDeclaration, "width" | "height" | "left" | "top" | "transform" | "maxWidth"> }
type StyleKey = keyof Styled["style"]

const NODE_KEYS: readonly StyleKey[] = ["width", "height", "left", "top"]
const LABEL_KEYS: readonly StyleKey[] = ["transform", "maxWidth"]

export type ResizeDom = { element: Styled | null; label: Styled | null; flex: boolean; saved: { target: Styled; key: StyleKey; value: string }[] }

export function labelTransform(x: number, y: number): string {
  return `translate3d(calc(${String(x)}px * var(--zoom) + var(--cam-x)), calc(${String(y)}px * var(--zoom) + var(--cam-y)), 0) translateY(-100%)`
}

export function labelMaxWidth(width: number): string {
  return `calc(${String(width)}px * var(--zoom))`
}

export function beginResizeDom(element: Styled | null, label: Styled | null, flex: boolean): ResizeDom {
  const saved: ResizeDom["saved"] = []
  if (element !== null) for (const key of NODE_KEYS) saved.push({ target: element, key, value: element.style[key] })
  if (label !== null) for (const key of LABEL_KEYS) saved.push({ target: label, key, value: label.style[key] })
  return { element, label, flex, saved }
}

export function paintResizeDom(dom: ResizeDom, rect: Rect) {
  if (dom.element !== null) {
    dom.element.style.width = `${String(rect.width)}px`
    dom.element.style.height = `${String(rect.height)}px`
    if (!dom.flex) {
      dom.element.style.left = `${String(rect.x)}px`
      dom.element.style.top = `${String(rect.y)}px`
    }
  }
  if (dom.label !== null) {
    dom.label.style.transform = labelTransform(rect.x, rect.y)
    dom.label.style.maxWidth = labelMaxWidth(rect.width)
  }
}

export function restoreResizeDom(dom: ResizeDom) {
  for (const { target, key, value } of dom.saved) target.style[key] = value
}
