import { MotionConfig } from "motion/react"
import { StrictMode } from "react"
import { createRoot } from "react-dom/client"

import { splitBeside } from "@/actions"
import { App } from "@/app"
import "@/index.css"
import { onSplit } from "@/lib/ipc"
import { IS_MAC } from "@/lib/platform"
import { report } from "@/lib/report"
import { startMods } from "@/mods/store"
import { startNotifications } from "@/notifications/notifications"
import { startAppZoom } from "@/shell/app-zoom"
import { watchFullscreen } from "@/shell/fullscreen"
import { placesStore, startPlaces, type SessionKey } from "@/state/places"
import { pruneGone } from "@/state/workspace"
import { disposeGone } from "@/terminal/warm-terminals"

function isGone(key: SessionKey): boolean {
  const { places, sessions } = placesStore.get()
  const place = key.slice(0, key.indexOf(":"))
  const snapshot = places.find((known) => known.place === place)
  return snapshot?.status.kind === "connected" && !sessions.has(key)
}

placesStore.subscribe(() => {
  pruneGone(isGone)
  disposeGone(isGone)
})

startPlaces().catch((error: unknown) => {
  console.error(error)
})

onSplit(splitBeside).catch((error: unknown) => {
  console.error(error)
})

startAppZoom().catch(report)

startMods().catch(report)

startNotifications().catch(report)

if (IS_MAC) watchFullscreen().catch(report)

const root = document.getElementById("root")
if (!root) throw new Error("index.html has no #root")
createRoot(root).render(
  <StrictMode>
    <MotionConfig reducedMotion="user">
      <App />
    </MotionConfig>
  </StrictMode>,
)
