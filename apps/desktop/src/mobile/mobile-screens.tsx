import { RiAddLine, RiCpuLine, RiDashboard3Line, RiDownloadCloud2Line, RiLayoutMasonryLine, RiNotification3Line, RiPaletteLine, RiSearchLine, RiSparkling2Line, RiStackLine, RiVoiceprintLine } from "@remixicon/react"
import { useMemo, useState } from "react"

import { newBotWorker, newTerminal } from "@/actions"
import { PlaceSwitch } from "@/components/place-switch"
import { ConfirmDialog, type Confirmation } from "@/dialogs/confirm-dialog"
import { DirectoryField, usePlaceHome } from "@/dialogs/directory-field"
import { ProviderPicker, sessionRequest, sessionTitle, TERMINAL_NAME, useAgentProviders } from "@/dialogs/new-session-dialog"
import { Button } from "@/components/base/buttons/button"
import { PendingGlyph } from "@/components/pending-glyph"
import { Input } from "@/components/base/input/input"
import { Modal, ModalBody, ModalFooter, ModalHeader } from "@/components/base/modal/modal"
import {
  copyPassword,
  copyVaultEntry,
  deleteVaultEntry,
  revealPassword,
  type PlaceId,
  type PlaceSnapshot,
  type Settings,
  type VaultEntry,
} from "@/lib/ipc"
import { useNetworkOnline } from "@/lib/network"
import { isConnected, placeText } from "@/lib/place-status"
import { report } from "@/lib/report"
import { cx } from "@/utils/cx"
import type { Icon } from "@/mods/api"
import { AppearanceSection } from "@/settings/appearance-section"
import { GenerativeUiSection } from "@/settings/generative-ui-section"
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

export function MobileNewSessionDialog({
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
  const remotes = useRemotePlaces()
  const { place: chosenPlace, setPlace } = useChosenRemote(remotes)
  const place = worker?.place ?? chosenPlace
  const home = usePlaceHome(place ?? undefined)
  const { providers, loading } = useAgentProviders(open && worker !== null ? (place ?? undefined) : undefined)
  const request = sessionRequest(worker !== null, name, line)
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
        await newTerminal(place, request.name, cwd === "" ? null : cwd, request.line)
      }
      reset()
      onOpenChange(false)
      viewStore.set("terminals")
    } catch (failure) {
      setError(String(failure))
      setBusy(false)
    }
  }

  const close = (next: boolean) => {
    if (!next) reset()
    onOpenChange(next)
  }

  return (
    <Modal isOpen={open} size="sm" onOpenChange={close}>
      <ModalHeader
        title={`${sessionTitle(worker !== null)}${place === null ? "" : ` on ${remotes.find((snapshot) => snapshot.place === place)?.label ?? place}`}`}
      >
        {worker ? null : (
          <div className="mt-2">
            <RemotePlaceSwitch remotes={remotes} place={place} onChange={setPlace} />
          </div>
        )}
      </ModalHeader>
      <form
        className="flex min-h-0 flex-col"
        onSubmit={(event) => {
          event.preventDefault()
          void submit()
        }}
      >
        <ModalBody className="flex flex-col gap-3.5">
          <Input
            autoFocus
            label="Name"
            name="name"
            placeholder={worker ? "refactor-auth" : TERMINAL_NAME}
            value={name}
            onChange={setName}
          />
          <div className="flex flex-col gap-1.5">
            <span className="text-body-medium text-text-primary">Directory</span>
            {place === null ? (
              <p className="text-body-2-regular text-text-tertiary">No machine is connected.</p>
            ) : (
              <DirectoryField home={home} place={place} value={cwd} onValueChange={setCwd} />
            )}
          </div>
          {worker === null ? null : (
            <>
              <ProviderPicker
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
                label="Command"
                name="command"
                placeholder="Login shell"
                value={line}
                onChange={(next) => {
                  setLine(next)
                  const matched = providers.find((item) => item.installed && item.defaultCommand.join(" ") === next.trim())
                  setSelectedProvider(matched ? matched.id : "__custom__")
                }}
              />
            </>
          )}
          {error ? (
            <p className="text-body-2-regular text-text-destructive" role="alert">
              {error}
            </p>
          ) : null}
        </ModalBody>
        <ModalFooter>
          <Button
            variant="secondary"
            onClick={() => {
              close(false)
            }}
          >
            Cancel
          </Button>
          <Button aria-busy={busy || undefined} disabled={!ready || busy} leadingIcon={busy ? PendingGlyph : undefined} type="submit">
            {busy ? "Starting…" : worker ? "Start worker" : "Start terminal"}
          </Button>
        </ModalFooter>
      </form>
    </Modal>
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
    <section className="flex min-h-0 flex-1 flex-col bg-background-full" data-screen="mobile-vault">
      <MobileHeader
        subtitle={snapshot?.label ?? "Machines"}
        title="Vault"
        trailing={
          connected ? (
            <button
              aria-label="Add vault entry"
              className="flex size-9 items-center justify-center rounded-xl text-foreground-icon-secondary active:bg-background-tertiary-default"
              type="button"
              onClick={() => {
                setEditor({ open: true, entry: null })
              }}
            >
              <RiAddLine size={18} />
            </button>
          ) : null
        }
        onOpenDrawer={onOpenDrawer}
      />

      <MobileOfflineBanner message={offlineMessage} />

      <div className="flex shrink-0 items-center px-4 pt-3 tablet:px-[max(1rem,calc((100%-48rem)/2))]">
        <RemotePlaceSwitch remotes={remotes} place={place} onChange={setPlace} />
      </div>

      {!connected || place === null ? (
        <p className="p-4 text-body-regular text-text-tertiary">
          {!online
            ? "Offline. Connect to view Vault."
            : snapshot
              ? `${snapshot.label} is ${placeText(snapshot)}.`
              : "Connect a machine to view Vault."}
        </p>
      ) : (
        <div className="flex min-h-0 flex-1 flex-col gap-3 p-3.5 tablet:px-[max(1rem,calc((100%-48rem)/2))]">
          <Input aria-label="Search entries" leadingIcon={RiSearchLine} placeholder="Search entries" value={query} onChange={setQuery} />

          {notice ? (
            <p className={cx("text-body-2-regular break-words", notice.tone === "error" ? "text-text-destructive" : "text-text-secondary")} role="status">
              {notice.text}
            </p>
          ) : null}

          <div className="min-h-0 flex-1">
            {loaded === null ? (
              <p className="p-2 text-text-tertiary">Loading…</p>
            ) : loaded.error ? (
              <p className="p-2 text-text-destructive">{loaded.error}</p>
            ) : entries.length === 0 ? (
              <p className="p-2 text-text-tertiary">{query.trim() === "" ? "No entries in Vault." : "No matching entries."}</p>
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

type MobileSettingsTab = "machines" | "skill" | "generative-ui" | "appearance" | "providers" | "voice" | "notifications" | "updates" | "usage"

const SETTINGS_TABS: readonly { id: MobileSettingsTab; label: string; icon: Icon }[] = [
  { id: "machines", label: "Machines", icon: RiCpuLine },
  { id: "skill", label: "Skill", icon: RiSparkling2Line },
  { id: "generative-ui", label: "Generative UI", icon: RiLayoutMasonryLine },
  { id: "appearance", label: "Appearance", icon: RiPaletteLine },
  { id: "providers", label: "Providers", icon: RiStackLine },
  { id: "voice", label: "Voice", icon: RiVoiceprintLine },
  { id: "notifications", label: "Alerts", icon: RiNotification3Line },
  { id: "updates", label: "Updates", icon: RiDownloadCloud2Line },
  { id: "usage", label: "Usage", icon: RiDashboard3Line },
]

function mobileTabForSection(section: SettingsSection): MobileSettingsTab {
  switch (section) {
    case "appearance":
    case "generative-ui":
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
    <section className="flex min-h-0 flex-1 flex-col bg-background-full" data-screen="mobile-settings">
      <MobileHeader subtitle={subtitle} title="Settings" onOpenDrawer={onOpenDrawer} />

      <div className="mobile-scroll flex shrink-0 items-center gap-1.5 overflow-x-auto border-b border-separator-border px-3 py-2.5">
        {SETTINGS_TABS.map(({ id, label, icon: Icon }) => {
          const active = tab === id
          return (
            <button
              key={id}
              className={cx(
                "flex shrink-0 items-center gap-1.5 rounded-full border px-3 py-1.5 text-body-2-medium transition-colors",
                active
                  ? "border-border-button-hover bg-background-tertiary-default text-text-primary"
                  : "border-separator-border bg-background-secondary-default text-text-secondary active:bg-background-tertiary-default",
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
        <div className="mobile-scroll mobile-safe-bottom min-h-0 flex-1 overflow-y-auto px-4 py-4 tablet:px-[max(1rem,calc((100%-48rem)/2))]">
          {settings === null ? <p className="text-text-tertiary">Loading…</p> : <MachinesSection settings={settings} onSaved={onSaved} />}
        </div>
      ) : (
        <div className="mobile-scroll mobile-safe-bottom min-h-0 flex-1 overflow-y-auto px-4 py-4 tablet:px-[max(1rem,calc((100%-48rem)/2))]">
          {settings === null ? (
            <p className="text-text-tertiary">Loading…</p>
          ) : tab === "skill" ? (
            <SkillSection settings={settings} onSaved={onSaved} />
          ) : tab === "generative-ui" ? (
            <GenerativeUiSection />
          ) : tab === "appearance" ? (
            <AppearanceSection />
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
