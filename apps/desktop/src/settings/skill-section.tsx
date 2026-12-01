import { useCallback, useEffect, useState } from "react"

import { CheckIcon } from "@/components/animate-ui/icons/check"
import { DownloadIcon } from "@/components/animate-ui/icons/download"
import { FolderIcon } from "@/components/animate-ui/icons/folder"
import { LoaderIcon } from "@/components/animate-ui/icons/loader"
import { PlusIcon } from "@/components/animate-ui/icons/plus"
import { TriangleAlertIcon } from "@/components/animate-ui/icons/triangle-alert"
import { XIcon } from "@/components/animate-ui/icons/x"
import { PlaceIcon } from "@/components/place-icon"
import { Button } from "@/components/ui/button"
import { HaloInput } from "@/components/ui/halo-input"
import { installSkill, saveSkillFolders, skillStatus, type PlaceSnapshot, type Settings, type SkillCopy } from "@/lib/ipc"
import { placeText } from "@/lib/place-status"
import { placesStore } from "@/state/places"

import { SectionTitle } from "./section"
import { SettingsGroup, SettingsRow } from "./settings-row"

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
    <SettingsGroup data-skill-machine={place} title={snapshot.label}>
      {connected ? null : (
        <SettingsRow detail={placeText(snapshot)} icon={<PlaceIcon place={place} size={16} />} title="Not connected" />
      )}
      {status?.error ? (
        <SettingsRow
          detail={<span className="text-destructive">{status.error}</span>}
          icon={<TriangleAlertIcon size={16} />}
          title="Could not read the skill"
        />
      ) : null}
      {connected
        ? status?.copies.map((copy) => (
            <SettingsRow
              key={copy.folder}
              data-skill-folder={copy.folder}
              data-skill-state={copy.state}
              detail={<span className={copy.state === "current" ? "text-emerald-400" : "text-amber-400"}>{STATE_TEXT[copy.state]}</span>}
              icon={<FolderIcon size={16} />}
              title={<span className="font-mono text-[12px]">{copy.path}</span>}
            >
              {copy.state === "current" ? (
                <CheckIcon className="text-emerald-400" size={16} />
              ) : (
                <Button
                  aria-busy={busy === copy.folder || undefined}
                  disabled={busy === copy.folder}
                  size="sm"
                  type="button"
                  onClick={() => {
                    install(copy.folder)
                  }}
                >
                  {busy === copy.folder ? (
                    <LoaderIcon animate loop size={13} />
                  ) : (
                    <DownloadIcon animateOnHover data-icon="inline-start" size={14} />
                  )}
                  {busy === copy.folder ? "Writing…" : copy.state === "missing" ? "Install" : "Update"}
                </Button>
              )}
            </SettingsRow>
          ))
        : null}
    </SettingsGroup>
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
    <SettingsGroup data-skill-folders title="Target folders">
      {folders.map((folder) => (
        <SettingsRow key={folder} icon={<FolderIcon size={16} />} title={<span className="font-mono text-[12px]">{folder}</span>}>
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
        </SettingsRow>
      ))}
      <SettingsRow
        detail={
          error ? (
            <span className="text-destructive">{error}</span>
          ) : (
            "Each agent tool reads skills from its own folder. Paths start with ~/ or /."
          )
        }
        icon={<PlusIcon size={16} />}
        title="Add a folder"
      >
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
            shellClassName="w-56"
            value={draft}
            onChange={(event) => {
              setDraft(event.target.value)
            }}
          />
          <Button disabled={draft.trim() === ""} type="submit">
            Add
          </Button>
        </form>
      </SettingsRow>
    </SettingsGroup>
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
