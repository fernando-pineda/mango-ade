import { useEffect, useMemo, useRef, useState, type MouseEvent, type ReactNode } from "react"
import { Alert, Breadcrumb, Button, Chip, Dialog, Divider, Drawer, EmptyState, IconButton, Input, Spinner, Stack, Text } from "rift-ds"

import { newAgent, newBotWorker } from "@/actions"
import { useNetworkOnline } from "@/bots/background-sync"
import { PlaceSwitch } from "@/components/place-switch"
import { ConfirmDialog, type Confirmation } from "@/dialogs/confirm-dialog"
import { DirectoryField, usePlaceHome } from "@/dialogs/directory-field"
import { ProviderPicker, useAgentProviders } from "@/dialogs/new-agent-dialog"
import { childOf, parentOf } from "@/dialogs/directory-path"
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
import { useFieldId } from "@/lib/field-id"
import { isConnected, placeText } from "@/lib/place-status"
import { report } from "@/lib/report"
import { AgentsSection } from "@/settings/agents-section"
import { MachinesSection } from "@/settings/machines-section"
import { NotificationsSection } from "@/settings/notifications-section"
import { ProvidersSection } from "@/settings/providers-section"
import { SkillSection } from "@/settings/skill-section"
import { UpdatesSection } from "@/settings/updates-section"
import { UsageSection } from "@/settings/usage-section"
import { VoiceSection } from "@/settings/voice-section"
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
  onOpenChange,
  worker = null,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  worker?: { place: PlaceId; bot: number } | null
}) {
  const [name, setName] = useState("")
  const [cwd, setCwd] = useState("")
  const [selectedProvider, setSelectedProvider] = useState("__custom__")
  const [line, setLine] = useState("")
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const nameRef = useRef<HTMLInputElement>(null)
  const fieldId = useFieldId()
  const remotes = useRemotePlaces()
  const { place: chosenPlace, setPlace } = useChosenRemote(remotes)
  const place = worker?.place ?? chosenPlace
  const home = usePlaceHome(place ?? undefined)
  const { providers, loading } = useAgentProviders(open ? (place ?? undefined) : undefined)
  const ready = name.trim() !== "" && place !== null && !busy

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
        await newBotWorker(worker.place, worker.bot, name.trim(), cwd === "" ? null : cwd, line)
      } else {
        await newAgent(place, name.trim(), cwd === "" ? null : cwd, line)
      }
      reset()
      onOpenChange(false)
      viewStore.set("terminals")
    } catch (failure) {
      setError(String(failure))
      setBusy(false)
    }
  }

  const close = () => {
    reset()
    onOpenChange(false)
  }

  return (
    <Dialog
      initialFocus={nameRef}
      open={open}
      size="sm"
      title={`${worker ? "New worker" : "New agent"}${place === null ? "" : ` on ${remotes.find((snapshot) => snapshot.place === place)?.label ?? place}`}`}
      onOpenChange={(next) => {
        if (!next) reset()
        onOpenChange(next)
      }}
    >
      <Stack gap="400">
        {worker ? null : <RemotePlaceSwitch remotes={remotes} place={place} onChange={setPlace} />}
        <form
          className="flex flex-col gap-4"
          onSubmit={(event) => {
            event.preventDefault()
            void submit()
          }}
        >
          <Input
            ref={nameRef}
            id={fieldId("name")}
            label="Name"
            name="name"
            placeholder="refactor-auth"
            value={name}
            onChange={(event) => {
              setName(event.target.value)
            }}
          />
          <div className="flex flex-col gap-1.5">
            <Text as="span" tier="paragraph-sm" tone="neutral">
              Directory
            </Text>
            {place === null ? (
              <Text tier="paragraph-sm" tone="neutral">
                No machine is connected.
              </Text>
            ) : (
              <DirectoryField home={home} place={place} value={cwd} onValueChange={setCwd} />
            )}
          </div>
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
          <Input
            id={fieldId("command")}
            label="Command"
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
          {error ? (
            <Text className="break-words" role="alert" tier="paragraph-sm" tone="error">
              {error}
            </Text>
          ) : null}
          <div className="flex justify-end gap-2">
            <Button label="Cancel" variant="tertiary" onClick={close} />
            <Button disabled={!ready} label={busy ? "Starting…" : "Start agent"} loading={busy} type="submit" />
          </div>
        </form>
      </Stack>
    </Dialog>
  )
}

type Listing = { dir: string; entries: readonly FileEntry[]; error: string | null }

function CrumbButton({ href, className, children }: { href: string; className?: string; children?: ReactNode }) {
  return (
    <button className={className} data-path={href} type="button">
      {children}
    </button>
  )
}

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
    <div className="flex min-h-0 flex-1 flex-col" data-slot="mobile-files-browser">
      <div className="flex shrink-0 items-center gap-1 px-3 py-2">
        <IconButton
          className="shrink-0"
          disabled={dir === "/"}
          icon="arrow_upward"
          label="Parent folder"
          size="compact"
          tooltip={false}
          variant="tertiary"
          onClick={goUp}
        />
        <IconButton
          className="shrink-0"
          icon="refresh"
          label="Refresh"
          size="compact"
          tooltip={false}
          variant="tertiary"
          onClick={() => {
            setReloadToken((count) => count + 1)
          }}
        />
        <Breadcrumb
          className="mobile-scroll min-w-0 flex-1 overflow-x-auto [&_ol]:flex-nowrap [&_li]:shrink-0"
          items={crumbs.map((crumb) => ({ label: crumb.label, href: crumb.path }))}
          linkComponent={CrumbButton}
          onClick={(event: MouseEvent) => {
            const path = event.target instanceof Element ? event.target.closest("[data-path]")?.getAttribute("data-path") : null
            if (path) openPath(path)
          }}
        />
        <IconButton
          className="shrink-0"
          icon={showHidden ? "visibility_off" : "visibility"}
          label={showHidden ? "Hide hidden files" : "Show hidden files"}
          size="compact"
          tooltip={false}
          variant="tertiary"
          onClick={() => {
            showHiddenStore.set(!showHidden)
          }}
        />
      </div>
      <Divider />

      {status ? (
        <Text className="shrink-0 px-3 py-1.5 break-words" role="alert" tier="paragraph-sm" tone="error">
          {status}
        </Text>
      ) : null}

      <div className="min-h-0 flex-1 px-2 py-2">
        {shown?.error ? (
          <Text className="p-3" tone="error">
            {shown.error}
          </Text>
        ) : shown === null || entries.length === 0 ? (
          <Text className="p-3" tone="neutral">
            {shown === null ? "Loading…" : "This folder is empty."}
          </Text>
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
        <>
          <Divider />
          <div className="mobile-safe-bottom flex shrink-0 items-center justify-between gap-2 px-3 pt-2">
            <Text truncate className="min-w-0 flex-1" tier="paragraph-sm" tone="neutral">
              {selected.name}
            </Text>
            <Button
              aria-label="Open terminal here"
              iconLeft="terminal"
              label="Terminal"
              size="compact"
              variant="secondary"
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
            />
            <Button
              aria-label="Send path to an agent"
              iconLeft="send"
              label="Send"
              size="compact"
              variant="secondary"
              onClick={() => {
                setSendTarget(selectedPath)
              }}
            />
          </div>
        </>
      ) : null}

      <Drawer
        closeLabel="Close preview"
        data-slot="mobile-file-preview"
        open={previewOpen && selected !== null && selectedPath !== null && !opensAsFolder(selected)}
        side="bottom"
        size="lg"
        title={selected?.name ?? ""}
        onOpenChange={setPreviewOpen}
      >
        {previewOpen && selected !== null && selectedPath !== null && !opensAsFolder(selected) ? (
          <FilePreview entry={selected} path={selectedPath} place={place} />
        ) : null}
      </Drawer>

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
    <section className="flex min-h-0 flex-1 flex-col" data-screen="mobile-files">
      <MobileHeader subtitle={snapshot?.label ?? "Machines"} title="Files" onOpenDrawer={onOpenDrawer} />
      <MobileOfflineBanner message={offlineMessage} />
      <div className="flex shrink-0 items-center px-4 pt-3">
        <RemotePlaceSwitch remotes={remotes} place={place} onChange={setPlace} />
      </div>
      {!connected || place === null ? (
        <Text className="p-4" tone="neutral">
          {!online
            ? "Offline — connect to browse files."
            : snapshot
              ? `${snapshot.label} is ${placeText(snapshot)}.`
              : "Connect a machine to browse files."}
        </Text>
      ) : home === null ? (
        <Text className="p-4" tone="neutral">
          Loading…
        </Text>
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
    <section className="flex min-h-0 flex-1 flex-col" data-screen="mobile-vault">
      <MobileHeader
        subtitle={snapshot?.label ?? "Machines"}
        title="Vault"
        trailing={
          connected ? (
            <IconButton
              icon="add"
              label="Add vault entry"
              tooltip={false}
              variant="tertiary"
              onClick={() => {
                setEditor({ open: true, entry: null })
              }}
            />
          ) : null
        }
        onOpenDrawer={onOpenDrawer}
      />

      <MobileOfflineBanner message={offlineMessage} />

      <div className="flex shrink-0 items-center px-4 pt-3">
        <RemotePlaceSwitch remotes={remotes} place={place} onChange={setPlace} />
      </div>

      {!connected || place === null ? (
        <Text className="p-4" tone="neutral">
          {!online
            ? "Offline — connect to view Vault."
            : snapshot
              ? `${snapshot.label} is ${placeText(snapshot)}.`
              : "Connect a machine to view Vault."}
        </Text>
      ) : (
        <div className="flex min-h-0 flex-1 flex-col gap-3 p-3.5">
          <Input
            aria-label="Search entries"
            iconLeft="search"
            placeholder="Search entries"
            value={query}
            onChange={(event) => {
              setQuery(event.target.value)
            }}
          />

          {notice ? (
            <Text className="break-words" role="status" tier="paragraph-sm" tone={notice.tone === "error" ? "error" : "neutral"}>
              {notice.text}
            </Text>
          ) : null}

          <div className="min-h-0 flex-1">
            {loaded === null ? (
              <div className="flex items-center gap-2 p-2">
                <Spinner size="sm" tone="neutral" />
                <Text tone="neutral">Loading…</Text>
              </div>
            ) : loaded.error ? (
              <Alert className="break-words" description={loaded.error} size="compact" variant="error" />
            ) : entries.length === 0 ? (
              <EmptyState
                icon={query.trim() === "" ? "key" : "search"}
                size="compact"
                title={query.trim() === "" ? "No entries in Vault." : "No matching entries."}
              />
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

type MobileSettingsTab = "machines" | "skill" | "agents" | "providers" | "voice" | "notifications" | "updates" | "usage"

const SETTINGS_TABS: readonly { id: MobileSettingsTab; label: string; icon: string }[] = [
  { id: "machines", label: "Machines", icon: "developer_board" },
  { id: "skill", label: "Skill", icon: "auto_awesome" },
  { id: "agents", label: "Agents", icon: "smart_toy" },
  { id: "providers", label: "Providers", icon: "layers" },
  { id: "voice", label: "Voice", icon: "call" },
  { id: "notifications", label: "Alerts", icon: "notifications" },
  { id: "updates", label: "Updates", icon: "cloud_download" },
  { id: "usage", label: "Usage", icon: "speed" },
]

function mobileTabForSection(section: SettingsSection): MobileSettingsTab {
  switch (section) {
    case "agents":
    case "providers":
    case "voice":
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
    <section className="flex min-h-0 flex-1 flex-col" data-screen="mobile-settings">
      <MobileHeader subtitle={subtitle} title="Settings" onOpenDrawer={onOpenDrawer} />

      <div className="mobile-scroll flex shrink-0 items-center gap-1.5 overflow-x-auto px-3 py-2.5">
        {SETTINGS_TABS.map(({ id, label, icon }) => (
          <Chip
            key={id}
            aria-pressed={tab === id}
            className="shrink-0"
            data-mobile-settings-tab={id}
            icon={icon}
            label={label}
            selected={tab === id}
            tone="neutral"
            onClick={() => {
              setShowSkill(id === "skill")
              settingsSectionStore.set(id)
              if (id === "updates" && updatesStore.get().check === null) {
                checkForUpdates().catch(report)
              }
            }}
          />
        ))}
      </div>
      <Divider />

      {tab === "machines" ? (
        <div className="mobile-scroll mobile-safe-bottom min-h-0 flex-1 overflow-y-auto px-4 py-4">
          {settings === null ? <Text tone="neutral">Loading…</Text> : <MachinesSection settings={settings} onSaved={onSaved} />}
        </div>
      ) : (
        <div className="mobile-scroll mobile-safe-bottom min-h-0 flex-1 overflow-y-auto px-4 py-4">
          {settings === null ? (
            <Text tone="neutral">Loading…</Text>
          ) : tab === "skill" ? (
            <SkillSection settings={settings} onSaved={onSaved} />
          ) : tab === "agents" ? (
            <AgentsSection />
          ) : tab === "providers" ? (
            <ProvidersSection />
          ) : tab === "voice" ? (
            <VoiceSection />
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
