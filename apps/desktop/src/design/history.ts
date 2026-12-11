import type { NodeOp } from "./types"

export type HistoryEntry = { page: number; ops: NodeOp[]; inverse: NodeOp[]; key: string | null; at: number }

const LIMIT = 200
const COALESCE_MS = 1000

export class History {
  #past: HistoryEntry[] = []
  #future: HistoryEntry[] = []

  push(entry: HistoryEntry) {
    this.#future = []
    const last = this.#past.at(-1)
    if (last !== undefined && entry.key !== null && last.key === entry.key && last.page === entry.page && entry.at - last.at < COALESCE_MS) {
      this.#past[this.#past.length - 1] = { ...last, ops: [...last.ops, ...entry.ops], inverse: [...entry.inverse, ...last.inverse], at: entry.at }
      return
    }
    this.#past.push(entry)
    if (this.#past.length > LIMIT) this.#past.shift()
  }

  undo(): HistoryEntry | undefined {
    const entry = this.#past.pop()
    if (entry !== undefined) this.#future.push(entry)
    return entry
  }

  redo(): HistoryEntry | undefined {
    const entry = this.#future.pop()
    if (entry !== undefined) this.#past.push(entry)
    return entry
  }

  forgetPage(page: number) {
    this.#past = this.#past.filter((entry) => entry.page !== page)
    this.#future = this.#future.filter((entry) => entry.page !== page)
  }

  clear() {
    this.#past = []
    this.#future = []
  }

  get canUndo(): boolean {
    return this.#past.length > 0
  }

  get canRedo(): boolean {
    return this.#future.length > 0
  }
}
