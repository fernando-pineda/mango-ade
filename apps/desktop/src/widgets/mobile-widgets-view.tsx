import { RiArrowLeftLine, RiLayoutGridLine } from "@remixicon/react"
import { useMemo, useState } from "react"

import { placeLabel } from "@/apps/apps-view"
import { EmptyState } from "@/components/empty-state"
import type { PlaceId, PlaceSnapshot } from "@/lib/ipc"
import { isConnected } from "@/lib/place-status"
import { IS_ANDROID } from "@/lib/platform"
import { MobileHeader } from "@/mobile/mobile-header"

import type { Widget } from "./ipc"
import { findWidget, selectedWidgetStore, useWidgetsLive, widgetsStore } from "./store"
import { ActionError, LiveWidget, SetupSteps, usePreviewSize, WidgetDeleteDialog, WidgetIcon, widgetTitle } from "./widget-parts"
import { WidgetsList, WidgetStage } from "./widgets-view"

const HEADER_BUTTON =
  "flex size-9 shrink-0 items-center justify-center rounded-xl text-text-primary transition-colors active:bg-background-tertiary-default"

function MobileWidgetCard({ place, widget }: { place: PlaceId; widget: Widget }) {
  const [size] = usePreviewSize(place, widget)
  const [error, setError] = useState<string | null>(null)
  return (
    <li className="flex min-w-0 flex-col gap-2.5 rounded-3xl border border-separator-border bg-background-primary-default p-3" data-mobile-widget={widget.slug}>
      <LiveWidget place={place} size={size} widget={widget} onError={setError} />
      <ActionError error={error} />
      <button
        className="flex min-w-0 items-center gap-2 text-start"
        data-mobile-widget-open={widget.slug}
        type="button"
        onClick={() => {
          selectedWidgetStore.set({ place, slug: widget.slug })
        }}
      >
        <WidgetIcon widget={widget} />
        <span className="min-w-0 flex-1 truncate text-body-medium text-text-primary">{widgetTitle(widget)}</span>
      </button>
    </li>
  )
}

export function DrawerWidgets({ places, onClose }: { places: readonly PlaceSnapshot[]; onClose: () => void }) {
  return (
    <div className="mobile-scroll min-h-0 flex-1 touch-pan-y overflow-y-auto px-2 pb-3" data-drawer-widgets="">
      <WidgetsList places={places} onPick={onClose} />
    </div>
  )
}

export default function MobileWidgetsView({ places, onOpenDrawer }: { places: readonly PlaceSnapshot[]; onOpenDrawer: () => void }) {
  const connected = useMemo(() => places.filter(isConnected), [places])
  useWidgetsLive(connected.map((snapshot) => snapshot.place))
  const byPlace = widgetsStore.use((current) => current)
  const selected = selectedWidgetStore.use((current) => current)
  const widget = findWidget(byPlace, selected)
  const rows = connected.flatMap((snapshot) => (byPlace.get(snapshot.place)?.widgets ?? []).map((listed) => ({ place: snapshot.place, widget: listed })))
  return (
    <div className="flex min-h-0 flex-1 flex-col bg-background-full" data-mobile-widgets="">
      {widget !== null && selected !== null ? (
        <>
          <MobileHeader
            leadingExtra={
              <button
                aria-label="Back to widgets"
                className={HEADER_BUTTON}
                data-mobile-widgets-back=""
                type="button"
                onClick={() => {
                  selectedWidgetStore.set(null)
                }}
              >
                <RiArrowLeftLine size={20} />
              </button>
            }
            subtitle={placeLabel(places, selected.place)}
            title={widgetTitle(widget)}
            onOpenDrawer={onOpenDrawer}
          />
          <WidgetStage compact label={placeLabel(places, selected.place)} place={selected.place} widget={widget} />
        </>
      ) : (
        <>
          <MobileHeader subtitle={connected.length === 1 ? connected[0]?.label : null} title="Widgets" onOpenDrawer={onOpenDrawer} />
          {connected.length === 0 ? (
            <EmptyState description="Connect a machine to see its widgets." icon={RiLayoutGridLine} title="No machine connected" />
          ) : (
            <div className="mobile-scroll flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto px-3 py-2.5">
              <SetupSteps />
              {rows.length === 0 ? (
                <EmptyState
                  description={`Ask an agent for a widget, such as your next meeting, a scoreboard or a countdown. ${IS_ANDROID ? "It shows up here." : "It shows up here and in the Home Screen widget gallery."}`}
                  icon={RiLayoutGridLine}
                  title="Home Screen widgets"
                />
              ) : (
                <ul className="flex flex-col gap-3">
                  {rows.map(({ place, widget: listed }) => (
                    <MobileWidgetCard key={`${place}/${listed.slug}`} place={place} widget={listed} />
                  ))}
                </ul>
              )}
            </div>
          )}
        </>
      )}
      <WidgetDeleteDialog />
    </div>
  )
}
