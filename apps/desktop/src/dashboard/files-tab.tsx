import { useEffect, useState, type ReactNode } from "react"

import { newAgent } from "@/actions"
import { ArrowUpIcon } from "@/components/animate-ui/icons/arrow-up"
import { DownloadIcon } from "@/components/animate-ui/icons/download"
import { EyeIcon } from "@/components/animate-ui/icons/eye"
import { EyeOffIcon } from "@/components/animate-ui/icons/eye-off"
import { RefreshCwIcon } from "@/components/animate-ui/icons/refresh-cw"
import { SendIcon } from "@/components/animate-ui/icons/send"
import { TerminalIcon } from "@/components/animate-ui/icons/terminal"
import {
  Breadcrumb,
  BreadcrumbItem,
  BreadcrumbLink,
  BreadcrumbList,
  BreadcrumbPage,
  BreadcrumbSeparator,
} from "@/components/ui/breadcrumb"
import { ContextMenu, ContextMenuContent, ContextMenuItem, ContextMenuTrigger } from "@/components/ui/context-menu"
import { usePlaceHome } from "@/dialogs/directory-field"
import { childOf, parentOf } from "@/dialogs/directory-path"
import { listEntries, startDownload, startUploads, type FileEntry } from "@/lib/ipc"
import { placesStore } from "@/state/places"

import { FileList, opensAsFolder } from "./file-list"
import { FilePreview } from "./file-preview"
import { openFolderStore } from "./files-state"
import { baseName, pathCrumbs } from "./paths"
import { SendPathDialog } from "./send-path-dialog"
import { TransfersPanel } from "./transfers-panel"
import { useFileDrop } from "./use-file-drop"
import { useTransfers } from "./use-transfers"

type Listing = { dir: string; version: number; entries: readonly FileEntry[]; error: string | null }

function ToolButton({
  label,
  disabled,
  onClick,
  children,
}: {
  label: string
  disabled?: boolean
  onClick: () => void
  children: ReactNode
}) {
  return (
    <button
      aria-label={label}
      className="flex size-7 shrink-0 items-center justify-center rounded-md text-muted-foreground transition-colors duration-150 hover:bg-accent hover:text-foreground disabled:pointer-events-none disabled:opacity-40"
      disabled={disabled}
      title={label}
      type="button"
      onClick={onClick}
    >
      {children}
    </button>
  )
}

function PathBar({ dir, home, onOpen }: { dir: string; home: string; onOpen: (path: string) => void }) {
  const crumbs = pathCrumbs(dir, home)
  return (
    <Breadcrumb className="min-w-0 flex-1 overflow-hidden">
      <BreadcrumbList className="flex-nowrap text-[13px]">
        {crumbs.map((crumb, index) => (
          <BreadcrumbItem key={crumb.path} className="min-w-0">
            {index > 0 ? <BreadcrumbSeparator /> : null}
            {index === crumbs.length - 1 ? (
              <BreadcrumbPage className="truncate">{crumb.label}</BreadcrumbPage>
            ) : (
              <BreadcrumbLink
                className="truncate"
                render={<button type="button" />}
                onClick={() => {
                  onOpen(crumb.path)
                }}
              >
                {crumb.label}
              </BreadcrumbLink>
            )}
          </BreadcrumbItem>
        ))}
      </BreadcrumbList>
    </Breadcrumb>
  )
}

function Browser({ home }: { home: string }) {
  const dir = openFolderStore.use((open) => open) ?? home
  const [version, setVersion] = useState(0)
  const [listing, setListing] = useState<Listing | null>(null)
  const [selection, setSelection] = useState<{ dir: string; name: string } | null>(null)
  const [showHidden, setShowHidden] = useState(false)
  const [status, setStatus] = useState<string | null>(null)
  const [sendTarget, setSendTarget] = useState<string | null>(null)

  useEffect(() => {
    let current = true
    listEntries(dir).then(
      (entries) => {
        if (current) setListing({ dir, version, entries, error: null })
      },
      (failure: unknown) => {
        if (current) setListing({ dir, version, entries: [], error: String(failure) })
      },
    )
    return () => {
      current = false
    }
  }, [dir, version])

  const refresh = () => {
    setVersion((known) => known + 1)
  }
  const { transfers, remove } = useTransfers((transfer) => {
    if (parentOf(transfer.remote) === dir) refresh()
  })
  const dropDir = useFileDrop((paths, target) => {
    setStatus(null)
    startUploads(paths, target).catch((failure: unknown) => {
      setStatus(String(failure))
    })
  })

  const shown = listing !== null && listing.dir === dir ? listing : null
  const entries = (shown?.entries ?? []).filter((entry) => showHidden || !entry.name.startsWith("."))
  const selectedName = selection !== null && selection.dir === dir ? selection.name : null
  const selected = entries.find((entry) => entry.name === selectedName) ?? null
  const selectedPath = selected === null ? null : childOf(dir, selected.name)
  const folderTarget = selected !== null && selected.kind === "directory" && selectedPath !== null ? selectedPath : dir
  const fail = (failure: unknown) => {
    setStatus(String(failure))
  }

  const openPath = (path: string) => {
    setStatus(null)
    openFolderStore.set(path)
  }
  const openEntry = (entry: FileEntry) => {
    const path = childOf(dir, entry.name)
    if (entry.kind === "directory") {
      openPath(path)
      return
    }
    listEntries(path).then(() => {
      openPath(path)
    }, fail)
  }
  const goUp = () => {
    if (dir !== "/") openPath(parentOf(dir))
  }
  const download = () => {
    if (selectedPath === null) return
    setStatus(null)
    startDownload(selectedPath).catch(fail)
  }
  const openTerminal = () => {
    newAgent("host", baseName(folderTarget), folderTarget, "").catch(fail)
  }
  const canDownload = selected !== null && selected.kind !== "directory" && selected.readable

  return (
    <div className="flex min-h-0 flex-1 flex-col gap-2 p-4" data-slot="files-tab">
      <div className="flex h-8 shrink-0 items-center gap-1">
        <ToolButton disabled={dir === "/"} label="Parent folder" onClick={goUp}>
          <ArrowUpIcon size={15} />
        </ToolButton>
        <ToolButton label="Refresh" onClick={refresh}>
          <RefreshCwIcon size={15} />
        </ToolButton>
        <PathBar dir={dir} home={home} onOpen={openPath} />
        <ToolButton
          label={showHidden ? "Hide hidden files" : "Show hidden files"}
          onClick={() => {
            setShowHidden((known) => !known)
          }}
        >
          {showHidden ? <EyeOffIcon size={15} /> : <EyeIcon size={15} />}
        </ToolButton>
        <ToolButton disabled={!canDownload} label="Download to Downloads" onClick={download}>
          <DownloadIcon size={15} />
        </ToolButton>
        <ToolButton label="Open terminal here" onClick={openTerminal}>
          <TerminalIcon size={15} />
        </ToolButton>
        <ToolButton
          label="Send path to an agent"
          onClick={() => {
            setSendTarget(selectedPath ?? dir)
          }}
        >
          <SendIcon size={15} />
        </ToolButton>
      </div>
      {status !== null ? (
        <p className="shrink-0 truncate text-[12px] text-destructive" role="alert">
          {status}
        </p>
      ) : null}
      <div className="flex min-h-0 flex-1 gap-4">
        <ContextMenu>
          <ContextMenuTrigger className="flex min-h-0 min-w-0 flex-1 flex-col">
            {shown === null ? (
              <p className="p-2 text-muted-foreground">Loading…</p>
            ) : shown.error !== null ? (
              <p className="p-2 text-destructive">{shown.error}</p>
            ) : (
              <>
                {entries.length === 0 ? <p className="p-2 text-muted-foreground">This folder is empty.</p> : null}
                <FileList
                  dir={dir}
                  dropDir={dropDir}
                  entries={entries}
                  selected={selectedName}
                  onOpen={openEntry}
                  onSelect={(name) => {
                    setSelection({ dir, name })
                  }}
                  onUp={goUp}
                />
              </>
            )}
          </ContextMenuTrigger>
          <ContextMenuContent>
            {selected !== null && opensAsFolder(selected) ? (
              <ContextMenuItem
                onClick={() => {
                  openEntry(selected)
                }}
              >
                Open
              </ContextMenuItem>
            ) : null}
            <ContextMenuItem disabled={!canDownload} onClick={download}>
              Download to Downloads
            </ContextMenuItem>
            <ContextMenuItem onClick={openTerminal}>Open terminal here</ContextMenuItem>
            <ContextMenuItem
              onClick={() => {
                setSendTarget(selectedPath ?? dir)
              }}
            >
              Send path to an agent
            </ContextMenuItem>
          </ContextMenuContent>
        </ContextMenu>
        <FilePreview entry={selected} path={selectedPath} />
      </div>
      <TransfersPanel transfers={transfers} onRemove={remove} />
      <SendPathDialog
        path={sendTarget}
        onClose={() => {
          setSendTarget(null)
        }}
      />
    </div>
  )
}

export function FilesTab() {
  const connected = placesStore.use((state) =>
    state.places.some((snapshot) => snapshot.place === "host" && snapshot.status.kind === "connected"),
  )
  const home = usePlaceHome(connected ? "host" : undefined)
  if (!connected) return <p className="p-4 text-muted-foreground">Host is not connected.</p>
  if (home === null) return <p className="p-4 text-muted-foreground">Loading…</p>
  return <Browser home={home} />
}
