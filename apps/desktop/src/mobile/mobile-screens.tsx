import { useEffect, useMemo, useState } from "react"

import { newAgent, newBotWorker } from "@/actions"
import { ArrowUpIcon } from "@/components/animate-ui/icons/arrow-up"
import { BellIcon } from "@/components/animate-ui/icons/bell"
import { BotIcon } from "@/components/animate-ui/icons/bot"
import { CircuitBoardIcon } from "@/components/animate-ui/icons/circuit-board"
import { CloudDownloadIcon } from "@/components/animate-ui/icons/cloud-download"
import { EyeIcon } from "@/components/animate-ui/icons/eye"
import { EyeOffIcon } from "@/components/animate-ui/icons/eye-off"
import { GaugeIcon } from "@/components/animate-ui/icons/gauge"
import { LayersIcon } from "@/components/animate-ui/icons/layers"
import { LoaderIcon } from "@/components/animate-ui/icons/loader"
import { PlusIcon } from "@/components/animate-ui/icons/plus"
import { RefreshCwIcon } from "@/components/animate-ui/icons/refresh-cw"
import { SearchIcon } from "@/components/animate-ui/icons/search"
import { SendIcon } from "@/components/animate-ui/icons/send"
import { SparklesIcon } from "@/components/animate-ui/icons/sparkles"
import { TerminalIcon } from "@/components/animate-ui/icons/terminal"
import { XIcon } from "@/components/animate-ui/icons/x"
import { PlaceSwitch } from "@/components/place-switch"
import { ConfirmDialog, type Confirmation } from "@/dialogs/confirm-dialog"
import { DirectoryField, usePlaceHome } from "@/dialogs/directory-field"
import { ProviderPicker, sessionRequest, sessionTitle, TERMINAL_NAME, useAgentProviders } from "@/dialogs/new-agent-dialog"
import { childOf, parentOf } from "@/dialogs/directory-path"
import { Button } from "@/components/ui/button"
import { Dialog, DialogClose, DialogContent, DialogTitle } from "@/components/ui/dialog"
import { Input } from "@/components/ui/input"
import { InputGroup, InputGroupAddon, InputGroupInput } from "@/components/ui/input-group"
import { FileList, opensAsFolder } from "@/files/file-list"
import { FilePreview } from "@/files/file-preview"
import { openFolderStore, selectedFileStore, showHiddenStore } from "@/files/files-state"
import { baseName, pathCrumbs } from "@/files/paths"
import { SendPathDialog } from "@/files/send-path-dialog"
import {
  copyPassword,
  copyVaultEntry,
  deleteVaultEntry,
  listEntries,
  revealPassword,
  type FileEntry,
  type PlaceId,
  type PlaceSnapshot,
  type Settings,
  type VaultEntry,
} from "@/lib/ipc"
import { useNetworkOnline } from "@/lib/network"
import { isConnected, placeText } from "@/lib/place-status"
import { report } from "@/lib/report"
import { cn } from "@/lib/utils"
import type { Icon } from "@/mods/api"
import { AgentsSection } from "@/settings/agents-section"
import { MachinesSection } from "@/settings/machines-section"
import { NotificationsSection } from "@/settings/notifications-section"
import { ProvidersSection } from "@/settings/providers-section"
import { SkillSection } from "@/settings/skill-section"
import { UpdatesSection } from "@/settings/updates-section"
import { UsageSection } from "@/settings/usage-section"
import type { SessionKind } from "@/state/new-session"
import { placesStore } from "@/state/places"
import { checkForUpdates, updatesStore } from "@/state/updates"
import { settingsSectionStore, viewStore, type SettingsSection } from "@/state/view"
import { EntryDialog } from "@/vault/entry-dialog"
import { EntryList, type EntryActions } from "@/vault/entry-list"
import { useVaultEntries } from "@/vault/use-vault-entries"

import { MobileHeader, MobileOfflineBanner } from "./mobile-header"
import { offlineBannerMessage, remotePlaces } from "./mobile-places"

function useRemotePlaces(): PlaceSnapshot[] {
  const places = placesStore.use((state) => state.places)
  return useMemo(() => remotePlaces(places), [places])
}

function useChosenRemote(remotes: readonly PlaceSnapshot[]): {
  place: PlaceId | null
  setPlace: (place: PlaceId) => void
  connected: PlaceSnapshot[]
} {
  const [chosen, setChosen] = useState<PlaceId | null>(null)
  const connected = remotes.filter(isConnected)
  const remembered = chosen !== null && remotes.some((snapshot) => snapshot.place === chosen) ? chosen : null
  const place = remembered ?? connected[0]?.place ?? remotes[0]?.place ?? null
  return { place, setPlace: setChosen, connected }
}

function RemotePlaceSwitch({
  remotes,
  place,
  onChange,
}: {
  remotes: readonly PlaceSnapshot[]
  place: PlaceId | null
  onChange: (place: PlaceId) => void
}) {
  if (remotes.length <= 1) return null
  return <PlaceSwitch places={remotes} value={place ?? undefined} onValueChange={onChange} />
}

export function MobileNewAgentDialog({
  open,
  kind = "agent",
  onOpenChange,
  worker = null,
}: {
  open: boolean
  kind?: SessionKind
  onOpenChange: (open: boolean) => void
  worker?: { place: PlaceId; bot: number } | null
}) {
  const [name, setName] = useState("")
  const [cwd, setCwd] = useState("")
  const [selectedProvider, setSelectedProvider] = useState("__custom__")
  const [line, setLine] = useState("")
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const remotes = useRemotePlaces()
  const { place: chosenPlace, setPlace } = useChosenRemote(remotes)
  const place = worker?.place ?? chosenPlace
  const home = usePlaceHome(place ?? undefined)
  const { providers, loading } = useAgentProviders(open && kind === "agent" ? (place ?? undefined) : undefined)
  const request = sessionRequest(kind, name, line)
  const ready = request !== null && place !== null && !busy

  const reset = () => {
    setName("")
    setCwd("")
    setSelectedProvider("__custom__")
    setLine("")
    setBusy(false)
    setError(null)
  }

  const submit = async () => {
    if (!ready) return
    setBusy(true)
    setError(null)
    try {
      if (worker) {
        await newBotWorker(worker.place, worker.bot, request.name, cwd === "" ? null : cwd, request.line)
      } else {
        await newAgent(place, request.name, cwd === "" ? null : cwd, request.line)
      }
      reset()
      onOpenChange(false)
      viewStore.set("terminals")
    } catch (failure) {
      setError(String(failure))
      setBusy(false)
    }
  }

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!next) reset()
        onOpenChange(next)
      }}
    >
      <DialogContent className="w-[calc(100%-2rem)] max-w-sm rounded-3xl border-white/[0.11] bg-[#111114] p-5 text-white">
        <DialogTitle className="mb-4 text-[16px] font-semibold">
          {sessionTitle(kind, worker !== null)}
          {place === null ? "" : ` on ${remotes.find((snapshot) => snapshot.place === place)?.label ?? place}`}
        </DialogTitle>
        {worker ? null : <RemotePlaceSwitch remotes={remotes} place={place} onChange={setPlace} />}
        <form
          className="flex flex-col gap-3.5"
          onSubmit={(event) => {
            event.preventDefault()
            void submit()
          }}
        >
          <label className="flex flex-col gap-1.5">
            <span className="text-[12px] text-white/60">Name</span>
            <Input
              autoFocus
              name="name"
              placeholder={kind === "terminal" ? TERMINAL_NAME : "refactor-auth"}
              value={name}
              onChange={(event) => {
                setName(event.target.value)
              }}
            />
          </label>
          <div className="flex flex-col gap-1.5">
            <span className="text-[12px] text-white/60">Directory</span>
            {place === null ? (
              <p className="text-[12px] text-white/50">No machine is connected.</p>
            ) : (
              <DirectoryField home={home} place={place} value={cwd} onValueChange={setCwd} />
            )}
          </div>
          {kind === "terminal" ? null : (
            <>
            <ProviderPicker
              darkSurface
              loading={loading}
              providers={providers}
              selectedId={selectedProvider}
              onSelectCustom={() => {
                setSelectedProvider("__custom__")
                setLine("")
              }}
              onSelectProvider={(provider) => {
                setSelectedProvider(provider.id)
                setLine(provider.defaultCommand.join(" "))
              }}
            />
            <label className="flex flex-col gap-1.5">
              <span className="text-[12px] text-white/60">Command</span>
              <Input
                name="command"
                placeholder="Login shell"
                value={line}
                onChange={(event) => {
                  const next = event.target.value
                  setLine(next)
                  const matched = providers.find((item) => item.installed && item.defaultCommand.join(" ") === next.trim())
                  setSelectedProvider(matched ? matched.id : "__custom__")
                }}
              />
            </label>
            </>
          )}
          {error ? (
            <p className="text-[12px] text-red-400" role="alert">
              {error}
            </p>
          ) : null}
          <div className="mt-1 flex justify-end gap-2">
            <DialogClose
              render={<Button className="text-white/70 hover:bg-white/10 hover:text-white" type="button" variant="ghost" />}
            >
              Cancel
            </DialogClose>
            <Button aria-busy={busy || undefined} disabled={!ready || busy} type="submit">
              {busy ? <LoaderIcon animate loop size={13} /> : null}
              {busy ? "Starting…" : kind === "terminal" ? "Start terminal" : "Start agent"}
            </Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  )
}

type Listing = { dir: string; entries: readonly FileEntry[]; error: string | null }

function RemoteFilesBrowser({ place, home }: { place: PlaceId; home: string }) {
  const dir = openFolderStore.use((state) => state[place]) ?? home
  const selection = selectedFileStore.use((state) => state[place])
  const showHidden = showHiddenStore.use((value) => value)
  const [listing, setListing] = useState<Listing | null>(null)
  const [reloadToken, setReloadToken] = useState(0)
  const [status, setStatus] = useState<string | null>(null)
  const [sendTarget, setSendTarget] = useState<string | null>(null)
  const [previewOpen, setPreviewOpen] = useState(false)

  useEffect(() => {
    let active = true
    listEntries(place, dir).then(
      (entries) => {
        if (active) setListing({ dir, entries, error: null })
      },
      (failure: unknown) => {
        if (active) setListing({ dir, entries: [], error: String(failure) })
      },
    )
    return () => {
      active = false
    }
  }, [dir, place, reloadToken])

  const shown = listing !== null && listing.dir === dir ? listing : null
  const entries = (shown?.entries ?? []).filter((entry) => showHidden || !entry.name.startsWith("."))
  const selectedName = selection !== undefined && selection.dir === dir ? selection.name : null
  const selected = entries.find((entry) => entry.name === selectedName) ?? null
  const selectedPath = selected === null ? null : childOf(dir, selected.name)
  const crumbs = pathCrumbs(dir, home)

  const openPath = (path: string) => {
    setStatus(null)
    setPreviewOpen(false)
    openFolderStore.set({ ...openFolderStore.get(), [place]: path })
  }

  const goUp = () => {
    if (dir !== "/") openPath(parentOf(dir))
  }

  const openEntry = (entry: FileEntry) => {
    const path = childOf(dir, entry.name)
    if (entry.kind === "directory") {
      openPath(path)
      return
    }
    if (opensAsFolder(entry)) {
      listEntries(place, path).then(
        () => {
          openPath(path)
        },
        (failure: unknown) => {
          setStatus(String(failure))
        },
      )
      return
    }
    selectedFileStore.set({ ...selectedFileStore.get(), [place]: { dir, name: entry.name } })
    setPreviewOpen(true)
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col bg-black" data-slot="mobile-files-browser">
      <div className="flex shrink-0 items-center gap-1.5 border-b border-white/[0.08] px-3 py-2">
        <button
          aria-label="Parent folder"
          className="flex size-8 shrink-0 items-center justify-center rounded-lg text-white/70 active:bg-white/[0.1] disabled:opacity-35"
          disabled={dir === "/"}
          type="button"
          onClick={goUp}
        >
          <ArrowUpIcon size={16} />
        </button>
        <button
          aria-label="Refresh"
          className="flex size-8 shrink-0 items-center justify-center rounded-lg text-white/70 active:bg-white/[0.1]"
          type="button"
          onClick={() => {
            setReloadToken((count) => count + 1)
          }}
        >
          <RefreshCwIcon size={15} />
        </button>
        <div className="mobile-scroll flex min-w-0 flex-1 items-center gap-1 overflow-x-auto text-[13px] text-white/65">
          {crumbs.map((crumb, index) => (
            <button
              key={crumb.path}
              className={cn(
                "shrink-0 rounded px-1 py-0.5 active:bg-white/[0.1]",
                index === crumbs.length - 1 ? "font-medium text-white" : "text-white/50",
              )}
              type="button"
              onClick={() => {
                openPath(crumb.path)
              }}
            >
              {index > 0 ? `/ ${crumb.label}` : crumb.label}
            </button>
          ))}
        </div>
        <button
          aria-label={showHidden ? "Hide hidden files" : "Show hidden files"}
          className="flex size-8 shrink-0 items-center justify-center rounded-lg text-white/70 active:bg-white/[0.1]"
          type="button"
          onClick={() => {
            showHiddenStore.set(!showHidden)
          }}
        >
          {showHidden ? <EyeOffIcon size={16} /> : <EyeIcon size={16} />}
        </button>
      </div>

      {status ? (
        <p className="shrink-0 px-3 py-1.5 text-[12px] text-red-400" role="alert">
          {status}
        </p>
      ) : null}

      <div className="min-h-0 flex-1 px-2 py-2">
        {shown?.error ? (
          <p className="p-3 text-red-400">{shown.error}</p>
        ) : shown === null || entries.length === 0 ? (
          <p className="p-3 text-white/50">{shown === null ? "Loading…" : "This folder is empty."}</p>
        ) : (
          <FileList
            dir={dir}
            dropDir={null}
            entries={entries}
            selected={selectedName}
            onOpen={openEntry}
            onSelect={(name) => {
              selectedFileStore.set({ ...selectedFileStore.get(), [place]: { dir, name } })
              const picked = entries.find((entry) => entry.name === name)
              if (picked && !opensAsFolder(picked)) setPreviewOpen(true)
            }}
            onUp={goUp}
          />
        )}
      </div>

      {selected !== null && selectedPath !== null ? (
        <div className="mobile-safe-bottom flex shrink-0 items-center justify-between gap-2 border-t border-white/[0.08] bg-[#0a0a0c] px-3 pt-2">
          <span className="min-w-0 flex-1 truncate text-[12px] text-white/70">{selected.name}</span>
          <button
            aria-label="Open terminal here"
            className="flex h-8 items-center gap-1.5 rounded-lg border border-white/[0.1] bg-white/[0.05] px-2.5 text-[12px] text-white active:bg-white/[0.14]"
            type="button"
            onClick={() => {
              const target = selected.kind === "directory" ? selectedPath : dir
              newAgent(place, baseName(target), target, "").then(
                () => {
                  viewStore.set("terminals")
                },
                (failure: unknown) => {
                  setStatus(String(failure))
                },
              )
            }}
          >
            <TerminalIcon size={13} />
            <span>Terminal</span>
          </button>
          <button
            aria-label="Send path to an agent"
            className="flex h-8 items-center gap-1.5 rounded-lg border border-white/[0.1] bg-white/[0.05] px-2.5 text-[12px] text-white active:bg-white/[0.14]"
            type="button"
            onClick={() => {
              setSendTarget(selectedPath)
            }}
          >
            <SendIcon size={13} />
            <span>Send</span>
          </button>
        </div>
      ) : null}

      {previewOpen && selected !== null && selectedPath !== null && !opensAsFolder(selected) ? (
        <div className="fixed inset-0 z-30 flex flex-col bg-black" data-slot="mobile-file-preview">
          <div className="mobile-safe-top flex shrink-0 items-center justify-between border-b border-white/[0.08] px-3 py-2.5">
            <span className="min-w-0 flex-1 truncate text-[14px] font-medium text-white">{selected.name}</span>
            <button
              aria-label="Close preview"
              className="flex size-8 items-center justify-center rounded-lg text-white/70 active:bg-white/[0.1]"
              type="button"
              onClick={() => {
                setPreviewOpen(false)
              }}
            >
              <XIcon size={17} />
            </button>
          </div>
          <div className="mobile-scroll min-h-0 flex-1 overflow-auto p-3">
            <FilePreview entry={selected} path={selectedPath} place={place} />
          </div>
        </div>
      ) : null}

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

export function MobileFilesScreen({ onOpenDrawer }: { onOpenDrawer: () => void }) {
  const online = useNetworkOnline()
  const remotes = useRemotePlaces()
  const { place, setPlace } = useChosenRemote(remotes)
  const snapshot = remotes.find((candidate) => candidate.place === place)
  const offlineMessage = offlineBannerMessage(online, place === null ? remotes : snapshot)
  const connected = online && isConnected(snapshot)
  const home = usePlaceHome(connected && place !== null ? place : undefined)

  return (
    <section className="flex min-h-0 flex-1 flex-col bg-black" data-screen="mobile-files">
      <MobileHeader subtitle={snapshot?.label ?? "Machines"} title="Files" onOpenDrawer={onOpenDrawer} />
      <MobileOfflineBanner message={offlineMessage} />
      <div className="flex shrink-0 items-center px-4 pt-3">
        <RemotePlaceSwitch remotes={remotes} place={place} onChange={setPlace} />
      </div>
      {!connected || place === null ? (
        <p className="p-4 text-white/50">
          {!online
            ? "Offline — connect to browse files."
            : snapshot
              ? `${snapshot.label} is ${placeText(snapshot)}.`
              : "Connect a machine to browse files."}
        </p>
      ) : home === null ? (
        <p className="p-4 text-white/50">Loading…</p>
      ) : (
        <RemoteFilesBrowser home={home} place={place} />
      )}
    </section>
  )
}

export function MobileVaultScreen({ onOpenDrawer }: { onOpenDrawer: () => void }) {
  const online = useNetworkOnline()
  const remotes = useRemotePlaces()
  const { place, setPlace } = useChosenRemote(remotes)
  const snapshot = remotes.find((candidate) => candidate.place === place)
  const offlineMessage = offlineBannerMessage(online, place === null ? remotes : snapshot)
  const connected = online && isConnected(snapshot)
  const { loaded, reload } = useVaultEntries(connected && place !== null ? place : undefined, connected)
  const [query, setQuery] = useState("")
  const [revealed, setRevealed] = useState<ReadonlyMap<string, string>>(new Map())
  const [notice, setNotice] = useState<{ tone: "info" | "error"; text: string } | null>(null)
  const [editor, setEditor] = useState<{ open: boolean; entry: VaultEntry | null }>({ open: false, entry: null })
  const [confirmer, setConfirmer] = useState<{ open: boolean; confirmation: Confirmation | null }>({
    open: false,
    confirmation: null,
  })

  const targets = remotes.flatMap((candidate) =>
    candidate.place !== place && isConnected(candidate) ? [{ place: candidate.place, label: candidate.label }] : [],
  )
  const entries = (loaded?.entries ?? []).filter((entry) => {
    const needle = query.trim().toLowerCase()
    return needle === "" || entry.name.toLowerCase().includes(needle)
  })

  const attempt = async (work: () => Promise<void>): Promise<boolean> => {
    try {
      await work()
      return true
    } catch (failure) {
      setNotice({ tone: "error", text: String(failure) })
      return false
    }
  }

  const copyToOther = async (name: string, target: PlaceId, replace: boolean) => {
    if (place === null) return
    const targetLabel = targets.find((candidate) => candidate.place === target)?.label ?? "the other machine"
    const outcome = await copyVaultEntry(place, target, name, replace)
    if (outcome === "exists") {
      setConfirmer({
        open: true,
        confirmation: {
          title: `Replace ${name} in ${targetLabel}?`,
          detail: `${targetLabel} already has an entry named ${name}. Its user, password and note will be replaced.`,
          action: "Replace",
          run: () => copyToOther(name, target, true),
        },
      })
      return
    }
    setNotice({ tone: "info", text: `Copied ${name} to ${targetLabel}.` })
  }

  const actions: EntryActions = {
    toggleReveal: (name) => {
      if (place === null) return
      if (revealed.has(name)) {
        const next = new Map(revealed)
        next.delete(name)
        setRevealed(next)
        return
      }
      void attempt(async () => {
        const password = await revealPassword(place, name)
        setRevealed((previous) => new Map(previous).set(name, password))
      })
    },
    copyPassword: (name) => {
      if (place === null) return Promise.resolve(false)
      return attempt(async () => {
        await copyPassword(place, name)
      })
    },
    edit: (entry) => {
      setEditor({ open: true, entry })
    },
    copyToOther: (name, target) => {
      void attempt(() => copyToOther(name, target, false))
    },
    remove: (name) => {
      if (place === null) return
      setConfirmer({
        open: true,
        confirmation: {
          title: `Delete ${name}?`,
          detail: `Remove ${name} from ${snapshot?.label ?? "this machine"}? This cannot be undone.`,
          action: "Delete",
          run: async () => {
            await deleteVaultEntry(place, name)
            setRevealed(new Map())
            reload()
          },
        },
      })
    },
  }

  return (
    <section className="flex min-h-0 flex-1 flex-col bg-black" data-screen="mobile-vault">
      <MobileHeader
        subtitle={snapshot?.label ?? "Machines"}
        title="Vault"
        trailing={
          connected ? (
            <button
              aria-label="Add vault entry"
              className="flex size-9 items-center justify-center rounded-xl text-white/75 active:bg-white/[0.1]"
              type="button"
              onClick={() => {
                setEditor({ open: true, entry: null })
              }}
            >
              <PlusIcon size={18} />
            </button>
          ) : null
        }
        onOpenDrawer={onOpenDrawer}
      />

      <MobileOfflineBanner message={offlineMessage} />

      <div className="flex shrink-0 items-center px-4 pt-3">
        <RemotePlaceSwitch remotes={remotes} place={place} onChange={setPlace} />
      </div>

      {!connected || place === null ? (
        <p className="p-4 text-white/50">
          {!online
            ? "Offline — connect to view Vault."
            : snapshot
              ? `${snapshot.label} is ${placeText(snapshot)}.`
              : "Connect a machine to view Vault."}
        </p>
      ) : (
        <div className="flex min-h-0 flex-1 flex-col gap-3 p-3.5">
          <InputGroup>
            <InputGroupAddon align="inline-start">
              <SearchIcon className="text-white/40" size={14} />
            </InputGroupAddon>
            <InputGroupInput
              aria-label="Search entries"
              placeholder="Search entries"
              value={query}
              onChange={(event) => {
                setQuery(event.target.value)
              }}
            />
          </InputGroup>

          {notice ? (
            <p className={cn("text-[12px] break-words", notice.tone === "error" ? "text-red-400" : "text-white/60")} role="status">
              {notice.text}
            </p>
          ) : null}

          <div className="min-h-0 flex-1">
            {loaded === null ? (
              <p className="p-2 text-white/50">Loading…</p>
            ) : loaded.error ? (
              <p className="p-2 text-red-400">{loaded.error}</p>
            ) : entries.length === 0 ? (
              <p className="p-2 text-white/50">{query.trim() === "" ? "No entries in Vault." : "No matching entries."}</p>
            ) : (
              <EntryList actions={actions} entries={entries} revealed={revealed} targets={targets} />
            )}
          </div>
        </div>
      )}

      {place !== null ? (
        <EntryDialog
          editing={editor.entry}
          initialName=""
          open={editor.open}
          place={place}
          placeLabel={snapshot?.label ?? place}
          onOpenChange={(open) => {
            setEditor((previous) => ({ ...previous, open }))
          }}
          onSaved={() => {
            setRevealed(new Map())
            reload()
          }}
        />
      ) : null}

      <ConfirmDialog
        confirmation={confirmer.confirmation}
        open={confirmer.open}
        onOpenChange={(open) => {
          setConfirmer((previous) => ({ ...previous, open }))
        }}
      />
    </section>
  )
}

type MobileSettingsTab = "machines" | "skill" | "agents" | "providers" | "notifications" | "updates" | "usage"

const SETTINGS_TABS: readonly { id: MobileSettingsTab; label: string; icon: Icon }[] = [
  { id: "machines", label: "Machines", icon: CircuitBoardIcon },
  { id: "skill", label: "Skill", icon: SparklesIcon },
  { id: "agents", label: "Agents", icon: BotIcon },
  { id: "providers", label: "Providers", icon: LayersIcon },
  { id: "notifications", label: "Alerts", icon: BellIcon },
  { id: "updates", label: "Updates", icon: CloudDownloadIcon },
  { id: "usage", label: "Usage", icon: GaugeIcon },
]

function mobileTabForSection(section: SettingsSection): MobileSettingsTab {
  switch (section) {
    case "agents":
    case "providers":
    case "notifications":
    case "updates":
    case "usage":
      return section
    default:
      return "machines"
  }
}

export function MobileSettingsScreen({
  settings,
  places,
  onSaved,
  onOpenDrawer,
}: {
  settings: Settings | null
  places: readonly PlaceSnapshot[]
  onSaved: () => void
  onOpenDrawer: () => void
}) {
  const section = settingsSectionStore.use((current) => current)
  const [showSkill, setShowSkill] = useState(false)
  const tab: MobileSettingsTab = showSkill && section === "skill" ? "skill" : mobileTabForSection(section)
  const remotes = places
  const connectedCount = remotes.filter(isConnected).length
  const subtitle =
    remotes.length === 0 ? "No machines" : `${String(connectedCount)} of ${String(remotes.length)} connected`

  return (
    <section className="flex min-h-0 flex-1 flex-col bg-black" data-screen="mobile-settings">
      <MobileHeader subtitle={subtitle} title="Settings" onOpenDrawer={onOpenDrawer} />

      <div className="mobile-scroll flex shrink-0 items-center gap-1.5 overflow-x-auto border-b border-white/[0.08] px-3 py-2.5">
        {SETTINGS_TABS.map(({ id, label, icon: Icon }) => {
          const active = tab === id
          return (
            <button
              key={id}
              className={cn(
                "flex shrink-0 items-center gap-1.5 rounded-full border px-3 py-1.5 text-[12px] font-medium transition-colors",
                active
                  ? "border-white/[0.2] bg-white/[0.12] text-white"
                  : "border-white/[0.08] bg-white/[0.03] text-white/55 active:bg-white/[0.08]",
              )}
              data-mobile-settings-tab={id}
              type="button"
              onClick={() => {
                setShowSkill(id === "skill")
                settingsSectionStore.set(id)
                if (id === "updates" && updatesStore.get().check === null) {
                  checkForUpdates().catch(report)
                }
              }}
            >
              <Icon size={13} />
              <span>{label}</span>
            </button>
          )
        })}
      </div>

      {tab === "machines" ? (
        <div className="mobile-scroll mobile-safe-bottom min-h-0 flex-1 overflow-y-auto px-4 py-4">
          {settings === null ? <p className="text-white/50">Loading…</p> : <MachinesSection settings={settings} onSaved={onSaved} />}
        </div>
      ) : (
        <div className="mobile-scroll mobile-safe-bottom min-h-0 flex-1 overflow-y-auto px-4 py-4">
          {settings === null ? (
            <p className="text-white/50">Loading…</p>
          ) : tab === "skill" ? (
            <SkillSection settings={settings} onSaved={onSaved} />
          ) : tab === "agents" ? (
            <AgentsSection />
          ) : tab === "providers" ? (
            <ProvidersSection />
          ) : tab === "notifications" ? (
            <NotificationsSection />
          ) : tab === "updates" ? (
            <UpdatesSection hideAppUpdate settings={settings} />
          ) : (
            <UsageSection />
          )}
        </div>
      )}
    </section>
  )
}
