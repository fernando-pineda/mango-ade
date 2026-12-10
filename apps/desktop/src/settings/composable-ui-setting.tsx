import { RiLayoutMasonryLine } from "@remixicon/react"
import { useEffect } from "react"

import { botSettings, setBotSettings } from "@/bots/ipc"
import { Checkbox } from "@/components/base/checkbox/checkbox"
import type { PlaceId, PlaceSnapshot } from "@/lib/ipc"
import { createStore } from "@/lib/store"

import { SettingsGroup, SettingsRow } from "./settings-row"

export const COMPOSABLE_UI_LABEL = "Composable chat UI"

export type ComposableUiState = { enabled: boolean | null; saving: boolean; error: string | null }

const UNKNOWN: ComposableUiState = { enabled: null, saving: false, error: null }

export const composableUiStore = createStore<ReadonlyMap<PlaceId, ComposableUiState>>(new Map())

function patch(place: PlaceId, change: Partial<ComposableUiState>): void {
  const current = composableUiStore.get()
  composableUiStore.set(new Map(current).set(place, { ...(current.get(place) ?? UNKNOWN), ...change }))
}

export async function loadComposableUi(place: PlaceId): Promise<void> {
  try {
    const settings = await botSettings(place)
    patch(place, { enabled: settings.composableUiEnabled, error: null })
  } catch (failure) {
    patch(place, { error: `Could not load: ${String(failure)}` })
  }
}

export async function saveComposableUi(place: PlaceId, enabled: boolean): Promise<void> {
  patch(place, { saving: true, error: null })
  try {
    const settings = await setBotSettings(place, { composableUiEnabled: enabled })
    patch(place, { enabled: settings.composableUiEnabled, saving: false })
  } catch (failure) {
    patch(place, { saving: false, error: `Could not save: ${String(failure)}` })
  }
}

function ComposableUiRow({ snapshot, multiple }: { snapshot: PlaceSnapshot; multiple: boolean }) {
  const place = snapshot.place
  const state = composableUiStore.use((current) => current.get(place) ?? UNKNOWN)
  useEffect(() => {
    void loadComposableUi(place)
  }, [place])
  return (
    <SettingsRow
      data-composable-ui={place}
      detail={
        <span className="flex flex-col gap-0.5">
          <span>
            Persistent agents must show evidence images, screenshots, carousels, videos, metrics, tables and callouts as BoardUI components in
            chat.
          </span>
          {state.error === null ? null : (
            <span className="text-text-destructive" role="alert">
              {state.error}
            </span>
          )}
        </span>
      }
      icon={<RiLayoutMasonryLine size={16} />}
      title={multiple ? `${COMPOSABLE_UI_LABEL} · ${snapshot.label}` : COMPOSABLE_UI_LABEL}
    >
      <Checkbox
        aria-label={`${COMPOSABLE_UI_LABEL} on ${snapshot.label}`}
        isDisabled={state.enabled === null || state.saving}
        isSelected={state.enabled === true}
        onChange={(enabled) => {
          void saveComposableUi(place, enabled)
        }}
      />
    </SettingsRow>
  )
}

export function ComposableUiSetting({ places }: { places: readonly PlaceSnapshot[] }) {
  if (places.length === 0) return null
  return (
    <SettingsGroup data-settings="composable-ui" title="Chat">
      {places.map((snapshot) => (
        <ComposableUiRow key={snapshot.place} multiple={places.length > 1} snapshot={snapshot} />
      ))}
    </SettingsGroup>
  )
}
