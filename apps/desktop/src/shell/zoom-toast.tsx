import { Toast } from "rift-ds"

import { createStore } from "@/lib/store"

const VISIBLE_MS = 1200

const shownZoom = createStore<number | null>(null)

let hideTimer: ReturnType<typeof setTimeout> | undefined

export function showZoom(percent: number) {
  clearTimeout(hideTimer)
  shownZoom.set(percent)
  hideTimer = setTimeout(() => {
    shownZoom.set(null)
  }, VISIBLE_MS)
}

export function ZoomToast() {
  const percent = shownZoom.use((value) => value)
  if (percent === null) return null
  return (
    <div className="pointer-events-none fixed bottom-6 left-1/2 z-40 -translate-x-1/2">
      <Toast className="min-w-0" icon="zoom_in" title={`Zoom ${String(percent)}%`} variant="neutral" />
    </div>
  )
}
