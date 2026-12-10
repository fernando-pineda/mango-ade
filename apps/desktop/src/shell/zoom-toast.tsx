import { AnimatePresence, motion } from "motion/react"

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
    <div className="pointer-events-none fixed bottom-6 left-1/2 z-40 -translate-x-1/2">
      <AnimatePresence initial={false}>
        {percent === null ? null : (
          <motion.div
            key="zoom"
            animate={{ opacity: 1, y: 0, scale: 1 }}
            className="rounded-full border border-border-button-default bg-background-primary-default px-3 py-1.5 text-body-2-medium text-text-primary tabular-nums shadow-dropdown"
            exit={{ opacity: 0, y: 8, scale: 0.96 }}
            initial={{ opacity: 0, y: 8, scale: 0.96 }}
            role="status"
          >
            {`Zoom ${String(percent)}%`}
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  )
}
