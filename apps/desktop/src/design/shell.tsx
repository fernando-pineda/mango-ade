import { RiAddLine, RiCloseLine, RiShapesLine } from "@remixicon/react"
import { useEffect, useState } from "react"

import { Button } from "@/components/base/buttons/button"
import { EmptyState } from "@/components/empty-state"

import { NameDialog } from "./dialogs"
import { clearError, createProject, designStore, openProject } from "./store"

export function ErrorToast() {
  const error = designStore.use((state) => state.error)
  useEffect(() => {
    if (error === null) return
    const timer = window.setTimeout(clearError, 6000)
    return () => {
      clearTimeout(timer)
    }
  }, [error])
  if (error === null) return null
  return (
    <div className="absolute top-3 left-1/2 z-40 flex max-w-[min(560px,90%)] -translate-x-1/2 items-center gap-2 rounded-xl border border-separator-border bg-background-primary-default py-2 pr-1.5 pl-3 shadow-[0_12px_32px_-12px_rgb(0_0_0/0.3)]" data-design-error="" role="alert">
      <span className="min-w-0 text-body-2-regular text-text-error-primary">{error}</span>
      <button aria-label="Dismiss" className="flex size-6 shrink-0 items-center justify-center rounded-md text-foreground-icon-secondary hover:bg-background-tertiary-default" type="button" onClick={clearError}>
        <RiCloseLine aria-hidden size={14} />
      </button>
    </div>
  )
}

export function ProjectsHome() {
  const projects = designStore.use((state) => state.projects)
  const place = designStore.use((state) => state.place)
  const [creating, setCreating] = useState(false)
  if (place === null) return <EmptyState description="Connect a machine running Mango to design on it." icon={RiShapesLine} title="No machine connected" />
  return (
    <EmptyState description="An infinite canvas for pages, frames and components, shared with your agents." icon={RiShapesLine} title={projects === null ? "Loading designs" : projects.length === 0 ? "Start your first design" : "Pick a design"}>
      <div className="flex w-full max-w-sm flex-col gap-1.5">
        {(projects ?? []).slice(0, 8).map((project) => (
          <button
            key={project.id}
            className="flex cursor-pointer items-center justify-between rounded-xl border border-separator-border bg-background-primary-default px-3 py-2 text-start hover:bg-background-primary-hover"
            data-design-project={project.id}
            type="button"
            onClick={() => {
              void openProject(project.id)
            }}
          >
            <span className="truncate text-body-medium text-text-primary">{project.name}</span>
            <span className="text-caption-1-regular text-text-tertiary">{project.pageCount} pages</span>
          </button>
        ))}
        <Button
          className="mt-1"
          leadingIcon={RiAddLine}
          onClick={() => {
            setCreating(true)
          }}
        >
          New design
        </Button>
      </div>
      {creating ? (
        <NameDialog
          action="Create"
          initial="Untitled design"
          label="Project name"
          title="New design project"
          onClose={() => {
            setCreating(false)
          }}
          onSubmit={(name) => {
            void createProject(name)
          }}
        />
      ) : null}
    </EmptyState>
  )
}

export function useOpenFirstProject() {
  const projects = designStore.use((state) => state.projects)
  const project = designStore.use((state) => state.project)
  const first = projects?.[0]?.id ?? null
  useEffect(() => {
    if (project === null && first !== null) void openProject(first)
  }, [project, first])
}

