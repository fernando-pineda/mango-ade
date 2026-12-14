import { RiAddLine, RiSearchLine } from "@remixicon/react"
import { lazy, Suspense, useMemo } from "react"

import { ContextMenu, ContextMenuContent, ContextMenuItem, ContextMenuTrigger } from "@/components/base/context-menu/context-menu"
import { Input } from "@/components/base/input/input"
import { SegmentedControl, SegmentedControlItem } from "@/components/base/segmented-control/segmented-control"
import type { PlaceId, PlaceSnapshot } from "@/lib/ipc"
import { isConnected } from "@/lib/place-status"
import { ROW_GAP, ROW_HEIGHT, rowClass } from "@/sidebar/session-row"
import { placesStore } from "@/state/places"

import { AppGlyph } from "./app-glyph"
import type { App } from "./ipc"
import { appDialogStore, appsQueryStore, appsSectionStore, appsStore, filterApps, selectApp, selectedAppStore, useAppsLive, type AppsSection } from "./store"

const WidgetsList = lazy(() => import("@/widgets/widgets-view").then((module) => ({ default: module.WidgetsList })))

const SECTIONS: readonly { id: AppsSection; label: string }[] = [
  { id: "apps", label: "Apps" },
  { id: "widgets", label: "Widgets" },
]

export function AppsSectionSwitch() {
  const section = appsSectionStore.use((current) => current)
  return (
    <SegmentedControl
      aria-label="Apps or widgets"
      data-apps-section={section}
      selectedKeys={[section]}
      onSelectionChange={(keys) => {
        const picked = SECTIONS.find((choice) => keys.has(choice.id))
        if (picked !== undefined) appsSectionStore.set(picked.id)
      }}
    >
      {SECTIONS.map((choice) => (
        <SegmentedControlItem key={choice.id} data-apps-section-item={choice.id} id={choice.id}>
          {choice.label}
        </SegmentedControlItem>
      ))}
    </SegmentedControl>
  )
}

function AppRow({ app, place, selected, onPick }: { app: App; place: PlaceId; selected: boolean; onPick?: () => void }) {
  return (
    <ContextMenu>
      <ContextMenuTrigger className="block">
        <button
          aria-current={selected ? "page" : undefined}
          className={rowClass(selected, false) + " w-full ps-1.5 text-start"}
          data-app-row={app.slug}
          style={{ height: ROW_HEIGHT }}
          type="button"
          onClick={() => {
            selectApp(place, app.slug)
            onPick?.()
          }}
        >
          <AppGlyph app={app} size="sm" />
          <span className="min-w-0 flex-1 truncate">{app.name}</span>
        </button>
      </ContextMenuTrigger>
      <ContextMenuContent>
        <ContextMenuItem
          onClick={() => {
            appDialogStore.set({ kind: "rename", place, app })
          }}
        >
          Edit
        </ContextMenuItem>
        <ContextMenuItem
          variant="destructive"
          onClick={() => {
            appDialogStore.set({ kind: "delete", place, app })
          }}
        >
          Delete
        </ContextMenuItem>
      </ContextMenuContent>
    </ContextMenu>
  )
}

export function AppsList({ places, onPick }: { places: readonly PlaceSnapshot[]; onPick?: () => void }) {
  const byPlace = appsStore.use((current) => current)
  const query = appsQueryStore.use((current) => current)
  const selected = selectedAppStore.use((current) => current)
  const groups = places.map((snapshot) => {
    const loaded = byPlace.get(snapshot.place)
    return { snapshot, loaded, apps: filterApps(loaded?.apps ?? [], query) }
  })
  const shown = groups.reduce((sum, group) => sum + group.apps.length, 0)
  return (
    <div className="flex flex-col" data-apps-list="" style={{ gap: ROW_GAP }}>
      {groups.map(({ snapshot, loaded, apps }) => (
        <section key={snapshot.place} aria-label={snapshot.label} className="flex flex-col" style={{ gap: ROW_GAP }}>
          {places.length > 1 ? (
            <div className="flex h-7 items-end gap-1.5 px-2 pb-1 text-caption-1-medium text-text-secondary">
              <span className="truncate">{snapshot.label}</span>
              <span className="text-text-tertiary tabular-nums">{apps.length}</span>
            </div>
          ) : null}
          {apps.map((app) => (
            <AppRow
              key={app.slug}
              app={app}
              place={snapshot.place}
              selected={selected?.place === snapshot.place && selected.slug === app.slug}
              onPick={onPick}
            />
          ))}
          {loaded?.error == null ? null : (
            <p className="px-2 py-1 text-caption-1-regular break-words text-text-destructive" role="alert">
              {snapshot.label}: {loaded.error}
            </p>
          )}
          {loaded?.unsupported === true ? (
            <p className="px-2 py-1 text-caption-1-regular text-text-secondary">Update the daemon on {snapshot.label} to use apps.</p>
          ) : null}
        </section>
      ))}
      {shown === 0 ? (
        <p className="px-2 py-3 text-body-2-regular text-text-secondary">{query.trim() === "" ? "No apps yet." : "No apps match."}</p>
      ) : null}
    </div>
  )
}

export function AppsSearch() {
  const query = appsQueryStore.use((current) => current)
  return (
    <Input
      aria-label="Search apps"
      leadingIcon={RiSearchLine}
      placeholder="Search apps"
      size="small"
      value={query}
      onChange={(next) => {
        appsQueryStore.set(next)
      }}
    />
  )
}

export function NewAppButton({ onPick }: { onPick?: () => void }) {
  return (
    <button
      aria-label="New app"
      className="flex size-7 cursor-pointer items-center justify-center rounded-lg text-foreground-icon-secondary outline-none transition-colors hover:bg-background-secondary-hover hover:text-text-primary focus-visible:ring-2 focus-visible:ring-border-focus-ring"
      data-new-app=""
      type="button"
      onClick={() => {
        appDialogStore.set({ kind: "new", place: null })
        onPick?.()
      }}
    >
      <RiAddLine size={18} />
    </button>
  )
}

export default function AppsPanel() {
  const places = placesStore.use((state) => state.places)
  const connected = useMemo(() => places.filter(isConnected), [places])
  const section = appsSectionStore.use((current) => current)
  useAppsLive(connected.map((snapshot) => snapshot.place))
  return (
    <div className="flex min-h-0 flex-1 flex-col" data-apps-panel="">
      <header className="flex h-10 shrink-0 items-center justify-between ps-2 pe-3">
        <AppsSectionSwitch />
        {section === "apps" ? <NewAppButton /> : null}
      </header>
      {section === "apps" ? (
        <>
          <div className="shrink-0 px-[7px] pb-1.5">
            <AppsSearch />
          </div>
          <div className="min-h-0 flex-1 overflow-y-auto px-[7px] pb-1">
            <AppsList places={connected} />
          </div>
        </>
      ) : (
        <div className="min-h-0 flex-1 overflow-y-auto px-[7px] pb-1">
          <Suspense fallback={null}>
            <WidgetsList places={connected} />
          </Suspense>
        </div>
      )}
    </div>
  )
}
