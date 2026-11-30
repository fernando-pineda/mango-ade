import type { IBufferRange, Terminal } from "@xterm/xterm"

import { IS_MAC } from "@/lib/platform"

export type LinkHint = {
  show: (range: IBufferRange, action: string) => void
  hide: () => void
}

const CLICK = IS_MAC ? "⌘-click" : "Ctrl+click"
const GAP = 2

export function linkHint(term: Terminal): LinkHint {
  const screen = term.element?.querySelector(".xterm-screen")
  if (!(screen instanceof HTMLElement)) throw new Error("the terminal has no screen to show link hints on")
  const hint = document.createElement("div")
  hint.className =
    "xterm-hover pointer-events-none absolute z-10 flex max-w-[min(32rem,90%)] items-center gap-2 rounded-md bg-popover px-2 py-1 text-xs text-popover-foreground shadow-md ring-1 ring-foreground/10"
  hint.hidden = true
  const action = document.createElement("span")
  action.className = "min-w-0 wrap-anywhere"
  const click = document.createElement("span")
  click.className = "shrink-0 whitespace-nowrap text-muted-foreground"
  click.textContent = CLICK
  hint.append(action, click)
  screen.append(hint)

  const show = (range: IBufferRange, text: string) => {
    action.textContent = text
    hint.style.left = "0px"
    hint.style.top = "0px"
    hint.hidden = false
    const width = Math.ceil(hint.getBoundingClientRect().width)
    const cellWidth = screen.clientWidth / term.cols
    const cellHeight = screen.clientHeight / term.rows
    const top = term.buffer.active.viewportY
    const below = (range.end.y - top) * cellHeight + GAP
    const above = (range.start.y - 1 - top) * cellHeight - GAP - hint.offsetHeight
    const fitsBelow = below + hint.offsetHeight <= screen.clientHeight
    const left = Math.min((range.start.x - 1) * cellWidth, screen.clientWidth - width)
    hint.style.left = `${String(Math.max(0, left))}px`
    hint.style.top = `${String(fitsBelow ? below : Math.max(0, above))}px`
  }
  const hide = () => {
    hint.hidden = true
  }
  return { show, hide }
}
