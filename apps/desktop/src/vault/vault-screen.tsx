import { RiAddLine, RiSearchLine } from "@remixicon/react"
import { useEffect, useState } from "react"
import { AnimatePresence, motion } from "motion/react"

import { PlaceSwitch } from "@/components/place-switch"
import { Button } from "@/components/base/buttons/button"
import { Input } from "@/components/base/input/input"
import { WorkspaceHeader } from "@/shell/workspace-header"
import { ConfirmDialog, type Confirmation } from "@/dialogs/confirm-dialog"
import {
  copyPassword,
  copyVaultEntry,
  deleteVaultEntry,
  revealPassword,
  type PlaceId,
  type VaultEntry,
} from "@/lib/ipc"
import { isConnected } from "@/lib/place-status"
import { placesStore } from "@/state/places"
import { vaultRequestStore } from "@/state/view"

import { EntryDialog } from "./entry-dialog"
import { EntryList, type CopyTarget, type EntryActions } from "./entry-list"
import { useVaultEntries, type LoadedEntries } from "./use-vault-entries"

type Notice = { tone: "info" | "error"; text: string }
type Revealed = { place: PlaceId | undefined; values: ReadonlyMap<string, string> }

const NOTHING_REVEALED: Revealed = { place: undefined, values: new Map() }

function matching(entries: readonly VaultEntry[], query: string): readonly VaultEntry[] {
  const needle = query.trim().toLowerCase()
  if (needle === "") return entries
  return entries.filter((entry) => entry.name.toLowerCase().includes(needle))
}

export function VaultScreen() {
  const places = placesStore.use((state) => state.places)
  const [request] = useState(() => vaultRequestStore.get())
  useEffect(() => {
    vaultRequestStore.set(null)
  }, [])
  const [chosen, setChosen] = useState<PlaceId | undefined>(request?.place)
  const firstConnected = places.find(isConnected)
  if (chosen === undefined && firstConnected !== undefined) setChosen(firstConnected.place)
  const current = places.find((snapshot) => snapshot.place === chosen) ?? places[0]
  const place = current?.place
  const connected = isConnected(current)
  const otherTargets: CopyTarget[] = places.flatMap((snapshot) =>
    snapshot.place !== place && isConnected(snapshot) ? [{ place: snapshot.place, label: snapshot.label }] : [],
  )
  const { loaded, reload } = useVaultEntries(place, connected)
  const [query, setQuery] = useState("")
  const [revealed, setRevealed] = useState<Revealed>(NOTHING_REVEALED)
  const [notice, setNotice] = useState<Notice | null>(null)
  const [editor, setEditor] = useState<{ open: boolean; entry: VaultEntry | null; name: string }>({
    open: request !== null,
    entry: null,
    name: request?.name ?? "",
  })
  const [confirmer, setConfirmer] = useState<{ open: boolean; confirmation: Confirmation | null }>({
    open: false,
    confirmation: null,
  })
  if (!connected && revealed !== NOTHING_REVEALED) setRevealed(NOTHING_REVEALED)
  const shown = revealed.place === place ? revealed.values : NOTHING_REVEALED.values

  const attempt = async (work: () => Promise<void>): Promise<boolean> => {
    try {
      await work()
      return true
    } catch (failure) {
      setNotice({ tone: "error", text: String(failure) })
      return false
    }
  }

  const refresh = () => {
    setRevealed(NOTHING_REVEALED)
    reload()
  }

  const confirm = (confirmation: Confirmation) => {
    setConfirmer({ open: true, confirmation })
  }

  if (place === undefined || current === undefined) {
    return (
      <VaultFrame>
        <p className="px-4 py-3 text-text-secondary">No place configured.</p>
      </VaultFrame>
    )
  }

  const copyToOther = async (name: string, target: PlaceId, replace: boolean) => {
    const targetLabel = otherTargets.find((candidate) => candidate.place === target)?.label ?? "the other place"
    const outcome = await copyVaultEntry(place, target, name, replace)
    if (outcome === "exists") {
      confirm({
        title: `Replace ${name} in ${targetLabel}?`,
        detail: `${targetLabel} already has an entry named ${name}. Its user, password and note will be replaced.`,
        action: "Replace",
        run: () => copyToOther(name, target, true),
      })
      return
    }
    setNotice({ tone: "info", text: `Copied ${name} to ${targetLabel}.` })
  }

  const actions: EntryActions = {
    toggleReveal: (name) => {
      if (shown.has(name)) {
        const values = new Map(shown)
        values.delete(name)
        setRevealed({ place, values })
        return
      }
      void attempt(async () => {
        const password = await revealPassword(place, name)
        setRevealed((previous) => ({
          place,
          values: new Map(previous.place === place ? previous.values : []).set(name, password),
        }))
      })
    },
    copyPassword: (name) =>
      attempt(async () => {
        await copyPassword(place, name)
        setNotice({ tone: "info", text: `Password of ${name} copied.` })
      }),
    edit: (entry) => {
      setEditor({ open: true, entry, name: "" })
    },
    copyToOther: (name, target) => {
      void attempt(() => copyToOther(name, target, false))
    },
    remove: (name) => {
      confirm({
        title: `Delete ${name}?`,
        detail: `The entry is removed from ${current.label}. This cannot be undone.`,
        action: "Delete",
        run: async () => {
          await deleteVaultEntry(place, name)
          setNotice({ tone: "info", text: `Deleted ${name}.` })
          refresh()
        },
      })
    },
  }

  return (
    <VaultFrame>
      <div className="flex shrink-0 items-center gap-3 px-4 py-3">
        <PlaceSwitch
          places={places}
          value={place}
          onValueChange={(next) => {
            setChosen(next)
            setRevealed(NOTHING_REVEALED)
            setNotice(null)
          }}
        />
        <Input
          aria-label="Search by name"
          className="min-w-0 flex-1"
          leadingIcon={RiSearchLine}
          placeholder="Search by name"
          size="small"
          value={query}
          onChange={setQuery}
        />
        <Button
          className="shrink-0"
          disabled={!connected}
          size="small"
          leadingIcon={RiAddLine}
          onClick={() => {
            setEditor({ open: true, entry: null, name: "" })
          }}
        >
          New entry
        </Button>
      </div>
      <div aria-live="polite" className="h-6 shrink-0 px-4">
        <AnimatePresence initial={false} mode="wait">
          {notice === null ? null : (
            <motion.p
              key={notice.text}
              animate={{ opacity: 1, y: 0 }}
              className={notice.tone === "error" ? "truncate text-body-2-regular text-text-destructive" : "truncate text-body-2-regular text-text-secondary"}
              exit={{ opacity: 0, y: -4 }}
              initial={{ opacity: 0, y: 4 }}
              title={notice.text}
              transition={{ duration: 0.15 }}
            >
              {notice.text}
            </motion.p>
          )}
        </AnimatePresence>
      </div>
      <VaultBody
        actions={actions}
        connected={connected}
        label={current.label}
        loaded={loaded}
        query={query}
        targets={otherTargets}
        revealed={shown}
      />
      <EntryDialog
        editing={editor.entry}
        initialName={editor.name}
        open={editor.open}
        place={place}
        placeLabel={current.label}
        onOpenChange={(open) => {
          setEditor((previous) => ({ ...previous, open }))
        }}
        onSaved={(name) => {
          setEditor((previous) => ({ ...previous, open: false }))
          setNotice({ tone: "info", text: `Saved ${name}.` })
          refresh()
        }}
      />
      <ConfirmDialog
        confirmation={confirmer.confirmation}
        open={confirmer.open}
        onOpenChange={(open) => {
          setConfirmer((previous) => ({ ...previous, open }))
        }}
      />
    </VaultFrame>
  )
}

function VaultFrame({ children }: { children: React.ReactNode }) {
  return (
    <section className="flex h-full flex-col" data-screen="vault">
      <WorkspaceHeader title="Vault" />
      {children}
    </section>
  )
}

function VaultBody({
  connected,
  label,
  loaded,
  query,
  revealed,
  targets,
  actions,
}: {
  connected: boolean
  label: string
  loaded: LoadedEntries | null
  query: string
  revealed: ReadonlyMap<string, string>
  targets: readonly CopyTarget[]
  actions: EntryActions
}) {
  if (!connected) return <p className="px-4 py-3 text-text-secondary">{label} is not connected.</p>
  if (loaded === null) return <p className="px-4 py-3 text-text-secondary">Loading…</p>
  if (loaded.entries === null) {
    return (
      <p className="px-4 py-3 break-words text-text-destructive" role="alert">
        {loaded.error}
      </p>
    )
  }
  if (loaded.entries.length === 0) return <p className="px-4 py-3 text-text-secondary">No entries in {label} yet.</p>
  const entries = matching(loaded.entries, query)
  if (entries.length === 0) return <p className="px-4 py-3 break-words text-text-secondary">No entry matches “{query.trim()}”.</p>
  return <EntryList actions={actions} entries={entries} revealed={revealed} targets={targets} />
}
