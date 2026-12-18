import {
  RiBarChartBoxLine,
  RiCarouselView,
  RiCheckboxMultipleLine,
  RiImageLine,
  RiLayoutColumnLine,
  RiLayoutMasonryLine,
  RiListCheck3,
  RiMapPin2Line,
  RiNotification3Line,
  RiSunCloudyLine,
  RiTableLine,
  RiVideoLine,
  type RemixiconComponentType,
} from "@remixicon/react"
import { lazy, Suspense, useEffect } from "react"

import { botSettings, setBotSettings, type UiComponent } from "@/bots/ipc"
import { Chip } from "@/components/base/badges/chip"
import { Switch } from "@/components/base/switch/switch"
import type { PlaceId, PlaceSnapshot } from "@/lib/ipc"
import { isConnected } from "@/lib/place-status"
import { createStore } from "@/lib/store"
import { placesStore } from "@/state/places"

import { SectionTitle } from "./section"
import { SettingsGroup, SettingsRow } from "./settings-row"

const CustomComponentsPanel = lazy(() => import("./custom-components-panel"))

export const GENERATIVE_UI_LABEL = "Generative UI"

export const GENERATIVE_UI_CATALOG: readonly { kind: UiComponent["kind"]; title: string; detail: string; icon: RemixiconComponentType }[] = [
  { kind: "image", title: "Image", detail: "Screenshots and evidence pictures, opened full size on click.", icon: RiImageLine },
  { kind: "carousel", title: "Carousel", detail: "Several images or videos to swipe through.", icon: RiCarouselView },
  { kind: "video", title: "Video", detail: "Recordings with native playback controls.", icon: RiVideoLine },
  { kind: "metrics", title: "Stat cards", detail: "Key numbers with a toned change chip.", icon: RiLayoutMasonryLine },
  { kind: "table", title: "Table", detail: "Structured rows and columns.", icon: RiTableLine },
  { kind: "chart", title: "Charts", detail: "Area trends, bar comparisons and ranked breakdowns.", icon: RiBarChartBoxLine },
  { kind: "progress", title: "Progress", detail: "Multi-step task status.", icon: RiListCheck3 },
  { kind: "callout", title: "Callout", detail: "A status notice: info, success, warning or danger.", icon: RiNotification3Line },
  { kind: "weather", title: "Weather", detail: "Now, the week ahead and today's hours over a live sky.", icon: RiSunCloudyLine },
  { kind: "places_map", title: "Places map", detail: "Pins and place cards on a map that expands full screen.", icon: RiMapPin2Line },
  { kind: "questionnaire", title: "Questionnaire", detail: "Questions you answer in the card; the answers go back to the agent.", icon: RiCheckboxMultipleLine },
  { kind: "ui_options", title: "Design options", detail: "Two or more UI mockups side by side; the one you choose goes back to the agent.", icon: RiLayoutColumnLine },
]

export type GenerativeUiState = { enabled: boolean | null; saving: boolean; error: string | null }

const UNKNOWN: GenerativeUiState = { enabled: null, saving: false, error: null }

export const generativeUiStore = createStore<ReadonlyMap<PlaceId, GenerativeUiState>>(new Map())

function patch(place: PlaceId, change: Partial<GenerativeUiState>): void {
  const current = generativeUiStore.get()
  generativeUiStore.set(new Map(current).set(place, { ...(current.get(place) ?? UNKNOWN), ...change }))
}

export async function loadGenerativeUi(place: PlaceId): Promise<void> {
  try {
    const settings = await botSettings(place)
    patch(place, { enabled: settings.generativeUiEnabled, error: null })
  } catch (failure) {
    patch(place, { error: `Could not load: ${String(failure)}` })
  }
}

export async function saveGenerativeUi(place: PlaceId, enabled: boolean): Promise<void> {
  patch(place, { saving: true, error: null })
  try {
    const settings = await setBotSettings(place, { generativeUiEnabled: enabled })
    patch(place, { enabled: settings.generativeUiEnabled, saving: false })
  } catch (failure) {
    patch(place, { saving: false, error: `Could not save: ${String(failure)}` })
  }
}

function MachineRow({ snapshot }: { snapshot: PlaceSnapshot }) {
  const place = snapshot.place
  const state = generativeUiStore.use((current) => current.get(place) ?? UNKNOWN)
  useEffect(() => {
    void loadGenerativeUi(place)
  }, [place])
  return (
    <SettingsRow
      data-generative-ui={place}
      detail={
        state.error === null ? (
          "Persistent agents on this machine answer with the cards below."
        ) : (
          <span className="text-text-destructive" role="alert">
            {state.error}
          </span>
        )
      }
      icon={<RiLayoutMasonryLine size={16} />}
      title={snapshot.label}
    >
      <Switch
        aria-label={`${GENERATIVE_UI_LABEL} on ${snapshot.label}`}
        isDisabled={state.enabled === null || state.saving}
        isSelected={state.enabled === true}
        size="sm"
        onChange={(enabled) => {
          void saveGenerativeUi(place, enabled)
        }}
      />
    </SettingsRow>
  )
}

export function GenerativeUiSection() {
  const places = placesStore.use((state) => state.places)
  const connected = places.filter(isConnected)
  return (
    <div className="max-w-2xl" data-settings="generative-ui">
      <SectionTitle
        detail="Persistent agents show evidence, results and questions as interactive cards in the chat instead of file paths and markdown tables."
        title={GENERATIVE_UI_LABEL}
      />
      <SettingsGroup title="Machines">
        {connected.length === 0 ? (
          <SettingsRow icon={<RiLayoutMasonryLine size={16} />} title="No machine is connected" />
        ) : (
          connected.map((snapshot) => <MachineRow key={snapshot.place} snapshot={snapshot} />)
        )}
      </SettingsGroup>
      <Suspense fallback={<div aria-busy className="mb-6 h-24 animate-pulse rounded-2xl bg-background-secondary-default motion-reduce:animate-none" />}>
        <CustomComponentsPanel places={connected} />
      </Suspense>
      <SettingsGroup data-generative-ui-catalog="" title="Built-in components">
        {GENERATIVE_UI_CATALOG.map((entry) => (
          <SettingsRow key={entry.kind} data-generative-ui-kind={entry.kind} detail={entry.detail} icon={<entry.icon size={16} />} title={entry.title}>
            <Chip color="neutral" variant="caption">
              {entry.kind}
            </Chip>
          </SettingsRow>
        ))}
      </SettingsGroup>
    </div>
  )
}
