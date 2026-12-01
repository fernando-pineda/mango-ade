import { useSyncExternalStore } from "react"

type Store<T> = {
  get: () => T
  set: (next: T) => void
  subscribe: (listener: () => void) => () => void
  use: <S>(select: (value: T) => S) => S
}

export function createStore<T>(initial: T, persist?: (value: T) => void): Store<T> {
  let value = initial
  const listeners = new Set<() => void>()
  const subscribe = (listener: () => void) => {
    listeners.add(listener)
    return () => {
      listeners.delete(listener)
    }
  }
  return {
    get: () => value,
    set: (next) => {
      if (Object.is(next, value)) return
      value = next
      persist?.(next)
      for (const listener of listeners) listener()
    },
    subscribe,
    use: (select) => {
      const snapshot = () => select(value)
      return useSyncExternalStore(subscribe, snapshot, snapshot)
    },
  }
}
