import { RiCodeSSlashLine, RiDeleteBinLine, RiLayoutGridLine, RiRefreshLine, RiRobot2Line } from "@remixicon/react"
import { useMemo, useState } from "react"

import { askAgent, placeLabel } from "@/apps/apps-view"
import { Chip } from "@/components/base/badges/chip"
import { Button } from "@/components/base/buttons/button"
import { EmptyState } from "@/components/empty-state"
import type { PlaceId, PlaceSnapshot } from "@/lib/ipc"
import { isConnected } from "@/lib/place-status"
import { ROW_GAP, ROW_HEIGHT, rowClass } from "@/sidebar/session-row"
import { placesStore } from "@/state/places"

import { refreshWidgetData } from "./actions"
import type { Widget } from "./ipc"
import { findWidget, selectedWidgetStore, useWidgetsLive, widgetsStore, type PlaceWidgets } from "./store"
import {
  ActionError,
  HomeScreenHint,
  LiveWidget,
  SetupSteps,
  SizeSwitch,
  usePreviewSize,
  WidgetDeleteDialog,
  widgetDeleteStore,
  WidgetIcon,
  WidgetSource,
  WidgetSourceCode,
  widgetTitle,
} from "./widget-parts"

export function WidgetsList({ places, onPick }: { places: readonly PlaceSnapshot[]; onPick?: () => void }) {
  const connected = useMemo(() => places.filter(isConnected), [places])
  useWidgetsLive(connected.map((snapshot) => snapshot.place))
  const byPlace = widgetsStore.use((current) => current)
  const selected = selectedWidgetStore.use((current) => current)
  const rows = connected.flatMap((snapshot) => (byPlace.get(snapshot.place)?.widgets ?? []).map((widget) => ({ place: snapshot.place, widget })))
  return (
    <div className="flex flex-col" data-widgets-list="" style={{ gap: ROW_GAP }}>
      {rows.map(({ place, widget }) => {
        const active = selected?.place === place && selected.slug === widget.slug
        return (
          <button
            key={`${place}/${widget.slug}`}
            aria-current={active ? "page" : undefined}
            className={rowClass(active, false) + " w-full ps-1.5 text-start"}
            data-widget-row={widget.slug}
            style={{ height: ROW_HEIGHT }}
            type="button"
            onClick={() => {
              selectedWidgetStore.set({ place, slug: widget.slug })
              onPick?.()
            }}
          >
            <WidgetIcon size={15} widget={widget} />
            <span className="min-w-0 flex-1 truncate">{widgetTitle(widget)}</span>
          </button>
        )
      })}
      {rows.length === 0 ? <p className="px-2 py-3 text-body-2-regular text-text-secondary">No widgets yet.</p> : null}
    </div>
  )
}

function WidgetCard({ place, widget, label }: { place: PlaceId; widget: Widget; label: string }) {
  const [size] = usePreviewSize(place, widget)
  const [error, setError] = useState<string | null>(null)
  return (
    <article className="flex min-w-0 flex-col gap-3 rounded-2xl border border-separator-border bg-background-primary-default p-4" data-widget-tile={widget.slug}>
      <LiveWidget place={place} size={size} widget={widget} onError={setError} />
      <ActionError error={error} />
      <button
        className="flex min-w-0 items-center gap-2 rounded-xl text-start outline-none focus-visible:ring-2 focus-visible:ring-border-focus-ring"
        data-widget-open-detail={widget.slug}
        type="button"
        onClick={() => {
          selectedWidgetStore.set({ place, slug: widget.slug })
        }}
      >
        <WidgetIcon widget={widget} />
        <span className="flex min-w-0 flex-1 flex-col">
          <span className="truncate text-body-medium text-text-primary">{widgetTitle(widget)}</span>
          <span className="truncate text-caption-1-regular text-text-tertiary">{label}</span>
        </span>
      </button>
    </article>
  )
}

function WidgetsHome({ places, byPlace }: { places: readonly PlaceSnapshot[]; byPlace: ReadonlyMap<PlaceId, PlaceWidgets> }) {
  const total = places.reduce((sum, snapshot) => sum + (byPlace.get(snapshot.place)?.widgets.length ?? 0), 0)
  const outdated = places.filter((snapshot) => byPlace.get(snapshot.place)?.unsupported === true)
  return (
    <div className="flex min-h-0 flex-1 flex-col" data-widgets-home="">
      <header className="flex h-14 shrink-0 items-center gap-3 border-b border-separator-border px-4">
        <h1 className="flex-1 text-headline-semibold text-text-primary">Widgets</h1>
        <Button
          leadingIcon={RiRobot2Line}
          size="small"
          variant="secondary"
          onClick={() => {
            askAgent(places)
          }}
        >
          Ask an agent
        </Button>
      </header>
      <div className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto p-4">
        {outdated.map((snapshot) => (
          <p key={snapshot.place} className="rounded-xl bg-status-yellow-background px-3 py-2 text-body-2-regular text-status-yellow-text" role="status">
            Update the daemon on {snapshot.label} to use Mango widgets there.
          </p>
        ))}
        <SetupSteps />
        {total === 0 ? (
          <EmptyState
            data-widgets-empty=""
            description="Ask an agent for a widget: your next meeting with a join button, a scoreboard, a launch countdown or this week's signups. It shows up here and on your iPhone Home Screen."
            icon={RiLayoutGridLine}
            title="Home Screen widgets"
          />
        ) : (
          <div className="grid grid-cols-[repeat(auto-fill,minmax(400px,1fr))] gap-3" data-widgets-grid="">
            {places.flatMap((snapshot) =>
              (byPlace.get(snapshot.place)?.widgets ?? []).map((widget) => (
                <WidgetCard key={`${snapshot.place}/${widget.slug}`} label={snapshot.label} place={snapshot.place} widget={widget} />
              )),
            )}
          </div>
        )}
      </div>
    </div>
  )
}

export function WidgetStage({ place, widget, label, compact = false }: { place: PlaceId; widget: Widget; label: string; compact?: boolean }) {
  const [size, setSize] = usePreviewSize(place, widget)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [showSource, setShowSource] = useState(false)
  const refresh = () => {
    setBusy(true)
    setError(null)
    refreshWidgetData(place, widget.slug)
      .catch((failure: unknown) => {
        setError(String(failure))
      })
      .finally(() => {
        setBusy(false)
      })
  }
  return (
    <div className="flex min-h-0 flex-1 flex-col" data-widget-detail={widget.slug}>
      {compact ? null : (
        <header className="flex h-14 shrink-0 items-center gap-2 border-b border-separator-border px-4">
          <WidgetIcon widget={widget} />
          <div className="flex min-w-0 flex-1 items-center gap-2">
            <h1 className="truncate text-headline-semibold text-text-primary">{widgetTitle(widget)}</h1>
            <Chip className="shrink-0" color="neutral" variant="caption">
              {label}
            </Chip>
          </div>
        </header>
      )}
      <div className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto p-4">
        <div className="flex flex-wrap items-center gap-2">
          <SizeSwitch size={size} widget={widget} onChange={setSize} />
          <span className="flex-1" />
          <Button
            aria-busy={busy || undefined}
            aria-label="Refresh"
            data-widget-refresh=""
            disabled={busy}
            iconOnly={compact}
            leadingIcon={RiRefreshLine}
            size="small"
            variant="secondary"
            onClick={refresh}
          >
            {compact ? null : "Refresh"}
          </Button>
          <Button
            aria-label="Spec"
            aria-pressed={showSource}
            data-widget-source=""
            iconOnly={compact}
            leadingIcon={RiCodeSSlashLine}
            size="small"
            variant={showSource ? "primary" : "secondary"}
            onClick={() => {
              setShowSource(!showSource)
            }}
          >
            {compact ? null : "Spec"}
          </Button>
          <Button
            iconOnly
            aria-label="Delete widget"
            data-widget-delete=""
            leadingIcon={RiDeleteBinLine}
            size="small"
            variant="secondary"
            onClick={() => {
              widgetDeleteStore.set({ place, widget })
            }}
          />
        </div>
        <div className="flex justify-center rounded-3xl bg-background-tertiary-default px-3 py-8" data-widget-stage="">
          <LiveWidget place={place} size={size} widget={widget} onError={setError} />
        </div>
        <ActionError error={error} />
        <HomeScreenHint widget={widget} />
        <WidgetSource widget={widget} />
        {showSource ? <WidgetSourceCode widget={widget} /> : null}
      </div>
    </div>
  )
}

export default function WidgetsView() {
  const places = placesStore.use((state) => state.places)
  const connected = useMemo(() => places.filter(isConnected), [places])
  useWidgetsLive(connected.map((snapshot) => snapshot.place))
  const byPlace = widgetsStore.use((current) => current)
  const selected = selectedWidgetStore.use((current) => current)
  const widget = findWidget(byPlace, selected)
  return (
    <div className="flex h-full min-h-0 flex-col" data-widgets-view="">
      {widget !== null && selected !== null ? (
        <WidgetStage key={`${selected.place}/${widget.slug}`} label={placeLabel(places, selected.place)} place={selected.place} widget={widget} />
      ) : connected.length === 0 ? (
        <EmptyState description="Connect a machine to see its widgets." icon={RiLayoutGridLine} title="No machine connected" />
      ) : (
        <WidgetsHome byPlace={byPlace} places={connected} />
      )}
      <WidgetDeleteDialog />
    </div>
  )
}
