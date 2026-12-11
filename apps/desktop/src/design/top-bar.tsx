import { RiAddLine, RiArrowDownSLine, RiDeleteBinLine, RiMoonLine, RiPencilLine, RiSunLine } from "@remixicon/react"
import { useRef, useState } from "react"
import * as v from "valibot"

import { Button } from "@/components/base/buttons/button"
import { DropdownMenu, DropdownMenuContent, DropdownMenuGroup, DropdownMenuItem, DropdownMenuLabel, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/base/dropdown-menu/dropdown-menu"
import { writeClipboardText } from "@/lib/ipc"

import { RiArrowGoBackLine, RiArrowGoForwardLine, RiClipboardLine, RiCodeBoxLine, RiDownloadLine, RiFigmaLine, RiHistoryLine, RiImage2Line, RiShareBoxLine, RiShapeLine, RiUploadLine } from "./icons"
import { ConfirmDialog, NameDialog } from "./dialogs"
import { GitBar } from "./git-bar"
import { exportStore } from "./signals"
import { downloadText, slug } from "./files"
import { createProject, designStore, exportProject, importProject, openProject, redo, removeProject, renameProject, reportError, setCanvasTheme, undo, type ProjectExport } from "./store"
import { fitAll, ZoomLabel } from "./tool-dock"
import { zoomBy, zoomTo } from "./viewport"

type Dialog = "new" | "rename" | "delete" | null

const exportSchema = v.object({
  format: v.literal("mango-design"),
  version: v.literal(1),
  project: v.object({ name: v.string(), description: v.string() }),
  pages: v.array(v.object({ name: v.string(), nodes: v.array(v.any()) })),
  library: v.array(v.object({ id: v.number(), name: v.string(), category: v.string(), nodes: v.array(v.any()) })),
})

export function parseExport(text: string): ProjectExport {
  return v.parse(exportSchema, JSON.parse(text))
}

const BAR_BUTTON = "flex h-8 cursor-pointer items-center gap-1 rounded-lg px-2 text-body-2-medium text-text-secondary outline-none hover:bg-background-tertiary-default hover:text-text-primary focus-visible:ring-2 focus-visible:ring-border-focus-ring"

export function TopBar({ versionsOpen, onToggleVersions }: { versionsOpen: boolean; onToggleVersions: () => void }) {
  const project = designStore.use((state) => state.project)
  const projects = designStore.use((state) => state.projects)
  const canUndo = designStore.use((state) => state.canUndo)
  const canRedo = designStore.use((state) => state.canRedo)
  const [dialog, setDialog] = useState<Dialog>(null)
  const fileInput = useRef<HTMLInputElement>(null)
  const theme = project?.settings.theme ?? "light"

  const exportJson = async (copy: boolean) => {
    try {
      const data = await exportProject()
      if (data === null) return
      const text = JSON.stringify(data)
      if (copy) await writeClipboardText(text)
      else downloadText(`${slug(data.project.name)}.mango-design.json`, text, "application/json")
    } catch (error) {
      reportError(error)
    }
  }

  return (
    <header className="flex h-12 shrink-0 items-center gap-1 border-b border-separator-border bg-background-secondary-default px-2" data-design-topbar="">
      <DropdownMenu>
        <DropdownMenuTrigger className={BAR_BUTTON} data-project-switcher="">
          <span className="max-w-52 truncate text-body-medium text-text-primary">{project?.name ?? "Projects"}</span>
          <RiArrowDownSLine aria-hidden size={16} />
        </DropdownMenuTrigger>
        <DropdownMenuContent className="max-h-96 w-64">
          <DropdownMenuGroup>
            <DropdownMenuLabel>Projects</DropdownMenuLabel>
            {(projects ?? []).map((item) => (
              <DropdownMenuItem
                key={item.id}
                className={item.id === project?.id ? "text-text-primary" : undefined}
                onClick={() => {
                  void openProject(item.id)
                }}
              >
                <span className="truncate">{item.name}</span>
                <span className="ms-auto text-caption-2-regular text-text-tertiary">{item.pageCount}</span>
              </DropdownMenuItem>
            ))}
          </DropdownMenuGroup>
          <DropdownMenuSeparator />
          <DropdownMenuGroup>
            <DropdownMenuItem
              onClick={() => {
                setDialog("new")
              }}
            >
              <RiAddLine size={16} />
              New project
            </DropdownMenuItem>
            {project !== null ? (
              <>
                <DropdownMenuItem
                  onClick={() => {
                    setDialog("rename")
                  }}
                >
                  <RiPencilLine size={16} />
                  Rename project
                </DropdownMenuItem>
                <DropdownMenuItem
                  variant="destructive"
                  onClick={() => {
                    setDialog("delete")
                  }}
                >
                  <RiDeleteBinLine size={16} />
                  Delete project
                </DropdownMenuItem>
              </>
            ) : null}
          </DropdownMenuGroup>
        </DropdownMenuContent>
      </DropdownMenu>
      <span aria-hidden className="mx-1 h-5 w-px bg-separator-border" />
      <Button aria-label="Undo" data-design-undo="" disabled={!canUndo} iconOnly leadingIcon={RiArrowGoBackLine} size="small" title="Undo (Ctrl Z)" variant="quiet" onClick={undo} />
      <Button aria-label="Redo" data-design-redo="" disabled={!canRedo} iconOnly leadingIcon={RiArrowGoForwardLine} size="small" title="Redo (Ctrl Shift Z)" variant="quiet" onClick={redo} />
      <div className="flex-1" />
      <GitBar />
      <Button
        aria-pressed={versionsOpen}
        className={versionsOpen ? "bg-background-tertiary-default text-text-primary" : undefined}
        data-design-versions-toggle=""
        disabled={project === null}
        leadingIcon={RiHistoryLine}
        size="small"
        variant="quiet"
        onClick={onToggleVersions}
      >
        History
      </Button>
      <Button
        aria-label={theme === "dark" ? "Preview in light mode" : "Preview in dark mode"}
        data-design-theme-toggle=""
        disabled={project === null}
        iconOnly
        leadingIcon={theme === "dark" ? RiSunLine : RiMoonLine}
        size="small"
        title="Light or dark canvas preview"
        variant="quiet"
        onClick={() => {
          void setCanvasTheme(theme === "dark" ? "light" : "dark")
        }}
      />
      <DropdownMenu>
        <DropdownMenuTrigger aria-label="Export or import" className={BAR_BUTTON} data-design-share="">
          <RiShareBoxLine aria-hidden size={16} />
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="w-56">
          <DropdownMenuGroup>
            <DropdownMenuLabel>Export selection or page</DropdownMenuLabel>
            <DropdownMenuItem data-export-menu="png" disabled={project === null} onClick={() => {
              exportStore.set("png")
            }}>
              <RiImage2Line size={16} />
              PNG
            </DropdownMenuItem>
            <DropdownMenuItem data-export-menu="svg" disabled={project === null} onClick={() => {
              exportStore.set("svg")
            }}>
              <RiShapeLine size={16} />
              SVG
            </DropdownMenuItem>
            <DropdownMenuItem data-export-menu="tsx" disabled={project === null} onClick={() => {
              exportStore.set("tsx")
            }}>
              <RiCodeBoxLine size={16} />
              React TSX
            </DropdownMenuItem>
            <DropdownMenuItem data-export-menu="figma" disabled={project === null} onClick={() => {
              exportStore.set("figma")
            }}>
              <RiFigmaLine size={16} />
              Copy for Figma
            </DropdownMenuItem>
            <DropdownMenuItem data-export-menu="figma-import" disabled={project === null} onClick={() => {
              exportStore.set("figma-import")
            }}>
              <RiFigmaLine size={16} />
              Import from Figma
            </DropdownMenuItem>
          </DropdownMenuGroup>
          <DropdownMenuSeparator />
          <DropdownMenuGroup>
            <DropdownMenuLabel>JSON (assets not included)</DropdownMenuLabel>
            <DropdownMenuItem
              disabled={project === null}
              onClick={() => {
                void exportJson(false)
              }}
            >
              <RiDownloadLine size={16} />
              Export JSON
            </DropdownMenuItem>
            <DropdownMenuItem
              disabled={project === null}
              onClick={() => {
                void exportJson(true)
              }}
            >
              <RiClipboardLine size={16} />
              Copy JSON
            </DropdownMenuItem>
            <DropdownMenuItem
              onClick={() => {
                fileInput.current?.click()
              }}
            >
              <RiUploadLine size={16} />
              Import JSON
            </DropdownMenuItem>
          </DropdownMenuGroup>
        </DropdownMenuContent>
      </DropdownMenu>
      <input
        ref={fileInput}
        accept="application/json,.json"
        className="hidden"
        data-design-import=""
        type="file"
        onChange={(event) => {
          const file = event.target.files?.[0]
          event.target.value = ""
          if (file === undefined) return
          void file
            .text()
            .then((text) => importProject(parseExport(text)))
            .catch(reportError)
        }}
      />
      <DropdownMenu>
        <DropdownMenuTrigger aria-label="Zoom" className={BAR_BUTTON} data-design-zoom="">
          <ZoomLabel className="text-body-2-medium" />
          <RiArrowDownSLine aria-hidden size={14} />
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="w-44">
          <DropdownMenuGroup>
            <DropdownMenuItem
              onClick={() => {
                zoomBy(1.25)
              }}
            >
              Zoom in
            </DropdownMenuItem>
            <DropdownMenuItem
              onClick={() => {
                zoomBy(1 / 1.25)
              }}
            >
              Zoom out
            </DropdownMenuItem>
            <DropdownMenuItem
              onClick={() => {
                zoomTo(1)
              }}
            >
              Zoom to 100%
            </DropdownMenuItem>
            <DropdownMenuItem onClick={fitAll}>Fit to screen</DropdownMenuItem>
          </DropdownMenuGroup>
        </DropdownMenuContent>
      </DropdownMenu>
      {dialog === "new" ? (
        <NameDialog
          action="Create"
          initial="Untitled design"
          label="Project name"
          title="New design project"
          onClose={() => {
            setDialog(null)
          }}
          onSubmit={(name) => {
            void createProject(name)
          }}
        />
      ) : null}
      {dialog === "rename" && project !== null ? (
        <NameDialog
          action="Rename"
          initial={project.name}
          label="Project name"
          title="Rename project"
          onClose={() => {
            setDialog(null)
          }}
          onSubmit={(name) => {
            void renameProject(name)
          }}
        />
      ) : null}
      {dialog === "delete" && project !== null ? (
        <ConfirmDialog
          action="Delete project"
          body={`${project.name}, its ${String(project.pageCount)} pages, components, assets and versions are deleted from this machine.`}
          title={`Delete ${project.name}?`}
          onClose={() => {
            setDialog(null)
          }}
          onConfirm={() => {
            void removeProject(project.id)
          }}
        />
      ) : null}
    </header>
  )
}
