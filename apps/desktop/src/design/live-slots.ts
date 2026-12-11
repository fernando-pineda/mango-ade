import { useEffect } from "react"

import { createStore } from "@/lib/store"

export const MAX_LIVE_CODE = 12

const granted = createStore<readonly string[]>([])
const waiting: string[] = []
const holders = new Map<string, number>()

function claim(key: string) {
  const count = holders.get(key) ?? 0
  holders.set(key, count + 1)
  if (count > 0) return
  const current = granted.get()
  if (current.length < MAX_LIVE_CODE) granted.set([...current, key])
  else waiting.push(key)
}

function release(key: string) {
  const count = (holders.get(key) ?? 1) - 1
  if (count > 0) {
    holders.set(key, count)
    return
  }
  holders.delete(key)
  const at = waiting.indexOf(key)
  if (at >= 0) waiting.splice(at, 1)
  const current = granted.get().filter((item) => item !== key)
  const next = current.length < MAX_LIVE_CODE ? waiting.shift() : undefined
  granted.set(next === undefined ? current : [...current, next])
}

export function useLiveSlot(key: string, wanted: boolean): boolean {
  useEffect(() => {
    if (!wanted) return
    claim(key)
    return () => {
      release(key)
    }
  }, [key, wanted])
  return granted.use((keys) => wanted && keys.includes(key))
}
