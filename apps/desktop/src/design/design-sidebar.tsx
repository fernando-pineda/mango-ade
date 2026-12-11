import { RiAddLine, RiShapesLine } from "@remixicon/react"
import { useState } from "react"

import { Button } from "@/components/base/buttons/button"
import { cx } from "@/utils/cx"

import { NameDialog } from "./dialogs"
import { useDesignPlace } from "./session"
import { createProject, designStore, openProject } from "./store"

function ago(ms: number): string {
  const minutes = Math.round((Date.now() - ms) / 60000)
  if (minutes < 1) return "now"
  if (minutes < 60) return `${String(minutes)}m`
  const hours = Math.round(minutes / 60)
  return hours < 24 ? `${String(hours)}h` : `${String(Math.round(hours / 24))}d`
}

export function DesignProjectList({ mobile = false, onOpen }: { mobile?: boolean; onOpen?: () => void }) {
  useDesignPlace(mobile)
  const projects = designStore.use((state) => state.projects)
  const active = designStore.use((state) => state.project?.id ?? null)
  const place = designStore.use((state) => state.place)
  const [creating, setCreating] = useState(false)
  return (
    <div className="flex min-h-0 flex-1 flex-col" data-design-projects="">
      <div className="flex h-10 shrink-0 items-center justify-between px-3">
        <span className="text-body-medium text-text-primary">Designs</span>
        <Button
          aria-label="New design"
          disabled={place === null}
          iconOnly
          leadingIcon={RiAddLine}
          size="small"
          variant="quiet"
          onClick={() => {
            setCreating(true)
          }}
        />
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto px-[7px] pb-2">
        {place === null ? <p className="px-2 text-caption-1-regular text-text-tertiary">Connect a machine to see its designs.</p> : null}
        {projects?.length === 0 ? <p className="px-2 text-caption-1-regular text-text-tertiary">No designs yet.</p> : null}
        {(projects ?? []).map((project) => (
          <button
            key={project.id}
            className={cx(
              "flex h-9 w-full cursor-pointer items-center gap-2 rounded-xl px-2 text-start outline-none focus-visible:ring-2 focus-visible:ring-border-focus-ring",
              project.id === active ? "bg-background-tertiary-default text-text-primary" : "text-text-secondary hover:bg-background-tertiary-default/60 hover:text-text-primary",
            )}
            data-sidebar-design={project.id}
            type="button"
            onClick={() => {
              void openProject(project.id)
              onOpen?.()
            }}
          >
            <RiShapesLine aria-hidden className="shrink-0 text-foreground-icon-secondary" size={16} />
            <span className="min-w-0 flex-1 truncate text-body-medium">{project.name}</span>
            <span className="shrink-0 text-caption-2-regular text-text-tertiary tabular-nums">
              {project.pageCount}p · {ago(project.updatedAtMs)}
            </span>
          </button>
        ))}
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
            void createProject(name).then(() => onOpen?.())
          }}
        />
      ) : null}
    </div>
  )
}

export default function DesignSidebar() {
  return <DesignProjectList />
}
