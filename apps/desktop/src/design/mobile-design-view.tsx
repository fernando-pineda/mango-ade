import { RiFullscreenLine, RiPlayFill } from "@remixicon/react"
import { useEffect } from "react"

import { RiFilmLine, RiMenuLine, RiShareBoxLine } from "./icons"
import { playPage } from "./motion-runtime"
import { CanvasBoundary } from "./boundary"
import { ExportHost } from "./export-host"
import { exportStore } from "./signals"
import { Canvas } from "./canvas"
import { ErrorToast, ProjectsHome, useOpenFirstProject } from "./shell"
import { openPage } from "./pages-panel"
import { Preview } from "./preview"
import { useDesignPlace, useDesignWatch } from "./session"
import { designStore, ensurePages, openProject } from "./store"
import { childrenOf } from "./tree"
import { fitAll } from "./tool-dock"
import { previewStore } from "./viewport"

const SELECT = "h-9 min-w-0 flex-1 cursor-pointer truncate rounded-xl bg-background-tertiary-default px-3 text-body-2-medium text-text-primary outline-none"
const ICON = "flex size-9 shrink-0 items-center justify-center rounded-xl text-foreground-icon-secondary active:bg-background-tertiary-default"

export default function MobileDesignView({ onOpenDrawer }: { onOpenDrawer: () => void }) {
  useDesignPlace(true)
  useDesignWatch()
  useOpenFirstProject()
  const projects = designStore.use((state) => state.projects)
  const project = designStore.use((state) => state.project)
  const pages = designStore.use((state) => state.pages)
  const activePage = designStore.use((state) => state.activePage)
  const entry = designStore.use((state) => (state.activePage === null ? undefined : state.cache.get(state.activePage)))
  useEffect(() => {
    if (activePage !== null) void ensurePages([activePage])
  }, [activePage])
  const firstFrame = entry === undefined ? undefined : childrenOf(entry.index, null).find((node) => node.kind === "frame")
  return (
    <div className="relative flex min-h-0 w-full flex-1 flex-col overflow-hidden" data-design-mobile="">
      <header className="mobile-safe-top flex shrink-0 flex-col gap-2 border-b border-separator-border bg-background-secondary-default px-2 pb-2">
        <div className="flex items-center gap-2 pt-2">
          <button aria-label="Open navigation" className={ICON} type="button" onClick={onOpenDrawer}>
            <RiMenuLine aria-hidden size={18} />
          </button>
          <select
            aria-label="Design project"
            className={SELECT}
            value={project?.id ?? ""}
            onChange={(event) => {
              void openProject(Number(event.target.value))
            }}
          >
            {project === null ? <option value="">Designs</option> : null}
            {(projects ?? []).map((item) => (
              <option key={item.id} value={item.id}>
                {item.name}
              </option>
            ))}
          </select>
        </div>
        {project !== null ? (
          <div className="flex items-center gap-2">
            <select
              aria-label="Page"
              className={SELECT}
              value={activePage ?? ""}
              onChange={(event) => {
                const page = pages.find((item) => item.id === Number(event.target.value))
                if (page !== undefined) openPage(page)
              }}
            >
              {pages.map((page) => (
                <option key={page.id} value={page.id}>
                  {page.name}
                </option>
              ))}
            </select>
            <button aria-label="Fit to screen" className={ICON} type="button" onClick={fitAll}>
              <RiFullscreenLine aria-hidden size={18} />
            </button>
            <button
              aria-label="Play page motion"
              className={ICON}
              data-mobile-play-page=""
              disabled={activePage === null || entry === undefined || !entry.nodes.some((node) => node.motion != null)}
              type="button"
              onClick={() => {
                if (activePage !== null) playPage(activePage)
              }}
            >
              <RiFilmLine aria-hidden size={18} />
            </button>
            <button
              aria-label="Preview frame"
              className={ICON}
              disabled={firstFrame === undefined || activePage === null}
              type="button"
              onClick={() => {
                if (firstFrame !== undefined && activePage !== null) previewStore.set({ page: activePage, frame: firstFrame.id })
              }}
            >
              <RiPlayFill aria-hidden size={18} />
            </button>
            <button
              aria-label="Export page"
              className={ICON}
              data-mobile-export=""
              disabled={entry === undefined}
              type="button"
              onClick={() => {
                exportStore.set("png")
              }}
            >
              <RiShareBoxLine aria-hidden size={18} />
            </button>
          </div>
        ) : null}
      </header>
      <div className="relative min-h-0 flex-1">
        {project === null ? (
          <ProjectsHome />
        ) : (
          <CanvasBoundary
            onReset={() => {
              void openProject(project.id)
            }}
          >
            <Canvas readOnly />
          </CanvasBoundary>
        )}
        <ErrorToast />
      </div>
      <Preview />
      <ExportHost />
    </div>
  )
}
