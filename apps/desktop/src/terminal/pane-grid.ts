import { rects, type Layout } from "@/layout/tree"

export const PANE_BORDER_PX = 1
export const PANE_PADDING_PX = 4
export const FULL = { x: 0, y: 0, width: 1, height: 1 }

const INSET_PX = 2 * (PANE_BORDER_PX + PANE_PADDING_PX)
const SCROLLBAR_PX = 14
const MIN_COLS = 2
const MIN_ROWS = 1

export type Box = { width: number; height: number }
export type Grid = { cols: number; rows: number }

export function paneBoxes(layout: Layout, zoomed: string | null, area: Box): Map<string, Box> {
  const placed = zoomed === null ? rects(layout) : new Map([[zoomed, FULL]])
  return new Map(
    [...placed].map(([id, rect]) => [
      id,
      { width: rect.width * area.width - INSET_PX, height: rect.height * area.height - INSET_PX },
    ]),
  )
}

export function gridFor(box: Box, cell: Box): Grid {
  return {
    cols: Math.max(MIN_COLS, Math.floor((box.width - SCROLLBAR_PX) / cell.width)),
    rows: Math.max(MIN_ROWS, Math.floor(box.height / cell.height)),
  }
}
