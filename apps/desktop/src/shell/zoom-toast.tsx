import { AnimatePresence } from "motion/react"

import { HaloPolishedNotification } from "@/components/ui/halo-notification"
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
  return (
    <div className="pointer-events-none fixed bottom-6 left-1/2 z-40 w-36 -translate-x-1/2">
      <AnimatePresence initial={false}>
        {percent === null ? null : (
          <HaloPolishedNotification key="zoom" messageKey={String(percent)} title={`Zoom ${String(percent)}%`} />
        )}
      </AnimatePresence>
    </div>
  )
}
