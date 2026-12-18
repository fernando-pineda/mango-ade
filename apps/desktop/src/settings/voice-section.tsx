import { RiCpuLine, RiDeleteBinLine, RiKey2Line, RiUserVoiceLine } from "@remixicon/react"
import { useState } from "react"

import type { VoiceStatus } from "@/bots/voice-ipc"
import { setVoiceSettings } from "@/bots/voice-ipc"
import { loadVoiceStatus, rememberVoiceStatus, useVoiceStatus } from "@/bots/voice-store"
import { Button } from "@/components/base/buttons/button"
import { Input } from "@/components/base/input/input"
import { Select, SelectItem } from "@/components/base/select/select"
import { PendingGlyph } from "@/components/pending-glyph"
import { addVaultEntry, deleteVaultEntry, updateVaultEntry, vaultEntries, type PlaceId, type PlaceSnapshot } from "@/lib/ipc"
import { isConnected } from "@/lib/place-status"
import { placesStore } from "@/state/places"

import { SectionTitle } from "./section"
import { SettingsGroup, SettingsRow } from "./settings-row"

const KEY_NOTE = "Gemini API key for Mango Voice Mode"

const MODEL_LABELS: Record<string, string> = {
  "gemini-live-1": "Gemini Live 1 · paid tier",
  "gemini-4-live": "Gemini 4 Live · free tier",
}

function modelLabel(model: string): string {
  return MODEL_LABELS[model] ?? model
}

async function storeKey(place: PlaceId, name: string, password: string) {
  const exists = (await vaultEntries(place)).some((entry) => entry.name === name)
  if (exists) {
    await updateVaultEntry(place, name, { name, user: "", note: KEY_NOTE, password })
  } else {
    await addVaultEntry(place, { name, user: "", note: KEY_NOTE, password })
  }
}

function PlaceVoice({ snapshot }: { snapshot: PlaceSnapshot }) {
  const { place, label } = snapshot
  const status = useVoiceStatus(place)
  const [key, setKey] = useState("")
  const [pending, setPending] = useState<"save" | "remove" | null>(null)
  const [error, setError] = useState<string | null>(null)
  if (status === undefined) {
    return (
      <SettingsGroup data-voice-place={place} title={label}>
        <SettingsRow icon={<RiKey2Line size={16} />} title="Checking Voice Mode…" />
      </SettingsGroup>
    )
  }
  if (!status.supported) {
    return (
      <SettingsGroup data-voice-place={place} title={label}>
        <SettingsRow detail={`Update Mango on ${label} to use Voice Mode with its agents.`} icon={<RiKey2Line size={16} />} title="Not available" />
      </SettingsGroup>
    )
  }
  const run = (kind: "save" | "remove", action: () => Promise<void>) => {
    setPending(kind)
    setError(null)
    action()
      .then(() => loadVoiceStatus(place))
      .then(() => {
        setKey("")
      })
      .catch((failure: unknown) => {
        setError(`Could not ${kind} the key: ${String(failure)}`)
      })
      .finally(() => {
        setPending(null)
      })
  }
  const choose = (change: Partial<Pick<VoiceStatus, "voice" | "model">>) => {
    setError(null)
    setVoiceSettings(place, change.voice ?? status.voice, change.model ?? status.model)
      .then((next) => {
        rememberVoiceStatus(place, next)
      })
      .catch((failure: unknown) => {
        setError(`Could not save: ${String(failure)}`)
      })
  }
  const trimmed = key.trim()
  return (
    <SettingsGroup data-voice-configured={status.configured ? "true" : "false"} data-voice-place={place} title={label}>
      <SettingsRow
        detail={
          status.configured
            ? `Saved in the Vault on ${label} as ${status.keyEntry}. Mango sends it only to Google.`
            : `Not set. Create a key in Google AI Studio and paste it here. It is saved in the Vault on ${label}.`
        }
        footer={
          error === null ? undefined : (
            <p className="text-body-2-regular break-words text-text-destructive" role="alert">
              {error}
            </p>
          )
        }
        icon={<RiKey2Line size={16} />}
        title={status.configured ? "Gemini API key · configured" : "Gemini API key · not configured"}
      >
        <Input
          aria-label={`Gemini API key for ${label}`}
          autoCapitalize="off"
          autoCorrect="off"
          className="w-52"
          placeholder={status.configured ? "Paste a new key" : "Paste your key"}
          size="small"
          type="password"
          value={key}
          onChange={setKey}
        />
        <Button
          data-voice-save-key=""
          disabled={trimmed === "" || pending !== null}
          leadingIcon={pending === "save" ? PendingGlyph : undefined}
          size="small"
          onClick={() => {
            run("save", () => storeKey(place, status.keyEntry, trimmed))
          }}
        >
          Save
        </Button>
        {status.configured ? (
          <Button
            iconOnly
            aria-label={`Remove the Gemini API key from ${label}`}
            data-voice-remove-key=""
            disabled={pending !== null}
            leadingIcon={pending === "remove" ? PendingGlyph : RiDeleteBinLine}
            size="small"
            variant="quiet"
            onClick={() => {
              run("remove", () => deleteVaultEntry(place, status.keyEntry))
            }}
          />
        ) : null}
      </SettingsRow>
      <SettingsRow detail="The voice your agents speak with in Voice Mode." icon={<RiUserVoiceLine size={16} />} title="Voice">
        <Select
          aria-label={`Voice on ${label}`}
          size="sm"
          value={status.voice}
          onChange={(next) => {
            if (typeof next === "string") choose({ voice: next })
          }}
        >
          {status.voices.map((voice) => (
            <SelectItem key={voice} id={voice} textValue={voice}>
              {voice}
            </SelectItem>
          ))}
        </Select>
      </SettingsRow>
      <SettingsRow detail="Gemini Live 1 needs a paid-tier key; Gemini 4 Live also works on the free tier." icon={<RiCpuLine size={16} />} title="Model">
        <Select
          aria-label={`Model on ${label}`}
          size="sm"
          value={status.model}
          onChange={(next) => {
            if (typeof next === "string") choose({ model: next })
          }}
        >
          {status.models.map((model) => (
            <SelectItem key={model} id={model} textValue={modelLabel(model)}>
              {modelLabel(model)}
            </SelectItem>
          ))}
        </Select>
      </SettingsRow>
    </SettingsGroup>
  )
}

export function VoiceSection() {
  const places = placesStore.use((state) => state.places)
  const connected = places.filter(isConnected)
  return (
    <div className="max-w-2xl" data-settings="voice">
      <SectionTitle
        detail="Talk with your persistent agents out loud. Voice Mode uses your own Gemini API key with the Gemini Live API and drives the agent through its normal chat, so every agent provider works."
        title="Voice Mode"
      />
      {connected.length === 0 ? <p className="text-text-secondary">No machine is connected.</p> : null}
      {connected.map((snapshot) => (
        <PlaceVoice key={snapshot.place} snapshot={snapshot} />
      ))}
    </div>
  )
}
