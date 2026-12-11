export type MasonryLayout = { columnWidth: number; positions: { x: number; y: number }[]; height: number }

export function masonry(width: number, padding: readonly [number, number, number, number], columns: number, columnGap: number, rowGap: number, heights: readonly number[]): MasonryLayout {
  const count = Math.max(1, Math.round(columns))
  const inner = Math.max(0, width - padding[1] - padding[3])
  const columnWidth = Math.max(0, (inner - columnGap * (count - 1)) / count)
  const bottoms = Array.from({ length: count }, () => padding[0])
  const used = Array.from({ length: count }, () => false)
  const positions = heights.map((height) => {
    let column = 0
    for (let at = 1; at < count; at += 1) if ((bottoms[at] as number) < (bottoms[column] as number) - 1e-9) column = at
    const y = (bottoms[column] as number) + (used[column] === true ? rowGap : 0)
    bottoms[column] = y + height
    used[column] = true
    return { x: padding[3] + column * (columnWidth + columnGap), y }
  })
  return { columnWidth, positions, height: Math.max(...bottoms) + padding[2] }
}

export function masonryColumns(columns: string | null | undefined): number {
  const count = Number(columns?.trim())
  return Number.isInteger(count) && count >= 2 && count <= 12 ? count : 3
}
