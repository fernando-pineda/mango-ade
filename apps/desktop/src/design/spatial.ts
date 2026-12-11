import type { Rect } from "./types"

export class SpatialGrid<K> {
  readonly #cell: number
  readonly #cells = new Map<string, K[]>()
  readonly #rects = new Map<K, Rect>()

  constructor(cell = 2048) {
    this.#cell = cell
  }

  #span(rect: Rect): [number, number, number, number] {
    const cell = this.#cell
    return [Math.floor(rect.x / cell), Math.floor(rect.y / cell), Math.floor((rect.x + rect.width) / cell), Math.floor((rect.y + rect.height) / cell)]
  }

  insert(key: K, rect: Rect) {
    this.#rects.set(key, rect)
    const [left, top, right, bottom] = this.#span(rect)
    for (let x = left; x <= right; x += 1) {
      for (let y = top; y <= bottom; y += 1) {
        const id = `${String(x)}:${String(y)}`
        const list = this.#cells.get(id)
        if (list === undefined) this.#cells.set(id, [key])
        else list.push(key)
      }
    }
  }

  query(rect: Rect): K[] {
    const found = new Set<K>()
    const [left, top, right, bottom] = this.#span(rect)
    for (let x = left; x <= right; x += 1) {
      for (let y = top; y <= bottom; y += 1) {
        for (const key of this.#cells.get(`${String(x)}:${String(y)}`) ?? []) {
          if (found.has(key)) continue
          const bounds = this.#rects.get(key)
          if (bounds !== undefined && intersects(bounds, rect)) found.add(key)
        }
      }
    }
    return [...found]
  }

  get size(): number {
    return this.#rects.size
  }
}

export function intersects(a: Rect, b: Rect): boolean {
  return a.x <= b.x + b.width && b.x <= a.x + a.width && a.y <= b.y + b.height && b.y <= a.y + a.height
}

export function contains(outer: Rect, x: number, y: number): boolean {
  return x >= outer.x && x <= outer.x + outer.width && y >= outer.y && y <= outer.y + outer.height
}
