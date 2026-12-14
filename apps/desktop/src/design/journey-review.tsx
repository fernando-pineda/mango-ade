import { RiRouteLine } from "@remixicon/react"
import { useEffect } from "react"

import { camera, focusNode, JourneyCanvas } from "./canvas"
import { Dock, Minimap, Toast, ZoomControls } from "./chrome"
import { CommentsDrawer } from "./comments"
import { Detail } from "./detail"
import { JourneyHeader } from "./header"
import { Palette } from "./palette"
import { useDesignWatch } from "./session"
import { designStore, openJourney, useTheme } from "./store"
import { buildView } from "./view"
import "./journey.css"

export function useOpenFirstJourney() {
  const journeys = designStore.use((state) => state.journeys)
  const journey = designStore.use((state) => state.journey?.id ?? null)
  const first = journeys?.[0]?.id ?? null
  useEffect(() => {
    if (journey === null && first !== null) void openJourney(first)
  }, [journey, first])
}

function Home() {
  const place = designStore.use((state) => state.place)
  const journeys = designStore.use((state) => state.journeys)
  const [title, text] =
    place === null
      ? ["No machine connected", "Connect a machine running Mango to review its UI journeys."]
      : journeys === null
        ? ["Loading journeys", ""]
        : journeys.length === 0
          ? ["No journeys yet", "Ask an agent to show you the UI it built. It captures the real screens and publishes the flow here, then you comment on frames and it updates the UI."]
          : ["Pick a journey", ""]
  return (
    <div className="ujr-home" data-design-home="">
      <div>
        <RiRouteLine aria-hidden size={28} style={{ opacity: 0.5 }} />
        <h2>{title}</h2>
        {text === "" ? null : <p>{text}</p>}
      </div>
    </div>
  )
}

export function JourneyReview({ mobile, leading }: { mobile: boolean; leading?: React.ReactNode }) {
  useDesignWatch()
  useOpenFirstJourney()
  const place = designStore.use((state) => state.place)
  const journey = designStore.use((state) => state.journey)
  const theme = useTheme()
  const palette = designStore.use((state) => state.palette)
  const detail = designStore.use((state) => state.detail)
  const drawer = designStore.use((state) => state.drawer)
  const minimap = designStore.use((state) => state.minimap)
  const expanded = designStore.use((state) => state.expanded)
  const view = journey === null ? null : buildView(journey, new Set(expanded))
  return (
    <div className={`ujr${mobile ? " is-mobile" : ""}`} data-design-review="" data-theme={theme}>
      <JourneyHeader leading={leading} mobile={mobile} theme={theme} />
      <div className="ujr-stage">
        {place === null || journey === null || view === null ? (
          <Home />
        ) : (
          <>
            <JourneyCanvas journey={journey} place={place} theme={theme} />
            <Minimap camera={camera} hidden={!minimap} theme={theme} view={view} />
            <ZoomControls camera={camera} />
            <Dock theme={theme} />
            {drawer ? (
              <CommentsDrawer
                onFocus={(node) => {
                  focusNode(journey, node)
                }}
              />
            ) : null}
          </>
        )}
        <Toast />
      </div>
      {palette && journey !== null ? <Palette theme={theme} /> : null}
      {detail !== null && place !== null && journey !== null ? <Detail journey={journey} node={detail} place={place} theme={theme} /> : null}
    </div>
  )
}
