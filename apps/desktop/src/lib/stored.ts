import * as v from "valibot"

export function loadStored<T>(key: string, schema: v.GenericSchema<unknown, T>, fallback: T): T {
  const stored = localStorage.getItem(key)
  if (stored === null) return fallback
  try {
    return v.parse(schema, JSON.parse(stored))
  } catch (error) {
    console.warn(`saved ${key} ignored`, error)
    return fallback
  }
}
