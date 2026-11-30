import { useCallback, useEffect, useState } from "react"

import { vaultEntries, type PlaceId, type VaultEntry } from "@/lib/ipc"

export type LoadedEntries = { place: PlaceId; entries: readonly VaultEntry[]; error: null } | { place: PlaceId; entries: null; error: string }

export function useVaultEntries(place: PlaceId | undefined, connected: boolean) {
  const [loaded, setLoaded] = useState<LoadedEntries | null>(null)
  const [version, setVersion] = useState(0)

  useEffect(() => {
    if (place === undefined || !connected) return
    let current = true
    const load = async () => {
      try {
        const entries = await vaultEntries(place)
        if (current) setLoaded({ place, entries, error: null })
      } catch (failure) {
        if (current) setLoaded({ place, entries: null, error: String(failure) })
      }
    }
    void load()
    return () => {
      current = false
    }
  }, [place, connected, version])

  const reload = useCallback(() => {
    setVersion((count) => count + 1)
  }, [])

  return { loaded: loaded !== null && loaded.place === place ? loaded : null, reload }
}
