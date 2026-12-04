import { useEffect, useState, type MouseEvent, type ReactNode } from "react"
import { Breadcrumb, ContextMenu, Heading, IconButton, Text, type DropdownMenuEntry } from "rift-ds"

import { newAgent } from "@/actions"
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
import "./files.css"
import { TransfersPanel } from "./transfers-panel"
import { useFileDrop } from "./use-file-drop"
import { useTransfers } from "./use-transfers"

type Listing = { dir: string; entries: readonly FileEntry[]; error: string | null }

const ACTION_LABELS: Record<FileAction["action"], string> = {
  download: "Download to Downloads",
  terminal: "Open terminal here",
  send: "Send path to an agent",
}

const ACTION_ICONS: Record<FileAction["action"], string> = {
  download: "download",
  terminal: "terminal",
  send: "send",
}

function CrumbButton({ href, className, children }: { href: string; className?: string; children?: ReactNode }) {
  return (
    <button className={className} data-path={href} type="button">
      {children}
    </button>
  )
}

function PathBar({ dir, home, onOpen }: { dir: string; home: string; onOpen: (path: string) => void }) {
  const crumbs = pathCrumbs(dir, home)
  const onClick = (event: MouseEvent) => {
    const path = event.target instanceof Element ? event.target.closest("[data-path]")?.getAttribute("data-path") : null
    if (path) onOpen(path)
  }
  return (
    <Breadcrumb
      className="files-path-bar"
      items={crumbs.map((crumb) => ({ label: crumb.label, href: crumb.path }))}
      linkComponent={CrumbButton}
      onClick={onClick}
    />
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
  const menuItems: DropdownMenuEntry[] = [
    ...(selected !== null && opensAsFolder(selected)
      ? [
          {
            label: "Open",
            icon: "folder_open",
            onClick: () => {
              openEntry(selected)
            },
          },
        ]
      : []),
    ...actions.map(({ action, enabled }) => ({
      label: ACTION_LABELS[action],
      icon: ACTION_ICONS[action],
      disabled: !enabled,
      onClick: () => {
        run(action)
      },
    })),
  ]

  return (
    <div className="files-browser" data-slot="files-browser">
      <div className="files-toolbar">
        <IconButton
          className="files-toolbar-button"
          disabled={dir === "/"}
          icon="arrow_upward"
          label="Parent folder"
          size="compact"
          variant="tertiary"
          onClick={goUp}
        />
        <IconButton className="files-toolbar-button" icon="refresh" label="Refresh" size="compact" variant="tertiary" onClick={refresh} />
        <PathBar dir={dir} home={home} onOpen={openPath} />
        <IconButton
          className="files-toolbar-button"
          icon={showHidden ? "visibility_off" : "visibility"}
          label={showHidden ? "Hide hidden files" : "Show hidden files"}
          size="compact"
          variant="tertiary"
          onClick={() => {
            showHiddenStore.set(!showHidden)
          }}
        />
        {actions.map(({ action, enabled }) => (
          <IconButton
            key={action}
            className="files-toolbar-button"
            disabled={!enabled}
            icon={ACTION_ICONS[action]}
            label={ACTION_LABELS[action]}
            size="compact"
            variant="tertiary"
            onClick={() => {
              run(action)
            }}
          />
        ))}
      </div>
      {status !== null ? (
        <Text truncate className="files-status" role="alert" tier="paragraph-sm" tone="error">
          {status}
        </Text>
      ) : null}
      <div className="files-split">
        <ContextMenu aria-label="File actions" className="files-list-pane" items={menuItems} size="compact">
          {shown?.error ? (
            <Text className="files-pane-message" tone="error">
              {shown.error}
            </Text>
          ) : shown === null || entries.length === 0 ? (
            <Text className="files-pane-message" tone="neutral">
              {shown === null ? "Loading…" : "This folder is empty."}
            </Text>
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
  if (home === null)
    return (
      <Text className="files-notice" tone="neutral">
        Loading…
      </Text>
    )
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
  if (place === undefined || notice !== null)
    return (
      <Text className="files-notice" tone="neutral">
        {notice}
      </Text>
    )
  return <PlaceFiles key={place} place={place} />
}

export function FilesScreen() {
  return (
    <section className="files-screen" data-screen="files">
      <header className="files-header" data-tauri-drag-region>
        <Heading level={1} tier="heading-3">
          Files
        </Heading>
      </header>
      <div className="files-place-bar">
        <FilesPlaceSwitch />
      </div>
      <FilesBody />
    </section>
  )
}
