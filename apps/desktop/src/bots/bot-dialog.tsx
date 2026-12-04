import { useEffect, useState, type ReactNode } from "react"

import { Alert, Button, Dialog, Dropdown, Input, Panel, SegmentedControl, Spinner, Swatch, Text, Textarea, ToggleSwitch } from "rift-ds"

import { DirectoryField, usePlaceHome } from "@/dialogs/directory-field"
import { useFieldId } from "@/lib/field-id"
import type { PlaceId } from "@/lib/ipc"
import { settingsSectionStore, viewStore } from "@/state/view"

import { AVATAR_COLORS, AVATAR_SHAPES, BotAvatar } from "./bot-avatar"
import { DEFAULT_EFFORT, effortChoices } from "./effort"
import { botEditorStore, usableProviders } from "./store"
import { botMemory, botModels, saveBot, setBotMemory, type Bot, type Model, type Provider } from "./ipc"

const DEFAULT_MODEL = "default"

export function NoReadyProvider({ className }: { className?: string }) {
  return (
    <div className={className} data-no-provider="">
      <Text tone="neutral">No provider is ready here yet.</Text>
      <Button label="Set one up in Settings" size="compact" variant="tertiary" onClick={manageProviders} />
    </div>
  )
}

function manageProviders() {
  botEditorStore.set(null)
  settingsSectionStore.set("providers")
  viewStore.set("settings")
}

function firstUsable(providers: readonly Provider[]): string {
  return providers.find((provider) => provider.status.state === "ready")?.id ?? ""
}

function disabledReason(status: Provider["status"]): string | null {
  switch (status.state) {
    case "ready":
      return null
    case "turned-off":
      return "Turned off — enable in Settings"
    case "not-found":
      return "Not installed"
    case "needs-login":
      return "Needs login"
    case "needs-vault-entry":
      return "Needs vault entry"
    case "vault-unreadable":
    case "cannot-start":
      return "Unavailable"
  }
}

type LoadedModels = { provider: string; models: readonly Model[] | null; error: string | null }

function useModels(place: PlaceId, provider: string): LoadedModels | null {
  const [loaded, setLoaded] = useState<LoadedModels | null>(null)
  useEffect(() => {
    if (provider === "") return
    let current = true
    botModels(place, provider).then(
      (models) => {
        if (current) setLoaded({ provider, models, error: null })
      },
      (failure: unknown) => {
        if (current) setLoaded({ provider, models: null, error: String(failure) })
      },
    )
    return () => {
      current = false
    }
  }, [place, provider])
  return loaded?.provider === provider ? loaded : null
}

type LoadedMemory = { saved: string; text: string; error: null } | { saved: null; text: null; error: string | null }

function useMemory(place: PlaceId, bot: number | null) {
  const [memory, setMemory] = useState<LoadedMemory>(bot === null ? { saved: "", text: "", error: null } : { saved: null, text: null, error: null })
  useEffect(() => {
    if (bot === null) return
    let current = true
    botMemory(place, bot).then(
      (lines) => {
        const text = lines.join("\n")
        if (current) setMemory({ saved: text, text, error: null })
      },
      (failure: unknown) => {
        if (current) setMemory({ saved: null, text: null, error: `Could not load the memory: ${String(failure)}` })
      },
    )
    return () => {
      current = false
    }
  }, [place, bot])
  return [memory, setMemory] as const
}

export function BotForm({
  place,
  editing,
  providers,
  onSaved,
  onCancel,
}: {
  place: PlaceId
  editing: Bot | null
  providers: readonly Provider[]
  onSaved: (bot: Bot) => void
  onCancel: () => void
}) {
  const fieldId = useFieldId()
  const [name, setName] = useState(editing?.spec.name ?? "")
  const [shape, setShape] = useState(editing?.spec.avatar.shape ?? AVATAR_SHAPES[0]?.id ?? "")
  const [color, setColor] = useState(editing?.spec.avatar.color ?? AVATAR_COLORS[0] ?? "")
  const [provider, setProvider] = useState(editing?.spec.provider ?? firstUsable(providers))
  const [model, setModel] = useState(editing?.spec.model ?? DEFAULT_MODEL)
  const [effort, setEffort] = useState(editing?.spec.effort ?? DEFAULT_EFFORT)
  const [soul, setSoul] = useState(editing?.spec.soul ?? "")
  const [instructions, setInstructions] = useState(editing?.spec.instructions ?? "")
  const [workspace, setWorkspace] = useState(editing?.spec.workspace ?? "")
  const [callsEnabled, setCallsEnabled] = useState(editing?.spec.calls_enabled ?? false)
  const [callRules, setCallRules] = useState(editing?.spec.call_rules ?? "")
  const [voiceId, setVoiceId] = useState(editing?.spec.voice_id ?? "")
  const [callCooldownSecs, setCallCooldownSecs] = useState(
    editing?.spec.call_cooldown_secs != null ? String(editing.spec.call_cooldown_secs) : "",
  )
  const [memory, setMemory] = useMemory(place, editing?.id ?? null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const models = useModels(place, provider)
  const home = usePlaceHome(place)
  const chosen = providers.find((candidate) => candidate.id === provider)
  const efforts = chosen?.efforts ?? []
  const effortItems = effortChoices(efforts, effort === DEFAULT_EFFORT ? null : effort)
  const showEffort = efforts.length > 0 || effort !== DEFAULT_EFFORT
  const listed = providers.filter((candidate) => candidate.status.state === "ready" || candidate.id === editing?.spec.provider)
  const ready = name.trim() !== "" && chosen?.status.state === "ready" && !busy
  const providerOptions = listed.map((option) => {
    const reason = disabledReason(option.status)
    const notes = [reason, option.restricted ? null : "Keeps its own shell and file tools"].filter((note) => note !== null)
    return { value: option.id, label: option.label, description: notes.length === 0 ? undefined : notes.join(" · "), disabled: reason !== null }
  })
  const defaultModelLabel = provider === "" ? "Choose a provider first" : models === null ? "Loading…" : "Provider default"
  const modelOptions = [
    { value: DEFAULT_MODEL, label: defaultModelLabel },
    ...(models?.models ?? []).map((option) => ({ value: option.id, label: option.name })),
    ...(model === DEFAULT_MODEL || models?.models?.some((option) => option.id === model) === true ? [] : [{ value: model, label: model }]),
  ]

  const submit = async () => {
    if (!ready) return
    setBusy(true)
    setError(null)
    try {
      const spec = {
        name: name.trim(),
        avatar: { shape, color },
        provider,
        model: model === DEFAULT_MODEL ? null : model,
        effort: effort === DEFAULT_EFFORT ? null : effort,
        soul,
        instructions,
        calls_enabled: callsEnabled,
        call_rules: callRules,
        voice_id: voiceId.trim() || null,
        call_cooldown_secs: callCooldownSecs.trim() === "" ? null : Math.max(0, Number.parseInt(callCooldownSecs, 10) || 0),
        workspace: workspace === "" ? null : workspace,
      }
      const bot = await saveBot(place, editing?.id ?? null, spec)
      if (memory.text !== null && memory.text !== memory.saved) {
        const facts = memory.text.split("\n").map((line) => line.trim()).filter((line) => line !== "")
        await setBotMemory(place, bot.id, facts)
      }
      onSaved(bot)
    } catch (failure) {
      setError(String(failure))
      setBusy(false)
    }
  }

  return (
    <form
      className="flex flex-col gap-4"
      onSubmit={(event) => {
        event.preventDefault()
        void submit()
      }}
    >
      <div className="flex items-start gap-4">
        <BotAvatar avatar={{ shape, color }} className="rounded-[var(--radius-400)] bg-[var(--color-bg-container-secondary)]" size={88} />
        <div className="flex min-w-0 flex-1 flex-col gap-3">
          <Input autoFocus id={fieldId("name")} label="Name" name="name" placeholder="Pip" value={name} onValueChange={setName} />
          <div className="flex flex-wrap gap-1.5" role="group" aria-label="Color">
            {AVATAR_COLORS.map((swatch) => (
              <Swatch
                key={swatch}
                selected={swatch === color}
                size="compact"
                value={swatch}
                onClick={() => {
                  setColor(swatch)
                }}
              />
            ))}
          </div>
        </div>
      </div>
      <div className="flex flex-wrap gap-1.5" role="radiogroup" aria-label="Shape">
        {AVATAR_SHAPES.map((option) => (
          <Button
            key={option.id}
            aria-checked={option.id === shape}
            iconLeft={<BotAvatar avatar={{ shape: option.id, color }} size={24} still />}
            iconOnly
            label={option.name}
            role="radio"
            title={option.name}
            tone="neutral"
            variant={option.id === shape ? "secondary" : "tertiary"}
            onClick={() => {
              setShape(option.id)
            }}
          />
        ))}
      </div>
      <div className="grid grid-cols-2 gap-3">
        <div className="flex flex-col gap-1">
          <Dropdown
            id={fieldId("provider")}
            label="Provider"
            options={providerOptions}
            placeholder="Choose a provider"
            value={provider}
            onValueChange={(next) => {
              setProvider(next)
              setModel(DEFAULT_MODEL)
              setEffort(DEFAULT_EFFORT)
            }}
          />
          <Button className="self-start" label="Manage providers" size="compact" variant="tertiary" onClick={manageProviders} />
        </div>
        <Dropdown
          disabled={models?.models == null}
          errorText={models?.error ?? undefined}
          id={fieldId("model")}
          label="Model"
          options={modelOptions}
          value={model}
          onValueChange={setModel}
        />
      </div>
      {showEffort ? (
        <div className="flex flex-col gap-1.5">
          <Text as="span" tier="paragraph-sm" tone="neutral">
            Effort
          </Text>
          <SegmentedControl aria-label="Effort" className="self-start" segments={effortItems} size="compact" value={effort} onValueChange={setEffort} />
        </div>
      ) : null}
      <div className="flex flex-col gap-1.5" data-bot-field="workspace">
        <Text as="span" tier="paragraph-sm" tone="neutral">
          Project folder
        </Text>
        <div className="flex items-center gap-2">
          <div className="min-w-0 flex-1">
            <DirectoryField emptyLabel="No project folder" home={home} place={place} value={workspace} onValueChange={setWorkspace} />
          </div>
          {workspace === "" ? null : (
            <Button
              label="Clear"
              variant="tertiary"
              onClick={() => {
                setWorkspace("")
              }}
            />
          )}
        </div>
        <Text tier="caption" tone="neutral">
          The bot works here, and its memory, wiki and new workers default to this folder.
        </Text>
      </div>
      <Textarea id={fieldId("soul")} label="Soul" name="soul" placeholder="Cheerful, curious, never wordy." rows={2} value={soul} onValueChange={setSoul} />
      <Textarea
        id={fieldId("instructions")}
        label="Instructions"
        name="instructions"
        placeholder="Optional extra instructions. The bot always gets its built-in base prompt."
        rows={5}
        value={instructions}
        onValueChange={setInstructions}
      />
      <Panel bordered className="flex flex-col gap-3" padding="compact">
        <ToggleSwitch
          aria-label="Allow this bot to call me"
          checked={callsEnabled}
          data-bot-field="calls_enabled"
          helperText="Allow this bot to ring you when its calling rules apply."
          label="Voice calls"
          onCheckedChange={setCallsEnabled}
        />
        <Textarea
          id={fieldId("when-should-this-bot-call-you")}
          label="When should this bot call you?"
          name="call_rules"
          placeholder="Call me only for urgent production alerts, failed deployments, or when I ask you to ring me."
          rows={2}
          value={callRules}
          onValueChange={setCallRules}
        />
        <div className="grid grid-cols-2 gap-3">
          <Input id={fieldId("voice-id-override-optional")} label="Voice ID override (optional)" name="voice_id" placeholder="Uses Settings > Voice default" value={voiceId} onValueChange={setVoiceId} />
          <Input
            id={fieldId("cooldown-override-seconds")}
            label="Cooldown override (seconds)"
            min={0}
            name="call_cooldown_secs"
            placeholder="Default from Settings"
            type="number"
            value={callCooldownSecs}
            onValueChange={setCallCooldownSecs}
          />
        </div>
      </Panel>
      <Textarea
        disabled={memory.text === null}
        errorText={memory.error ?? undefined}
        id={fieldId("memory-one-fact-per-line")}
        label="Memory, one fact per line"
        name="memory"
        placeholder={memory.text === null && memory.error === null ? "Loading…" : "Prefers short answers."}
        rows={3}
        value={memory.text ?? ""}
        onValueChange={(text) => {
          setMemory((previous) => (previous.saved === null ? previous : { ...previous, text }))
        }}
      />
      {error !== null ? <Alert className="break-words" description={error} size="compact" variant="error" /> : null}
      <div className="flex justify-end gap-2">
        <Button label="Cancel" tone="neutral" variant="tertiary" onClick={onCancel} />
        <Button disabled={!ready} label={busy ? "Saving…" : editing === null ? "Create bot" : "Save"} loading={busy} type="submit" />
      </div>
    </form>
  )
}

export function BotDialog({
  open,
  place,
  editing,
  providers,
  failure,
  placePicker,
  onOpenChange,
  onSaved,
}: {
  open: boolean
  place: PlaceId | undefined
  editing: Bot | null
  providers: readonly Provider[] | null
  failure: string | null
  placePicker: ReactNode
  onOpenChange: (open: boolean) => void
  onSaved: (bot: Bot) => void
}) {
  return (
    <Dialog open={open} title={editing === null ? "New bot" : `Edit ${editing.spec.name}`} onOpenChange={onOpenChange}>
      {open ? (
        <div className="flex flex-col gap-4">
          {placePicker}
          {place === undefined ? (
            <Text tone="neutral">No place is connected.</Text>
          ) : providers === null ? (
            failure === null ? (
              <div className="flex items-center gap-2">
                <Spinner size="sm" tone="neutral" />
                <Text tone="neutral">Loading…</Text>
              </div>
            ) : (
              <Alert className="break-words" description={failure} size="compact" variant="error" />
            )
          ) : editing === null && usableProviders(providers).length === 0 ? (
            <NoReadyProvider />
          ) : (
            <BotForm
              key={`${place}-${String(editing?.id ?? "new")}`}
              editing={editing}
              place={place}
              providers={providers}
              onCancel={() => {
                onOpenChange(false)
              }}
              onSaved={onSaved}
            />
          )}
        </div>
      ) : null}
    </Dialog>
  )
}
