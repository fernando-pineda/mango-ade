import { MotionConfig } from "motion/react"
import { StrictMode } from "react"
import { createRoot } from "react-dom/client"

import { browserOpened, splitBeside } from "@/actions"
import { App } from "@/app"
import { receiveReport } from "@/bots/chat-store"
import { onBotReport } from "@/bots/ipc"
import "@/index.css"
import { onBrowserOpened, onSplit } from "@/lib/ipc"
import { IS_MAC, IS_MOBILE } from "@/lib/platform"
import { startLiveControl } from "@/live-control/store"
import { IS_LIVE_HUD } from "@/live-control/window"
import { report } from "@/lib/report"
import { startMods } from "@/mods/store"
import { startNotifications } from "@/notifications/notifications"
import { startAppZoom } from "@/shell/app-zoom"
import { watchFullscreen } from "@/shell/fullscreen"
import { placeOf, placesStore, startPlaces, type SessionKey } from "@/state/places"
import { startTheme } from "@/state/theme"
import { pruneGone } from "@/state/workspace"
import { disposeGone } from "@/terminal/warm-terminals"

function isGone(key: SessionKey): boolean {
  const { places, sessions } = placesStore.get()
  const place = placeOf(key)
  const snapshot = places.find((known) => known.place === place)
  return snapshot?.status.kind === "connected" && !sessions.has(key)
}

startTheme()

const root = document.getElementById("root")
if (!root) throw new Error("index.html has no #root")

if (!IS_LIVE_HUD) {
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

  onBrowserOpened(browserOpened).catch((error: unknown) => {
    console.error(error)
  })

  onBotReport(receiveReport).catch(report)

  if (!IS_MOBILE) startAppZoom().catch(report)

  if (!IS_MOBILE) startMods().catch(report)

  startNotifications().catch(report)

  if (IS_MAC && !IS_MOBILE) watchFullscreen().catch(report)

  if (!IS_MOBILE) startLiveControl().catch(report)
}

createRoot(root).render(
  <StrictMode>
    <MotionConfig reducedMotion="user">
      <App />
    </MotionConfig>
  </StrictMode>,
)
