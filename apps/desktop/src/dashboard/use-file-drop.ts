import { getCurrentWebview } from "@tauri-apps/api/webview"
import { useEffect, useEffectEvent, useState } from "react"

function dropDirAt(position: { x: number; y: number }): string | null {
  return document.elementFromPoint(position.x, position.y)?.closest("[data-drop-dir]")?.getAttribute("data-drop-dir") ?? null
}

export function useFileDrop(onDrop: (paths: string[], dir: string) => void): string | null {
  const [hovered, setHovered] = useState<string | null>(null)
  const drop = useEffectEvent(onDrop)

  useEffect(() => {
    let current = true
    const unlisten = getCurrentWebview().onDragDropEvent(({ payload }) => {
      if (!current) return
      if (payload.type === "leave") {
        setHovered(null)
        return
      }
      const dir = dropDirAt(payload.position)
      if (payload.type === "drop") {
        setHovered(null)
        if (dir !== null) drop(payload.paths, dir)
        return
      }
      setHovered(dir)
    })
    return () => {
      current = false
      void unlisten.then((stop) => {
        stop()
      })
    }
  }, [])

  return hovered
}
