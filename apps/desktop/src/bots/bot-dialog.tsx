import { useEffect, useState, type ReactNode } from "react"

import { LoaderIcon } from "@/components/animate-ui/icons/loader"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Textarea } from "@/components/ui/textarea"
import { HaloSegmented } from "@/components/ui/halo-segmented"
import { Dialog, DialogClose, DialogContent, DialogTitle } from "@/components/ui/dialog"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select"
import { Switch } from "@/components/ui/switch"
import { DirectoryField, usePlaceHome } from "@/dialogs/directory-field"
import type { PlaceId } from "@/lib/ipc"
import { cn } from "@/lib/utils"
import { settingsSectionStore, viewStore } from "@/state/view"

import { AVATAR_COLORS, AVATAR_SHAPES, BotAvatar } from "./bot-avatar"
import { DEFAULT_EFFORT, effortChoices } from "./effort"
import { botEditorStore, usableProviders } from "./store"
import { botMemory, botModels, saveBot, setBotMemory, type Bot, type Model, type PromptKind, type Provider } from "./ipc"

const DEFAULT_MODEL = "default"
const PROMPT_KINDS: readonly { id: PromptKind; label: string; detail: string }[] = [
  { id: "trust", label: "Folder trust", detail: "Whether a coding agent may work in a folder." },
  { id: "permission", label: "Permission", detail: "Whether a coding agent may run a command or edit a file." },
  { id: "login", label: "Login", detail: "Sign-in and account choices of a coding agent." },
]

function FieldLabel({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <label className="flex flex-col gap-1.5">
      <span className="text-[12px] text-muted-foreground">{label}</span>
      {children}
    </label>
  )
}

export function NoReadyProvider({ className }: { className?: string }) {
  return (
    <p className={cn("text-muted-foreground", className)} data-no-provider="">
      No provider is ready here yet.{" "}
      <button className="text-foreground underline underline-offset-2 hover:text-primary" type="button" onClick={manageProviders}>
        Set one up in Settings
      </button>
    </p>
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
}: {
  place: PlaceId
  editing: Bot | null
  providers: readonly Provider[]
  onSaved: (bot: Bot) => void
}) {
  const [name, setName] = useState(editing?.spec.name ?? "")
  const [shape, setShape] = useState(editing?.spec.avatar.shape ?? AVATAR_SHAPES[0]?.id ?? "")
  const [color, setColor] = useState(editing?.spec.avatar.color ?? AVATAR_COLORS[0] ?? "")
  const [provider, setProvider] = useState(editing?.spec.provider ?? firstUsable(providers))
  const [model, setModel] = useState(editing?.spec.model ?? DEFAULT_MODEL)
  const [effort, setEffort] = useState(editing?.spec.effort ?? DEFAULT_EFFORT)
  const [soul, setSoul] = useState(editing?.spec.soul ?? "")
  const [instructions, setInstructions] = useState(editing?.spec.instructions ?? "")
  const [workspace, setWorkspace] = useState(editing?.spec.workspace ?? "")
  const [trustWorkerDirs, setTrustWorkerDirs] = useState(editing?.spec.trust_worker_dirs ?? false)
  const [answerPrompts, setAnswerPrompts] = useState<readonly PromptKind[]>(editing?.spec.answer_prompts ?? PROMPT_KINDS.map((kind) => kind.id))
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
        answer_prompts: PROMPT_KINDS.map((kind) => kind.id).filter((kind) => answerPrompts.includes(kind)),
        trust_worker_dirs: trustWorkerDirs,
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
      className="flex min-h-0 flex-1 flex-col"
      onSubmit={(event) => {
        event.preventDefault()
        void submit()
      }}
    >
      <div className="-mx-5 flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto px-5 pb-4">
        <div className="flex items-start gap-4">
          <BotAvatar avatar={{ shape, color }} className="rounded-xl bg-muted/40" size={88} />
          <div className="flex min-w-0 flex-1 flex-col gap-3">
            <FieldLabel label="Name">
              <Input autoFocus name="name" placeholder="Pip" value={name} onChange={(event) => { setName(event.target.value) }} />
            </FieldLabel>
            <div className="flex flex-wrap gap-1.5" role="radiogroup" aria-label="Color">
              {AVATAR_COLORS.map((swatch) => (
                <button
                  key={swatch}
                  aria-checked={swatch === color}
                  aria-label={swatch}
                  className={cn("size-5 rounded-full ring-offset-2 ring-offset-popover transition-shadow", swatch === color && "ring-2 ring-ring")}
                  role="radio"
                  style={{ backgroundColor: swatch }}
                  type="button"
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
            <button
              key={option.id}
              aria-checked={option.id === shape}
              aria-label={option.name}
              className={cn(
                "rounded-lg border p-1 transition-colors hover:bg-accent",
                option.id === shape ? "border-ring bg-accent" : "border-transparent",
              )}
              role="radio"
              title={option.name}
              type="button"
              onClick={() => {
                setShape(option.id)
              }}
            >
              <BotAvatar avatar={{ shape: option.id, color }} size={36} still />
            </button>
          ))}
        </div>
        <div className="grid grid-cols-2 gap-3">
          <FieldLabel label="Provider">
            <Select
              value={provider}
              onValueChange={(next) => {
                if (typeof next !== "string") return
                setProvider(next)
                setModel(DEFAULT_MODEL)
                setEffort(DEFAULT_EFFORT)
              }}
            >
              <SelectTrigger aria-label="Provider">
                <SelectValue>{chosen?.label ?? "Choose a provider"}</SelectValue>
              </SelectTrigger>
              <SelectContent>
                {listed.map((option) => {
                  const reason = disabledReason(option.status)
                  return (
                    <SelectItem key={option.id} disabled={reason !== null} value={option.id}>
                      <span className="flex min-w-0 flex-col">
                        <span>{option.label}</span>
                        {reason === null ? null : <span className="text-[11px] text-muted-foreground">{reason}</span>}
                        {option.restricted ? null : <span className="text-[11px] text-muted-foreground">Keeps its own shell and file tools</span>}
                      </span>
                    </SelectItem>
                  )
                })}
                <button
                  className="mt-1 w-full rounded-sm border-t border-border px-2 py-1.5 text-left text-[13px] text-muted-foreground hover:bg-accent hover:text-foreground"
                  type="button"
                  onClick={manageProviders}
                >
                  Manage providers
                </button>
              </SelectContent>
            </Select>
          </FieldLabel>
          <FieldLabel label="Model">
            <Select
              disabled={models?.models == null}
              value={model}
              onValueChange={(next) => {
                if (typeof next === "string") setModel(next)
              }}
            >
              <SelectTrigger aria-label="Model">
                <SelectValue>
                  {model === DEFAULT_MODEL ? (provider === "" ? "Choose a provider first" : models === null ? "Loading…" : "Provider default") : (models?.models?.find((option) => option.id === model)?.name ?? model)}
                </SelectValue>
              </SelectTrigger>
              <SelectContent>
                <SelectItem value={DEFAULT_MODEL}>Provider default</SelectItem>
                {(models?.models ?? []).map((option) => (
                  <SelectItem key={option.id} value={option.id}>
                    {option.name}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </FieldLabel>
        </div>
        {models?.error == null ? null : <p className="text-[12px] break-words text-destructive">{models.error}</p>}
        {showEffort ? (
          <div className="flex flex-col gap-1.5">
            <span className="text-[12px] text-muted-foreground">Effort</span>
            <HaloSegmented
              className="self-start"
              items={effortItems}
              value={effort}
              onValueChange={setEffort}
            />
          </div>
        ) : null}
        <div className="flex flex-col gap-1.5" data-bot-field="workspace">
          <span className="text-[12px] text-muted-foreground">Project folder</span>
          <div className="flex items-center gap-2">
            <div className="min-w-0 flex-1">
              <DirectoryField emptyLabel="No project folder" home={home} place={place} value={workspace} onValueChange={setWorkspace} />
            </div>
            {workspace === "" ? null : (
              <Button type="button" variant="ghost" onClick={() => { setWorkspace("") }}>
                Clear
              </Button>
            )}
          </div>
          <span className="text-[11.5px] text-muted-foreground">
            The bot works here, and its memory, wiki and new workers default to this folder.
          </span>
        </div>
        <FieldLabel label="Soul">
          <Textarea name="soul" placeholder="Cheerful, curious, never wordy." rows={2} value={soul} onChange={(event) => { setSoul(event.target.value) }} />
        </FieldLabel>
        <FieldLabel label="Instructions">
          <Textarea
            className="max-h-44"
            name="instructions"
            placeholder="Optional extra instructions. The bot always gets its built-in base prompt."
            rows={5}
            value={instructions}
            onChange={(event) => {
              setInstructions(event.target.value)
            }}
          />
        </FieldLabel>
        <div className="flex flex-col gap-3 rounded-xl border border-border/70 bg-muted/20 p-3">
          <div className="flex items-center justify-between gap-3">
            <div className="flex flex-col gap-0.5">
              <span className="text-[13px] font-medium">Trust worker folders</span>
              <span className="text-[11.5px] text-muted-foreground">
                Accept the folder trust prompt of workers this bot starts in folders only you can write to.
              </span>
            </div>
            <Switch
              aria-label="Accept folder trust for this bot's workers"
              checked={trustWorkerDirs}
              data-bot-field="trust_worker_dirs"
              onCheckedChange={setTrustWorkerDirs}
            />
          </div>
          <span className="text-[13px] font-medium">Prompts this bot may answer in its workers</span>
          {PROMPT_KINDS.map((kind) => (
            <div key={kind.id} className="flex items-center justify-between gap-3">
              <div className="flex flex-col gap-0.5">
                <span className="text-[12.5px]">{kind.label}</span>
                <span className="text-[11.5px] text-muted-foreground">{kind.detail}</span>
              </div>
              <Switch
                aria-label={`Let this bot answer ${kind.label.toLowerCase()} prompts`}
                checked={answerPrompts.includes(kind.id)}
                data-bot-field={`answer_prompts.${kind.id}`}
                onCheckedChange={(checked) => {
                  setAnswerPrompts((kinds) => (checked ? [...kinds, kind.id] : kinds.filter((other) => other !== kind.id)))
                }}
              />
            </div>
          ))}
        </div>
        <div className="flex flex-col gap-3 rounded-xl border border-border/70 bg-muted/20 p-3">
          <div className="flex items-center justify-between gap-3">
            <div className="flex flex-col gap-0.5">
              <span className="text-[13px] font-medium">Voice calls</span>
              <span className="text-[11.5px] text-muted-foreground">
                Allow this bot to ring you when its calling rules apply.
              </span>
            </div>
            <Switch
              aria-label="Allow this bot to call me"
              checked={callsEnabled}
              data-bot-field="calls_enabled"
              onCheckedChange={setCallsEnabled}
            />
          </div>
          <FieldLabel label="When should this bot call you?">
            <Textarea
              className="max-h-28"
              name="call_rules"
              placeholder="Call me only for urgent production alerts, failed deployments, or when I ask you to ring me."
              rows={2}
              value={callRules}
              onChange={(event) => {
                setCallRules(event.target.value)
              }}
            />
          </FieldLabel>
          <div className="grid grid-cols-2 gap-3">
            <FieldLabel label="Voice ID override (optional)">
              <Input
                name="voice_id"
                placeholder="Uses Settings > Voice default"
                value={voiceId}
                onChange={(event) => {
                  setVoiceId(event.target.value)
                }}
              />
            </FieldLabel>
            <FieldLabel label="Cooldown override (seconds)">
              <Input
                min={0}
                name="call_cooldown_secs"
                placeholder="Default from Settings"
                type="number"
                value={callCooldownSecs}
                onChange={(event) => {
                  setCallCooldownSecs(event.target.value)
                }}
              />
            </FieldLabel>
          </div>
        </div>
        <FieldLabel label="Memory, one fact per line">
          <Textarea
            disabled={memory.text === null}
            name="memory"
            placeholder={memory.text === null && memory.error === null ? "Loading…" : "Prefers short answers."}
            rows={3}
            value={memory.text ?? ""}
            onChange={(event) => {
              const text = event.target.value
              setMemory((previous) => (previous.saved === null ? previous : { ...previous, text }))
            }}
          />
        </FieldLabel>
        {memory.error === null ? null : <p className="text-[12px] break-words text-destructive">{memory.error}</p>}
      </div>
      {error !== null ? <p className="break-words pt-3 text-destructive" role="alert">{error}</p> : null}
      <div className="flex justify-end gap-2 border-t pt-4">
        <DialogClose className="rounded-full px-4 text-muted-foreground transition-colors hover:text-foreground">Cancel</DialogClose>
        <Button aria-busy={busy || undefined} disabled={!ready || busy} type="submit">
          {busy ? <LoaderIcon animate loop size={13} /> : null}
          {busy ? "Saving…" : editing === null ? "Create bot" : "Save"}
        </Button>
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
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="flex max-h-[calc(100%-2rem)] w-[520px] flex-col p-5">
        <div className="mb-4 flex items-center justify-between gap-3">
          <DialogTitle className="text-[15px] font-medium">{editing === null ? "New bot" : `Edit ${editing.spec.name}`}</DialogTitle>
          {placePicker}
        </div>
        {place === undefined ? (
          <p className="text-muted-foreground">No place is connected.</p>
        ) : providers === null ? (
          failure === null ? (
            <p className="text-muted-foreground">Loading…</p>
          ) : (
            <p className="break-words text-destructive" role="alert">
              {failure}
            </p>
          )
        ) : editing === null && usableProviders(providers).length === 0 ? (
          <NoReadyProvider />
        ) : (
          <BotForm key={`${place}-${String(editing?.id ?? "new")}`} editing={editing} place={place} providers={providers} onSaved={onSaved} />
        )}
      </DialogContent>
    </Dialog>
  )
}
