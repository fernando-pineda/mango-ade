import { useEffect } from "react"

import { createStore } from "@/lib/store"

export const MAX_LIVE_CODE = 64
export const GRANTS_PER_FRAME = 8

const granted = createStore<readonly string[]>([])
const holders = new Map<string, (number | null)[]>()
let ranks: ReadonlyMap<number, number> = new Map()
let scheduled = false

const nextFrame: (run: () => void) => void = (run) => {
  if (typeof requestAnimationFrame === "function") requestAnimationFrame(run)
  else setTimeout(run, 16)
}

function rank(key: string): number {
  return Math.min(...(holders.get(key) ?? []).map((page) => (page === null ? -1 : (ranks.get(page) ?? Number.MAX_SAFE_INTEGER))))
}

export function rebalanceLiveSlots() {
  scheduled = false
  const wanted = [...holders.keys()].sort((a, b) => rank(a) - rank(b)).slice(0, MAX_LIVE_CODE)
  const keep = new Set(wanted)
  const current = granted.get()
  const kept = current.filter((key) => keep.has(key))
  const have = new Set(kept)
  const fresh = wanted.filter((key) => !have.has(key))
  const next = [...kept, ...fresh.slice(0, GRANTS_PER_FRAME)]
  if (next.length !== current.length || next.some((key, at) => key !== current[at])) granted.set(next)
  if (fresh.length > GRANTS_PER_FRAME) schedule()
}

function schedule() {
  if (scheduled) return
  scheduled = true
  nextFrame(rebalanceLiveSlots)
}

export function claimLiveSlot(key: string, page: number | null) {
  const claims = holders.get(key)
  holders.set(key, [...(claims ?? []), page])
  if (claims === undefined) schedule()
}

export function releaseLiveSlot(key: string, page: number | null) {
  const claims = holders.get(key)
  if (claims === undefined) return
  const at = claims.indexOf(page)
  const rest = claims.filter((_, index) => index !== (at < 0 ? 0 : at))
  if (rest.length > 0) {
    holders.set(key, rest)
    if (holders.size > MAX_LIVE_CODE) schedule()
    return
  }
  holders.delete(key)
  schedule()
}

export function setLiveRanks(next: ReadonlyMap<number, number>) {
  ranks = next
  if (holders.size > MAX_LIVE_CODE) schedule()
}

export function liveSlots(): readonly string[] {
  return granted.get()
}

export function useLiveSlot(key: string, wanted: boolean, page: number | null): boolean {
  useEffect(() => {
    if (!wanted) return
    claimLiveSlot(key, page)
    return () => {
      releaseLiveSlot(key, page)
    }
  }, [key, wanted, page])
  return granted.use((keys) => wanted && keys.includes(key))
}
