import { RiAddLine, RiAlertLine, RiCheckLine, RiCloseLine, RiDownload2Line, RiFolderLine } from "@remixicon/react"
import { useCallback, useEffect, useState } from "react"

import { PlaceIcon } from "@/components/place-icon"
import { Button } from "@/components/base/buttons/button"
import { PendingGlyph } from "@/components/pending-glyph"
import { Input } from "@/components/base/input/input"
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
          detail={<span className="text-text-destructive">{status.error}</span>}
          icon={<RiAlertLine size={16} />}
          title="Could not read the skill"
        />
      ) : null}
      {connected
        ? status?.copies.map((copy) => (
            <SettingsRow
              key={copy.folder}
              data-skill-folder={copy.folder}
              data-skill-state={copy.state}
              detail={<span className={copy.state === "current" ? "text-state-success-text" : "text-status-yellow-text"}>{STATE_TEXT[copy.state]}</span>}
              icon={<RiFolderLine size={16} />}
              title={<span className="font-mono text-caption-1-regular">{copy.path}</span>}
            >
              {copy.state === "current" ? (
                <RiCheckLine className="text-state-success-text" size={16} />
              ) : (
                <Button
                  aria-busy={busy === copy.folder || undefined}
                  disabled={busy === copy.folder}
                  size="small"
                  leadingIcon={busy === copy.folder ? PendingGlyph : RiDownload2Line}
                  onClick={() => {
                    install(copy.folder)
                  }}
                >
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
        <SettingsRow key={folder} icon={<RiFolderLine size={16} />} title={<span className="font-mono text-caption-1-regular">{folder}</span>}>
          <button
            aria-label={`Remove ${folder}`}
            className="flex size-6 items-center justify-center rounded text-text-secondary transition-colors hover:bg-background-tertiary-default hover:text-text-primary disabled:opacity-40"
            disabled={folders.length === 1}
            type="button"
            onClick={() => {
              save(folders.filter((known) => known !== folder))
            }}
          >
            <RiCloseLine size={12} />
          </button>
        </SettingsRow>
      ))}
      <SettingsRow
        detail={
          error ? (
            <span className="text-text-destructive">{error}</span>
          ) : (
            "Each agent tool reads skills from its own folder. Paths start with ~/ or /."
          )
        }
        icon={<RiAddLine size={16} />}
        title="Add a folder"
      >
        <form
          className="flex items-center gap-2"
          onSubmit={(event) => {
            event.preventDefault()
            save([...folders, draft])
          }}
        >
          <Input
            className="w-56"
            name="folder"
            placeholder="~/.agents/skills/mango"
            value={draft}
            onChange={(value) => {
              setDraft(value)
            }}
          />
          <Button disabled={draft.trim() === ""} type="submit" size="small">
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
