import { getCurrentWebview } from "@tauri-apps/api/webview"
import { useEffect, useEffectEvent, useState } from "react"

import { appZoomFactor } from "@/shell/app-zoom"

function targetAt(attribute: string, position: { x: number; y: number }): string | null {
  const zoom = appZoomFactor()
  const element = document.elementFromPoint(position.x / zoom, position.y / zoom)
  return element?.closest(`[${attribute}]`)?.getAttribute(attribute) ?? null
}

export function useFileDrop(
  attribute: string,
  onDrop: ((paths: string[], target: string) => void) | null,
): string | null {
  const [hovered, setHovered] = useState<string | null>(null)
  const drop = useEffectEvent((paths: string[], target: string) => {
    onDrop?.(paths, target)
  })
  const listening = onDrop !== null

  useEffect(() => {
    if (!listening) return
    let current = true
    const unlisten = getCurrentWebview().onDragDropEvent(({ payload }) => {
      if (!current) return
      if (payload.type === "leave") {
        setHovered(null)
        return
      }
      const target = targetAt(attribute, payload.position)
      if (payload.type === "drop") {
        setHovered(null)
        if (target !== null) drop(payload.paths, target)
        return
      }
      setHovered(target)
    })
    return () => {
      current = false
      void unlisten.then((stop) => {
        stop()
      })
    }
  }, [attribute, listening])

  return hovered
}
