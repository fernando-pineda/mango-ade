import { useEffect, useState } from "react"

import { cx } from "@/utils/cx"

import { AgentEditPill } from "./agent-edit-overlay"
import { AssetsPanel } from "./assets-panel"
import { CanvasBoundary } from "./boundary"
import { ExportHost } from "./export-host"
import { Canvas } from "./canvas"
import { Inspector } from "./inspector"
import { LayersPanel } from "./layers-panel"
import { LibraryPanel } from "./library-panel"
import { PagesPanel } from "./pages-panel"
import { Preview } from "./preview"
import { useDesignPlace, useDesignWatch } from "./session"
import { onDesignPaste } from "./paste"
import { designKey } from "./shortcuts"
import { ErrorToast, ProjectsHome, useOpenFirstProject } from "./shell"
import { designStore, openProject } from "./store"
import { TokensPanel } from "./tokens-panel"
import { ToolDock } from "./tool-dock"
import { TopBar } from "./top-bar"
import { VersionsPanel } from "./versions-panel"

type LeftTab = "pages" | "library" | "assets" | "tokens"

const LEFT_TABS: readonly { id: LeftTab; label: string }[] = [
  { id: "pages", label: "Pages" },
  { id: "library", label: "Library" },
  { id: "assets", label: "Assets" },
  { id: "tokens", label: "Tokens" },
]

function LeftPanel() {
  const [tab, setTab] = useState<LeftTab>("pages")
  return (
    <aside className="flex w-[248px] shrink-0 flex-col overflow-hidden border-r border-separator-border bg-background-secondary-default" data-design-left="">
      <div className="flex h-10 shrink-0 items-center gap-0.5 px-2" role="tablist" aria-label="Design panels">
        {LEFT_TABS.map((item) => (
          <button
            key={item.id}
            aria-selected={tab === item.id}
            className={cx("cursor-pointer rounded-lg px-2 py-1 text-body-2-medium outline-none focus-visible:ring-2 focus-visible:ring-border-focus-ring", tab === item.id ? "bg-background-tertiary-default text-text-primary" : "text-text-secondary hover:text-text-primary")}
            data-design-left-tab={item.id}
            role="tab"
            type="button"
            onClick={() => {
              setTab(item.id)
            }}
          >
            {item.label}
          </button>
        ))}
      </div>
      <div className="flex min-h-0 basis-[44%] flex-col" role="tabpanel">
        {tab === "pages" ? <PagesPanel /> : tab === "library" ? <LibraryPanel /> : tab === "assets" ? <AssetsPanel /> : <TokensPanel />}
      </div>
      <div className="flex h-9 shrink-0 items-center border-t border-separator-border px-3 text-caption-1-semibold text-text-primary">Layers</div>
      <div className="flex min-h-0 flex-1 flex-col">
        <LayersPanel />
      </div>
    </aside>
  )
}

export default function DesignWorkspace() {
  useDesignPlace(false)
  useDesignWatch()
  useOpenFirstProject()
  const project = designStore.use((state) => state.project)
  const [versions, setVersions] = useState(false)
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (designKey(event)) event.preventDefault()
    }
    window.addEventListener("keydown", onKey)
    window.addEventListener("paste", onDesignPaste)
    return () => {
      window.removeEventListener("keydown", onKey)
      window.removeEventListener("paste", onDesignPaste)
    }
  }, [])
  return (
    <div className="flex h-full min-h-0 flex-col" data-design-workspace="">
      <TopBar
        versionsOpen={versions}
        onToggleVersions={() => {
          setVersions((open) => !open)
        }}
      />
      {project === null ? (
        <div className="relative flex min-h-0 flex-1">
          <ProjectsHome />
          <ErrorToast />
        </div>
      ) : (
        <div className="flex min-h-0 flex-1">
          <LeftPanel />
          <div className="relative min-w-0 flex-1">
            <CanvasBoundary
              onReset={() => {
                void openProject(project.id)
              }}
            >
              <Canvas />
            </CanvasBoundary>
            <ToolDock />
            <AgentEditPill />
            <ErrorToast />
            {versions ? (
              <VersionsPanel
                onClose={() => {
                  setVersions(false)
                }}
              />
            ) : null}
          </div>
          <Inspector />
        </div>
      )}
      <Preview />
      <ExportHost />
    </div>
  )
}
