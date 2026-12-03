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
import { PlaceSwitch } from "@/components/place-switch"
import { usePlaceHome } from "@/dialogs/directory-field"
import { childOf, parentOf } from "@/dialogs/directory-path"
import { listEntries, startDownload, startUploads, type FileEntry, type PlaceId } from "@/lib/ipc"
import { placesStore } from "@/state/places"

import { FileList, opensAsFolder } from "./file-list"
import { FilePreview } from "./file-preview"
import { fileActions, hasTransfers, placeNotice, shownPlace, type FileAction } from "./files-place"
import { filesPlaceStore, openFolderStore, selectedFileStore, showHiddenStore } from "./files-state"
import { baseName, pathCrumbs } from "./paths"
import { SendPathDialog } from "./send-path-dialog"
import { TransfersPanel } from "./transfers-panel"
import { useFileDrop } from "./use-file-drop"
import { useTransfers } from "./use-transfers"

type Listing = { dir: string; entries: readonly FileEntry[]; error: string | null }

const ACTION_LABELS: Record<FileAction["action"], string> = {
  download: "Download to Downloads",
  terminal: "Open terminal here",
  send: "Send path to an agent",
}

const ACTION_ICONS: Record<FileAction["action"], ReactNode> = {
  download: <DownloadIcon size={15} />,
  terminal: <TerminalIcon size={15} />,
  send: <SendIcon size={15} />,
}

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

function HostTransfers({ place, dir, onUploadedHere }: { place: PlaceId; dir: string; onUploadedHere: () => void }) {
  const { transfers, remove } = useTransfers((transfer) => {
    if (parentOf(transfer.remote) === dir) onUploadedHere()
  })
  const shown = transfers.filter((transfer) => transfer.place === place)
  return <TransfersPanel transfers={shown} onRemove={remove} />
}

function Browser({ place, home }: { place: PlaceId; home: string }) {
  const dir = openFolderStore.use((open) => open[place]) ?? home
  const [version, setVersion] = useState(0)
  const [listing, setListing] = useState<Listing | null>(null)
  const selection = selectedFileStore.use((selected) => selected[place])
  const showHidden = showHiddenStore.use((shown) => shown)
  const [status, setStatus] = useState<string | null>(null)
  const [sendTarget, setSendTarget] = useState<string | null>(null)
  const transfersHere = hasTransfers(place)

  useEffect(() => {
    let current = true
    listEntries(place, dir).then(
      (entries) => {
        if (current) setListing({ dir, entries, error: null })
      },
      (failure: unknown) => {
        if (current) setListing({ dir, entries: [], error: String(failure) })
      },
    )
    return () => {
      current = false
    }
  }, [place, dir, version])

  const refresh = () => {
    setVersion((known) => known + 1)
  }
  const dropDir = useFileDrop(
    "data-drop-dir",
    transfersHere
      ? (paths, target) => {
          setStatus(null)
          startUploads(place, paths, target).catch((failure: unknown) => {
            setStatus(String(failure))
          })
        }
      : null,
  )

  const shown = listing !== null && listing.dir === dir ? listing : null
  const entries = (shown?.entries ?? []).filter((entry) => showHidden || !entry.name.startsWith("."))
  const selectedName = selection !== undefined && selection.dir === dir ? selection.name : null
  const selected = entries.find((entry) => entry.name === selectedName) ?? null
  const selectedPath = selected === null ? null : childOf(dir, selected.name)
  const folderTarget = selected !== null && selected.kind === "directory" && selectedPath !== null ? selectedPath : dir
  const actions = fileActions(place, selected)
  const fail = (failure: unknown) => {
    setStatus(String(failure))
  }

  const openPath = (path: string) => {
    setStatus(null)
    openFolderStore.set({ ...openFolderStore.get(), [place]: path })
  }
  const openEntry = (entry: FileEntry) => {
    const path = childOf(dir, entry.name)
    if (entry.kind === "directory") {
      openPath(path)
      return
    }
    listEntries(place, path).then(() => {
      openPath(path)
    }, fail)
  }
  const goUp = () => {
    if (dir !== "/") openPath(parentOf(dir))
  }
  const run = (action: FileAction["action"]) => {
    switch (action) {
      case "download":
        if (selectedPath === null) return
        setStatus(null)
        startDownload(place, selectedPath).catch(fail)
        return
      case "terminal":
        newAgent(place, baseName(folderTarget), folderTarget, "").catch(fail)
        return
      case "send":
        setSendTarget(selectedPath ?? dir)
    }
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col gap-2 p-4" data-slot="files-browser">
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
            showHiddenStore.set(!showHidden)
          }}
        >
          {showHidden ? <EyeOffIcon size={15} /> : <EyeIcon size={15} />}
        </ToolButton>
        {actions.map(({ action, enabled }) => (
          <ToolButton
            key={action}
            disabled={!enabled}
            label={ACTION_LABELS[action]}
            onClick={() => {
              run(action)
            }}
          >
            {ACTION_ICONS[action]}
          </ToolButton>
        ))}
      </div>
      {status !== null ? (
        <p className="shrink-0 truncate text-[12px] text-destructive" role="alert">
          {status}
        </p>
      ) : null}
      <div className="flex min-h-0 flex-1 gap-4">
        <ContextMenu>
          <ContextMenuTrigger className="flex min-h-0 min-w-0 flex-1 flex-col">
            {shown?.error ? (
              <p className="p-2 text-destructive">{shown.error}</p>
            ) : shown === null || entries.length === 0 ? (
              <p className="p-2 text-muted-foreground">{shown === null ? "Loading…" : "This folder is empty."}</p>
            ) : null}
            <FileList
              dir={dir}
              dropDir={dropDir}
              entries={entries}
              selected={selectedName}
              onOpen={openEntry}
              onSelect={(name) => {
                selectedFileStore.set({ ...selectedFileStore.get(), [place]: { dir, name } })
              }}
              onUp={goUp}
            />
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
            {actions.map(({ action, enabled }) => (
              <ContextMenuItem
                key={action}
                disabled={!enabled}
                onClick={() => {
                  run(action)
                }}
              >
                {ACTION_LABELS[action]}
              </ContextMenuItem>
            ))}
          </ContextMenuContent>
        </ContextMenu>
        <FilePreview entry={selected} path={selectedPath} place={place} />
      </div>
      {transfersHere ? <HostTransfers dir={dir} place={place} onUploadedHere={refresh} /> : null}
      <SendPathDialog
        path={sendTarget}
        place={place}
        onClose={() => {
          setSendTarget(null)
        }}
      />
    </div>
  )
}

function PlaceFiles({ place }: { place: PlaceId }) {
  const home = usePlaceHome(place)
  if (home === null) return <p className="p-4 text-muted-foreground">Loading…</p>
  return <Browser home={home} place={place} />
}

function FilesPlaceSwitch() {
  const places = placesStore.use((state) => state.places)
  const remembered = filesPlaceStore.use((place) => place)
  return <PlaceSwitch places={places} value={shownPlace(places, remembered)?.place} onValueChange={filesPlaceStore.set} />
}

function FilesBody() {
  const remembered = filesPlaceStore.use((place) => place)
  const place = placesStore.use((state) => shownPlace(state.places, remembered)?.place)
  const notice = placesStore.use((state) => placeNotice(shownPlace(state.places, remembered)))
  if (place === undefined || notice !== null) return <p className="p-4 text-muted-foreground">{notice}</p>
  return <PlaceFiles key={place} place={place} />
}

export function FilesScreen() {
  return (
    <section className="flex h-full flex-col" data-screen="files">
      <header className="flex h-10 shrink-0 items-center border-b px-4 font-medium" data-tauri-drag-region>
        Files
      </header>
      <div className="flex shrink-0 items-center px-4 pt-3">
        <FilesPlaceSwitch />
      </div>
      <FilesBody />
    </section>
  )
}
