import { RiAddLine, RiApps2Line, RiArrowLeftLine, RiInformationLine, RiRefreshLine, RiRobot2Line } from "@remixicon/react"
import { lazy, Suspense, useMemo, useState } from "react"

import { Button } from "@/components/base/buttons/button"
import { Modal, ModalBody, ModalFooter, ModalHeader } from "@/components/base/modal/modal"
import { EmptyState } from "@/components/empty-state"
import type { PlaceId, PlaceSnapshot } from "@/lib/ipc"
import { isConnected } from "@/lib/place-status"
import { MobileHeader } from "@/mobile/mobile-header"

import { AgentSendDialog } from "./agent-send"
import { AppDialogs } from "./app-dialogs"
import { AppFrame } from "./app-frame"
import { AppGlyph } from "./app-glyph"
import { AppsList, AppsSearch, AppsSectionSwitch, NewAppButton } from "./apps-panel"
import { BackendPanel } from "./backend-panel"
import { askAgent, formatBytes, placeLabel, UnsupportedNotices } from "./apps-view"
import type { App } from "./ipc"
import { StoragePanel } from "./storage-panel"
import { appDialogStore, appsQueryStore, appsSectionStore, appsStore, filterApps, findApp, selectApp, selectedAppStore, useAppsLive } from "./store"

const MobileWidgetsView = lazy(() => import("@/widgets/mobile-widgets-view"))
const DrawerWidgets = lazy(() => import("@/widgets/mobile-widgets-view").then((module) => ({ default: module.DrawerWidgets })))

const HEADER_BUTTON =
  "flex size-9 shrink-0 items-center justify-center rounded-xl text-text-primary transition-colors active:bg-background-tertiary-default"

function AppInfo({ place, app, label, open, onClose }: { place: PlaceId; app: App; label: string; open: boolean; onClose: () => void }) {
  return (
    <Modal
      className="max-h-[calc(100dvh-2rem)]"
      isOpen={open}
      size="sm"
      onOpenChange={(next) => {
        if (!next) onClose()
      }}
    >
      <ModalHeader description={app.description === "" ? undefined : app.description} title={app.name} />
      <ModalBody className="flex min-h-0 flex-col gap-3">
        <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-body-2-regular">
          <dt className="text-text-secondary">Machine</dt>
          <dd className="truncate text-text-primary">{label}</dd>
          <dt className="text-text-secondary">Id</dt>
          <dd className="truncate font-mono text-text-primary">{app.slug}</dd>
          <dt className="text-text-secondary">Files</dt>
          <dd className="text-text-primary">
            {app.fileCount} · {formatBytes(app.totalBytes)}
          </dd>
        </dl>
        {app.hasBackend ? <BackendPanel app={app} className="h-80 shrink-0 overflow-hidden rounded-xl border border-separator-border" place={place} /> : null}
        <StoragePanel app={app} className="max-h-64 rounded-xl border border-separator-border" place={place} />
      </ModalBody>
      <ModalFooter>
        <Button
          variant="secondary"
          onClick={() => {
            onClose()
            appDialogStore.set({ kind: "rename", place, app })
          }}
        >
          Edit
        </Button>
        <Button
          variant="danger"
          onClick={() => {
            onClose()
            appDialogStore.set({ kind: "delete", place, app })
          }}
        >
          Delete
        </Button>
      </ModalFooter>
    </Modal>
  )
}

function MobileRunner({ place, app, label, onOpenDrawer }: { place: PlaceId; app: App; label: string; onOpenDrawer: () => void }) {
  const [reload, setReload] = useState(0)
  const [info, setInfo] = useState(false)
  return (
    <div className="flex min-h-0 flex-1 flex-col bg-background-full" data-mobile-app-runner={app.slug}>
      <MobileHeader
        leadingExtra={
          <button
            aria-label="Back to apps"
            className={HEADER_BUTTON}
            data-mobile-app-back=""
            type="button"
            onClick={() => {
              selectedAppStore.set(null)
            }}
          >
            <RiArrowLeftLine size={19} />
          </button>
        }
        subtitle={label}
        title={app.name}
        trailing={
          <>
            <button
              aria-label="Reload app"
              className={HEADER_BUTTON}
              type="button"
              onClick={() => {
                setReload((current) => current + 1)
              }}
            >
              <RiRefreshLine size={19} />
            </button>
            <button
              aria-label="App info"
              className={HEADER_BUTTON}
              data-mobile-app-info=""
              type="button"
              onClick={() => {
                setInfo(true)
              }}
            >
              <RiInformationLine size={19} />
            </button>
          </>
        }
        onOpenDrawer={onOpenDrawer}
      />
      <AppFrame app={app} className="mobile-safe-bottom" place={place} reload={reload} />
      <AppInfo
        app={app}
        label={label}
        open={info}
        place={place}
        onClose={() => {
          setInfo(false)
        }}
      />
    </div>
  )
}

function MobileAppsList({ places, onOpenDrawer }: { places: readonly PlaceSnapshot[]; onOpenDrawer: () => void }) {
  const byPlace = appsStore.use((current) => current)
  const query = appsQueryStore.use((current) => current)
  const rows = places.flatMap((snapshot) =>
    filterApps(byPlace.get(snapshot.place)?.apps ?? [], query).map((app) => ({ snapshot, app })),
  )
  const total = places.reduce((sum, snapshot) => sum + (byPlace.get(snapshot.place)?.apps.length ?? 0), 0)
  return (
    <div className="flex min-h-0 flex-1 flex-col bg-background-full" data-mobile-apps="">
      <MobileHeader
        subtitle={places.length === 1 ? places[0]?.label : null}
        title="Apps"
        trailing={
          places.length === 0 ? null : (
            <button
              aria-label="New app"
              className={HEADER_BUTTON}
              data-mobile-new-app=""
              type="button"
              onClick={() => {
                appDialogStore.set({ kind: "new", place: null })
              }}
            >
              <RiAddLine size={20} />
            </button>
          )
        }
        onOpenDrawer={onOpenDrawer}
      />
      {places.length === 0 ? (
        <EmptyState description="Connect a machine to see its apps." icon={RiApps2Line} title="No machine connected" />
      ) : total === 0 ? (
        <div className="mobile-scroll flex min-h-0 flex-1 flex-col overflow-y-auto p-3">
          <UnsupportedNotices byPlace={byPlace} places={places} />
          <EmptyState
            description="Small web apps that live on your machines: dashboards, trackers, calculators and tools. They keep their data and follow your theme."
            icon={RiApps2Line}
            title="Mango Apps"
          >
            <div className="flex flex-wrap items-center justify-center gap-2">
              <Button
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
      ) : (
        <div className="mobile-scroll flex min-h-0 flex-1 flex-col gap-2 overflow-y-auto px-3 py-2.5 tablet:px-[max(1rem,calc((100%-48rem)/2))]">
          <UnsupportedNotices byPlace={byPlace} places={places} />
          <AppsSearch />
          <ul className="flex flex-col gap-1.5">
            {rows.map(({ snapshot, app }) => (
              <li key={`${snapshot.place}/${app.slug}`}>
                <button
                  className="flex w-full min-w-0 items-center gap-3 rounded-2xl border border-separator-border bg-background-primary-default px-3 py-2.5 text-start transition-colors active:bg-background-tertiary-default"
                  data-mobile-app-row={app.slug}
                  type="button"
                  onClick={() => {
                    selectApp(snapshot.place, app.slug)
                  }}
                >
                  <AppGlyph app={app} size="lg" />
                  <span className="flex min-w-0 flex-1 flex-col">
                    <span className="truncate text-body-medium text-text-primary">{app.name}</span>
                    <span className="truncate text-caption-1-regular text-text-secondary">
                      {app.description === "" ? snapshot.label : app.description}
                    </span>
                  </span>
                </button>
              </li>
            ))}
          </ul>
          {rows.length === 0 ? <p className="px-1 py-3 text-body-2-regular text-text-secondary">No apps match.</p> : null}
        </div>
      )}
    </div>
  )
}

export function DrawerApps({ places, onClose }: { places: readonly PlaceSnapshot[]; onClose: () => void }) {
  const connected = useMemo(() => places.filter(isConnected), [places])
  const section = appsSectionStore.use((current) => current)
  useAppsLive(connected.map((snapshot) => snapshot.place))
  return (
    <div className="flex min-h-0 flex-1 flex-col" data-drawer-apps="">
      <div className="flex h-11 shrink-0 items-center justify-between px-3">
        <AppsSectionSwitch />
        {section === "apps" ? <NewAppButton onPick={onClose} /> : null}
      </div>
      {section === "apps" ? (
        <div className="mobile-scroll min-h-0 flex-1 touch-pan-y overflow-y-auto px-2 pb-3">
          <AppsList places={connected} onPick={onClose} />
        </div>
      ) : (
        <Suspense fallback={null}>
          <DrawerWidgets places={connected} onClose={onClose} />
        </Suspense>
      )}
    </div>
  )
}

export default function MobileAppsView({ places, onOpenDrawer }: { places: readonly PlaceSnapshot[]; onOpenDrawer: () => void }) {
  const section = appsSectionStore.use((current) => current)
  if (section === "widgets") {
    return (
      <Suspense fallback={<div className="flex-1 bg-background-full" />}>
        <MobileWidgetsView places={places} onOpenDrawer={onOpenDrawer} />
      </Suspense>
    )
  }
  return <MobileAppsStage places={places} onOpenDrawer={onOpenDrawer} />
}

function MobileAppsStage({ places, onOpenDrawer }: { places: readonly PlaceSnapshot[]; onOpenDrawer: () => void }) {
  const connected = useMemo(() => places.filter(isConnected), [places])
  useAppsLive(connected.map((snapshot) => snapshot.place))
  const byPlace = appsStore.use((current) => current)
  const selected = selectedAppStore.use((current) => current)
  const app = findApp(byPlace, selected)
  return (
    <>
      {app !== null && selected !== null ? (
        <MobileRunner
          key={`${selected.place}/${app.slug}`}
          app={app}
          label={placeLabel(places, selected.place)}
          place={selected.place}
          onOpenDrawer={onOpenDrawer}
        />
      ) : (
        <MobileAppsList places={connected} onOpenDrawer={onOpenDrawer} />
      )}
      <AppDialogs places={connected} />
      <AgentSendDialog />
    </>
  )
}
