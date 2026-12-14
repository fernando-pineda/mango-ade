import {
  RiAddLine,
  RiApps2Line,
  RiCodeSSlashLine,
  RiComputerLine,
  RiDatabase2Line,
  RiDeleteBinLine,
  RiPencilLine,
  RiRefreshLine,
  RiRobot2Line,
  RiServerLine,
} from "@remixicon/react"
import { lazy, Suspense, useMemo, useState } from "react"

import { botEditorStore, botsStore, lastShownBot, showBot } from "@/bots/store"
import { Chip } from "@/components/base/badges/chip"
import { Button } from "@/components/base/buttons/button"
import { EmptyState } from "@/components/empty-state"
import type { PlaceId, PlaceSnapshot } from "@/lib/ipc"
import { isConnected } from "@/lib/place-status"
import { placesStore } from "@/state/places"

import { AgentSendDialog } from "./agent-send"
import { AppDialogs } from "./app-dialogs"
import { AppFrame } from "./app-frame"
import { AppGlyph } from "./app-glyph"
import { BackendBadge, BackendPanel, useBackendStatus } from "./backend-panel"
import { CodePanel } from "./code-panel"
import type { App } from "./ipc"
import { StoragePanel } from "./storage-panel"
import { appDialogStore, appPanelStore, appsSectionStore, appsStore, findApp, selectApp, selectedAppStore, useAppsLive, type PlaceApps } from "./store"

const WidgetsView = lazy(() => import("@/widgets/widgets-view"))

export function placeLabel(places: readonly PlaceSnapshot[], place: PlaceId): string {
  return places.find((snapshot) => snapshot.place === place)?.label ?? place
}

export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${String(bytes)} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`
}

export function askAgent(places: readonly PlaceSnapshot[]) {
  const remembered = lastShownBot()
  const byPlace = botsStore.get()
  const known = remembered !== null && places.some((snapshot) => snapshot.place === remembered.place) ? remembered : null
  const first = places.flatMap((snapshot) => (byPlace.get(snapshot.place)?.bots ?? []).map((listed) => ({ place: snapshot.place, bot: listed.bot.id })))[0]
  const target = known ?? first ?? null
  if (target === null) botEditorStore.set({ place: null, bot: null })
  else showBot(target.place, target.bot)
}

export function UnsupportedNotices({ places, byPlace }: { places: readonly PlaceSnapshot[]; byPlace: ReadonlyMap<PlaceId, PlaceApps> }) {
  const outdated = places.filter((snapshot) => byPlace.get(snapshot.place)?.unsupported === true)
  if (outdated.length === 0) return null
  return (
    <div className="flex flex-col gap-2" data-apps-unsupported="">
      {outdated.map((snapshot) => (
        <p key={snapshot.place} className="rounded-xl bg-status-yellow-background px-3 py-2 text-body-2-regular text-status-yellow-text" role="status">
          Update the daemon on {snapshot.label} to use Mango Apps there.
        </p>
      ))}
    </div>
  )
}

function AppCard({ app, place, label }: { app: App; place: PlaceId; label: string }) {
  return (
    <button
      className="flex min-w-0 flex-col items-start gap-3 rounded-2xl border border-separator-border bg-background-primary-default p-4 text-start transition-colors hover:bg-background-secondary-hover focus-visible:ring-2 focus-visible:ring-border-focus-ring focus-visible:outline-none"
      data-app-card={app.slug}
      type="button"
      onClick={() => {
        selectApp(place, app.slug)
      }}
    >
      <AppGlyph app={app} size="lg" />
      <span className="flex w-full min-w-0 flex-col gap-1">
        <span className="truncate text-body-medium text-text-primary">{app.name}</span>
        <span className="line-clamp-2 min-h-10 text-body-2-regular text-text-secondary">{app.description === "" ? app.slug : app.description}</span>
      </span>
      <span className="truncate text-caption-1-regular text-text-tertiary">
        {label} · {app.fileCount} {app.fileCount === 1 ? "file" : "files"} · {formatBytes(app.totalBytes)}
      </span>
    </button>
  )
}

function AppsHome({ places, byPlace }: { places: readonly PlaceSnapshot[]; byPlace: ReadonlyMap<PlaceId, PlaceApps> }) {
  const total = places.reduce((sum, snapshot) => sum + (byPlace.get(snapshot.place)?.apps.length ?? 0), 0)
  const loaded = places.every((snapshot) => byPlace.get(snapshot.place)?.loaded === true)
  if (places.length === 0) {
    return <EmptyState description="Connect a machine to see its apps." icon={RiComputerLine} title="No machine connected" />
  }
  if (total === 0) {
    return (
      <div className="flex min-h-0 flex-1 flex-col p-4">
        <UnsupportedNotices byPlace={byPlace} places={places} />
        <EmptyState
          data-apps-empty=""
          description="Small web apps that live on your machines: dashboards, trackers, calculators and tools. They keep their data, follow your theme and open on desktop and mobile. Start one here or ask an agent to build it."
          icon={RiApps2Line}
          title={loaded ? "Mango Apps" : "Loading apps"}
        >
          <div className="flex flex-wrap items-center justify-center gap-2">
            <Button
              data-apps-new=""
              leadingIcon={RiAddLine}
              onClick={() => {
                appDialogStore.set({ kind: "new", place: null })
              }}
            >
              New app
            </Button>
            <Button
              leadingIcon={RiRobot2Line}
              variant="secondary"
              onClick={() => {
                askAgent(places)
              }}
            >
              Ask an agent
            </Button>
          </div>
        </EmptyState>
      </div>
    )
  }
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <header className="flex h-14 shrink-0 items-center gap-3 border-b border-separator-border px-4">
        <h1 className="flex-1 text-headline-semibold text-text-primary">Apps</h1>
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
        <Button
          data-apps-new=""
          leadingIcon={RiAddLine}
          size="small"
          onClick={() => {
            appDialogStore.set({ kind: "new", place: null })
          }}
        >
          New app
        </Button>
      </header>
      <div className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto p-4">
        <UnsupportedNotices byPlace={byPlace} places={places} />
        <div className="grid grid-cols-[repeat(auto-fill,minmax(220px,1fr))] gap-3" data-apps-grid="">
          {places.flatMap((snapshot) =>
            (byPlace.get(snapshot.place)?.apps ?? []).map((app) => (
              <AppCard key={`${snapshot.place}/${app.slug}`} app={app} label={snapshot.label} place={snapshot.place} />
            )),
          )}
        </div>
      </div>
    </div>
  )
}

function AppStage({ place, app, label }: { place: PlaceId; app: App; label: string }) {
  const panel = appPanelStore.use((current) => current)
  const [reload, setReload] = useState(0)
  const { status } = useBackendStatus(place, app)
  const toggle = (next: "code" | "storage" | "backend") => {
    appPanelStore.set(panel === next ? null : next)
  }
  return (
    <div className="flex min-h-0 flex-1 flex-col" data-app-stage={app.slug}>
      <header className="flex h-14 shrink-0 items-center gap-2 border-b border-separator-border px-4" data-app-toolbar="">
        <AppGlyph app={app} />
        <div className="flex min-w-0 flex-1 items-center gap-2">
          <h1 className="truncate text-headline-semibold text-text-primary">{app.name}</h1>
          <Chip className="shrink-0" color="neutral" variant="caption">
            {label}
          </Chip>
          {app.hasBackend ? <BackendBadge status={status} /> : null}
        </div>
        <Button
          iconOnly
          aria-label="Reload app"
          data-app-reload=""
          leadingIcon={RiRefreshLine}
          size="small"
          variant="secondary"
          onClick={() => {
            setReload((current) => current + 1)
          }}
        />
        <Button
          aria-pressed={panel === "code"}
          data-app-toggle="code"
          leadingIcon={RiCodeSSlashLine}
          size="small"
          variant={panel === "code" ? "primary" : "secondary"}
          onClick={() => {
            toggle("code")
          }}
        >
          Code
        </Button>
        {app.hasBackend ? (
          <Button
            aria-pressed={panel === "backend"}
            data-app-toggle="backend"
            leadingIcon={RiServerLine}
            size="small"
            variant={panel === "backend" ? "primary" : "secondary"}
            onClick={() => {
              toggle("backend")
            }}
          >
            Backend
          </Button>
        ) : null}
        <Button
          aria-pressed={panel === "storage"}
          data-app-toggle="storage"
          leadingIcon={RiDatabase2Line}
          size="small"
          variant={panel === "storage" ? "primary" : "secondary"}
          onClick={() => {
            toggle("storage")
          }}
        >
          Storage
        </Button>
        <Button
          iconOnly
          aria-label="Edit app"
          leadingIcon={RiPencilLine}
          size="small"
          variant="secondary"
          onClick={() => {
            appDialogStore.set({ kind: "rename", place, app })
          }}
        />
        <Button
          iconOnly
          aria-label="Delete app"
          data-app-delete=""
          leadingIcon={RiDeleteBinLine}
          size="small"
          variant="secondary"
          onClick={() => {
            appDialogStore.set({ kind: "delete", place, app })
          }}
        />
      </header>
      <div className="flex min-h-0 flex-1">
        <AppFrame app={app} place={place} reload={reload} />
        {panel === "code" ? <CodePanel app={app} className="w-[min(46%,560px)] shrink-0 border-s border-separator-border" place={place} /> : null}
        {panel === "storage" ? <StoragePanel app={app} className="w-[min(40%,420px)] shrink-0 border-s border-separator-border" place={place} /> : null}
        {panel === "backend" && app.hasBackend ? (
          <BackendPanel app={app} className="w-[min(46%,560px)] shrink-0 border-s border-separator-border" place={place} />
        ) : null}
      </div>
    </div>
  )
}

export default function AppsView() {
  const section = appsSectionStore.use((current) => current)
  if (section === "widgets") {
    return (
      <Suspense fallback={null}>
        <WidgetsView />
      </Suspense>
    )
  }
  return <AppsStage />
}

function AppsStage() {
  const places = placesStore.use((state) => state.places)
  const connected = useMemo(() => places.filter(isConnected), [places])
  useAppsLive(connected.map((snapshot) => snapshot.place))
  const byPlace = appsStore.use((current) => current)
  const selected = selectedAppStore.use((current) => current)
  const app = findApp(byPlace, selected)
  return (
    <div className="flex h-full min-h-0 flex-col" data-apps-view="">
      {app !== null && selected !== null ? (
        <AppStage key={`${selected.place}/${app.slug}`} app={app} label={placeLabel(places, selected.place)} place={selected.place} />
      ) : (
        <AppsHome byPlace={byPlace} places={connected} />
      )}
      <AppDialogs places={connected} />
      <AgentSendDialog />
    </div>
  )
}
