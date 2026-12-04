import "@/index.css"
import "rift-ds/tokens/tokens.css"
import "rift-ds/tokens/presets/getaway.css"

import { MotionConfig } from "motion/react"
import { StrictMode } from "react"
import { createRoot } from "react-dom/client"

import { browserOpened, splitBeside } from "@/actions"
import { App } from "@/app"
import { startBotHistoryPreload } from "@/bots/history-cache"
import { startBotReports } from "@/bots/store"
import { DictationOverlayWindow, isDictationOverlayWindow } from "@/dictation/dictation-overlay"
import { onBrowserOpened, onSplit } from "@/lib/ipc"
import { IS_MAC, IS_MOBILE } from "@/lib/platform"
import { report } from "@/lib/report"
import { startMods } from "@/mods/store"
import { startNotifications } from "@/notifications/notifications"
import { startAppZoom } from "@/shell/app-zoom"
import { watchFullscreen } from "@/shell/fullscreen"
import { placeOf, placesStore, startPlaces, type SessionKey } from "@/state/places"
import { pruneGone } from "@/state/workspace"
import { disposeGone } from "@/terminal/warm-terminals"

function isGone(key: SessionKey): boolean {
  const { places, sessions } = placesStore.get()
  const place = placeOf(key)
  const snapshot = places.find((known) => known.place === place)
  return snapshot?.status.kind === "connected" && !sessions.has(key)
}

const root = document.getElementById("root")
if (!root) throw new Error("index.html has no #root")

if (isDictationOverlayWindow()) {
  document.documentElement.classList.add("dictation-overlay-window")
  createRoot(root).render(
    <StrictMode>
      <MotionConfig reducedMotion="user">
        <DictationOverlayWindow />
      </MotionConfig>
    </StrictMode>,
  )
} else {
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

  if (!IS_MOBILE) startBotHistoryPreload()

  startBotReports().catch((error: unknown) => {
    console.error(error)
  })

  if (!IS_MOBILE) startAppZoom().catch(report)

  if (!IS_MOBILE) startMods().catch(report)

  startNotifications().catch(report)

  if (IS_MAC && !IS_MOBILE) watchFullscreen().catch(report)

  createRoot(root).render(
    <StrictMode>
      <MotionConfig reducedMotion="user">
        <App />
      </MotionConfig>
    </StrictMode>,
  )
}
