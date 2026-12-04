import { useCallback, useEffect, useState } from "react"

import { Button, Icon, IconButton, Input, Text } from "rift-ds"

import { PlaceIcon } from "@/components/place-icon"
import { installSkill, saveSkillFolders, skillStatus, type PlaceSnapshot, type Settings, type SkillCopy } from "@/lib/ipc"
import { placeText } from "@/lib/place-status"
import { placesStore } from "@/state/places"

import { SectionTitle } from "./section"
import { SettingsGroup, SettingsRow } from "./settings-row"
import "./settings.css"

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
        <SettingsRow detail={placeText(snapshot)} icon={<PlaceIcon place={place} />} title="Not connected" />
      )}
      {status?.error ? (
        <SettingsRow
          detail={
            <Text as="span" tier="caption" tone="error">
              {status.error}
            </Text>
          }
          icon="warning"
          title="Could not read the skill"
        />
      ) : null}
      {connected
        ? status?.copies.map((copy) => (
            <SettingsRow
              key={copy.folder}
              data-skill-folder={copy.folder}
              data-skill-state={copy.state}
              detail={
                <Text as="span" tier="caption" tone={copy.state === "current" ? "positive" : "warning"}>
                  {STATE_TEXT[copy.state]}
                </Text>
              }
              icon="folder"
              title={
                <Text as="span" tier="code">
                  {copy.path}
                </Text>
              }
            >
              {copy.state === "current" ? (
                <Text as="span" tone="positive">
                  <Icon name="check" size="500" tone="inherit" />
                </Text>
              ) : (
                <Button
                  iconLeft="download"
                  label={busy === copy.folder ? "Writing…" : copy.state === "missing" ? "Install" : "Update"}
                  loading={busy === copy.folder}
                  size="compact"
                  onClick={() => {
                    install(copy.folder)
                  }}
                />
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
        <SettingsRow
          key={folder}
          icon="folder"
          title={
            <Text as="span" tier="code">
              {folder}
            </Text>
          }
        >
          <IconButton
            disabled={folders.length === 1}
            icon="close"
            label={`Remove ${folder}`}
            size="compact"
            variant="tertiary"
            onClick={() => {
              save(folders.filter((known) => known !== folder))
            }}
          />
        </SettingsRow>
      ))}
      <SettingsRow
        detail={
          error ? (
            <Text as="span" tier="caption" tone="error">
              {error}
            </Text>
          ) : (
            "Each agent tool reads skills from its own folder. Paths start with ~/ or /."
          )
        }
        icon="add"
        title="Add a folder"
      >
        <form
          className="settings-inline"
          onSubmit={(event) => {
            event.preventDefault()
            save([...folders, draft])
          }}
        >
          <Input
            aria-label="Folder"
            className="settings-width-224"
            name="folder"
            size="compact"
            placeholder="~/.agents/skills/mango"
            value={draft}
            onChange={(event) => {
              setDraft(event.target.value)
            }}
          />
          <Button disabled={draft.trim() === ""} label="Add" size="compact" type="submit" />
        </form>
      </SettingsRow>
    </SettingsGroup>
  )
}

export function SkillSection({ settings, onSaved }: { settings: Settings; onSaved: () => void }) {
  const places = placesStore.use((state) => state.places)
  return (
    <div className="settings-section">
      <SectionTitle detail="The mango skill bundled in each daemon, written to the folders agent tools read." title="Skill" />
      {places.map((snapshot) => (
        <MachineSkill key={snapshot.place} folders={settings.skillFolders} snapshot={snapshot} />
      ))}
      <FolderList folders={settings.skillFolders} onSaved={onSaved} />
    </div>
  )
}
