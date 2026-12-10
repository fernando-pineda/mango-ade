import type { IBufferRange } from "@xterm/xterm"

import { IS_MAC } from "@/lib/platform"

export type LinkHintTerminal = {
  readonly element: { querySelector: (selector: string) => object | null } | undefined
  readonly cols: number
  readonly rows: number
  readonly buffer: { readonly active: { readonly viewportY: number } }
}

export type LinkHint = {
  show: (range: IBufferRange, action: string) => void
  hide: () => void
  dispose: () => void
}

const CLICK = IS_MAC ? "⌘-click" : "Ctrl+click"
const GAP = 2
const HINT_CLASS =
  "xterm-hover pointer-events-none absolute z-10 flex max-w-[min(32rem,90%)] items-center gap-2 rounded-md bg-background-primary-default px-2 py-1 text-xs text-text-primary shadow-md ring-1 ring-border-button-default"

export function linkHint(term: LinkHintTerminal): LinkHint {
  const screen = term.element?.querySelector(".xterm-screen")
  if (!(screen instanceof HTMLElement)) throw new Error("the terminal has no screen to show link hints on")

  const hint = document.createElement("div")
  hint.className = HINT_CLASS
  hint.hidden = true
  const action = document.createElement("span")
  action.className = "min-w-0 wrap-anywhere"
  const click = document.createElement("span")
  click.className = "shrink-0 whitespace-nowrap text-text-secondary"
  click.textContent = CLICK
  hint.append(action, click)
  screen.append(hint)

  const place = (range: IBufferRange) => {
    hint.style.left = "0px"
    hint.style.top = "0px"
    const rect = hint.getBoundingClientRect()
    const width = Math.ceil(rect.width)
    const height = Math.ceil(rect.height || hint.offsetHeight)
    const cellWidth = screen.clientWidth / term.cols
    const cellHeight = screen.clientHeight / term.rows
    const top = term.buffer.active.viewportY
    const below = (range.end.y - top) * cellHeight + GAP
    const above = (range.start.y - 1 - top) * cellHeight - GAP - height
    const spaceBelow = screen.clientHeight - below
    const spaceAbove = (range.start.y - 1 - top) * cellHeight - GAP
    const fitsBelow = below + height <= screen.clientHeight
    const preferredTop = fitsBelow ? below : above >= 0 ? above : spaceBelow >= spaceAbove ? below : above
    const left = Math.max(0, Math.min((range.start.x - 1) * cellWidth, screen.clientWidth - width))
    hint.style.left = `${String(left)}px`
    hint.style.top = `${String(Math.max(0, Math.min(preferredTop, screen.clientHeight - height)))}px`
  }

  const show = (range: IBufferRange, text: string) => {
    action.textContent = text
    hint.hidden = false
    place(range)
  }

  const hide = () => {
    hint.hidden = true
  }

  const dispose = () => {
    hint.remove()
  }

  return { show, hide, dispose }
}
