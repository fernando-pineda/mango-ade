import { useCallback, useEffect, useState } from "react"

import { loadSettings, type Settings } from "@/lib/ipc"
import { report } from "@/lib/report"

export function useSettings(): [Settings | null, () => void] {
  const [settings, setSettings] = useState<Settings | null>(null)
  const reload = useCallback(() => {
    loadSettings().then(setSettings, report)
  }, [])
  useEffect(reload, [reload])
  return [settings, reload]
}
