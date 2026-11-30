import { useCallback, useEffect, useState } from "react"

import { DownloadIcon } from "@/components/animate-ui/icons/download"
import { XIcon } from "@/components/animate-ui/icons/x"
import { HaloButton } from "@/components/ui/halo-button"
import { HaloInput } from "@/components/ui/halo-input"
import { installSkill, saveSkillFolders, skillStatus, type PlaceSnapshot, type Settings, type SkillCopy } from "@/lib/ipc"
import { placeText } from "@/lib/place-status"
import { cn } from "@/lib/utils"
import { placesStore } from "@/state/places"

import { Panel, SectionTitle } from "./section"

const STATE_TEXT: Record<SkillCopy["state"], string> = {
  missing: "Not installed",
  current: "Up to date",
  different: "Differs from the bundled skill",
}

type Status = { copies: SkillCopy[]; error: string | null }

function MachineSkill({ snapshot, folders }: { snapshot: PlaceSnapshot; folders: readonly string[] }) {
  const connected = snapshot.status.kind === "connected"
  const { place } = snapshot
  const [status, setStatus] = useState<Status | null>(null)
  const [busy, setBusy] = useState<string | null>(null)
  const refresh = useCallback(() => {
    skillStatus(place).then(
      (copies) => {
        setStatus({ copies, error: null })
      },
      (error: unknown) => {
        setStatus({ copies: [], error: String(error) })
      },
    )
  }, [place])
  useEffect(() => {
    if (connected) refresh()
  }, [connected, refresh, folders])

  const install = (folder: string) => {
    setBusy(folder)
    installSkill(place, folder)
      .then(refresh, (error: unknown) => {
        setStatus((current) => ({ copies: current?.copies ?? [], error: String(error) }))
      })
      .finally(() => {
        setBusy(null)
      })
  }

  return (
    <Panel data-skill-machine={place}>
      <div className="flex items-center justify-between">
        <span className="font-medium">{snapshot.label}</span>
        {connected ? null : <span className="text-muted-foreground">{placeText(snapshot)}</span>}
      </div>
      {status?.error ? <p className="text-destructive">{status.error}</p> : null}
      {connected
        ? status?.copies.map((copy) => (
            <div key={copy.folder} className="flex items-center gap-3" data-skill-folder={copy.folder} data-skill-state={copy.state}>
              <div className="flex min-w-0 flex-1 flex-col">
                <span className="truncate font-mono text-[12px]">{copy.path}</span>
                <span className={cn("text-[12px]", copy.state === "current" ? "text-emerald-400" : "text-amber-400")}>
                  {STATE_TEXT[copy.state]}
                </span>
              </div>
              {copy.state === "current" ? null : (
                <HaloButton
                  isLoading={busy === copy.folder}
                  loadingText="Writing…"
                  type="button"
                  onClick={() => {
                    install(copy.folder)
                  }}
                >
                  <span className="flex items-center gap-1.5">
                    <DownloadIcon animateOnHover size={14} />
                    {copy.state === "missing" ? "Install" : "Update"}
                  </span>
                </HaloButton>
              )}
            </div>
          ))
        : null}
    </Panel>
  )
}

function FolderList({ folders, onSaved }: { folders: readonly string[]; onSaved: () => void }) {
  const [draft, setDraft] = useState("")
  const [error, setError] = useState<string | null>(null)
  const save = (next: string[]) => {
    saveSkillFolders(next).then(
      () => {
        setDraft("")
        setError(null)
        onSaved()
      },
      (failure: unknown) => {
        setError(String(failure))
      },
    )
  }
  return (
    <Panel data-skill-folders>
      <span className="font-medium">Target folders</span>
      <p className="text-[12px] text-muted-foreground">Each agent tool reads skills from its own folder. Paths start with ~/ or /.</p>
      {folders.map((folder) => (
        <div key={folder} className="flex items-center gap-2">
          <span className="min-w-0 flex-1 truncate font-mono text-[12px]">{folder}</span>
          <button
            aria-label={`Remove ${folder}`}
            className="flex size-6 items-center justify-center rounded text-muted-foreground transition-colors hover:bg-accent hover:text-foreground disabled:opacity-40"
            disabled={folders.length === 1}
            type="button"
            onClick={() => {
              save(folders.filter((known) => known !== folder))
            }}
          >
            <XIcon animateOnHover size={12} />
          </button>
        </div>
      ))}
      <form
        className="flex items-center gap-2"
        onSubmit={(event) => {
          event.preventDefault()
          save([...folders, draft])
        }}
      >
        <HaloInput
          name="folder"
          placeholder="~/.agents/skills/mango"
          value={draft}
          onChange={(event) => {
            setDraft(event.target.value)
          }}
        />
        <HaloButton disabled={draft.trim() === ""} type="submit">
          Add
        </HaloButton>
      </form>
      {error ? <p className="text-destructive">{error}</p> : null}
    </Panel>
  )
}

export function SkillSection({ settings, onSaved }: { settings: Settings; onSaved: () => void }) {
  const places = placesStore.use((state) => state.places)
  return (
    <div className="max-w-2xl">
      <SectionTitle detail="The mango skill bundled in each daemon, written to the folders agent tools read." title="Skill" />
      {places.map((snapshot) => (
        <MachineSkill key={snapshot.place} folders={settings.skillFolders} snapshot={snapshot} />
      ))}
      <FolderList folders={settings.skillFolders} onSaved={onSaved} />
    </div>
  )
}
