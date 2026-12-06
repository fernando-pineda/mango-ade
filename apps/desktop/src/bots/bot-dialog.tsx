import { useState, type ReactNode } from "react"

import { LoaderIcon } from "@/components/animate-ui/icons/loader"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Textarea } from "@/components/ui/textarea"
import { Dialog, DialogClose, DialogContent, DialogTitle } from "@/components/ui/dialog"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select"
import { DirectoryField, usePlaceHome } from "@/dialogs/directory-field"
import type { PlaceId } from "@/lib/ipc"
import { cn } from "@/lib/utils"
import { settingsSectionStore, viewStore } from "@/state/view"

import { AVATAR_COLORS, AVATAR_SHAPES, BotAvatar } from "./bot-avatar"
import { botEditorStore, usableProviders } from "./store"
import { saveBot, type Bot, type BotSpec, type Provider } from "./ipc"

export type BotFormFields = {
  name: string
  shape: string
  color: string
  provider: string
  soul: string
  workspace: string
  extraArgs: string
}

export function botSpecFromForm(editing: Bot | null, fields: BotFormFields): BotSpec {
  return {
    name: fields.name.trim(),
    avatar: { shape: fields.shape, color: fields.color },
    provider: fields.provider,
    effort: editing !== null && editing.spec.provider === fields.provider ? editing.spec.effort : null,
    soul: fields.soul,
    instructions: editing?.spec.instructions ?? "",
    workspace: fields.workspace === "" ? null : fields.workspace,
    extra_args: fields.extraArgs.trim(),
  }
}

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
    case "needs-vault-entry":
      return "Needs vault entry"
    case "vault-unreadable":
      return "Unavailable"
  }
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
  const [soul, setSoul] = useState(editing?.spec.soul ?? "")
  const [workspace, setWorkspace] = useState(editing?.spec.workspace ?? "")
  const [extraArgs, setExtraArgs] = useState(editing?.spec.extra_args ?? "")
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const home = usePlaceHome(place)
  const chosen = providers.find((candidate) => candidate.id === provider)
  const listed = providers.filter((candidate) => candidate.status.state === "ready" || candidate.id === editing?.spec.provider)
  const ready = name.trim() !== "" && chosen?.status.state === "ready" && !busy

  const submit = async () => {
    if (!ready) return
    setBusy(true)
    setError(null)
    try {
      onSaved(await saveBot(place, editing?.id ?? null, botSpecFromForm(editing, { name, shape, color, provider, soul, workspace, extraArgs })))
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
        <FieldLabel label="Provider">
          <Select
            value={provider}
            onValueChange={(next) => {
              if (typeof next !== "string") return
              setProvider(next)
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
            The agent works here, and its memory, wiki and new workers default to this folder.
          </span>
        </div>
        <FieldLabel label="Soul">
          <Textarea name="soul" placeholder="Cheerful, curious, never wordy." rows={2} value={soul} onChange={(event) => { setSoul(event.target.value) }} />
        </FieldLabel>
        <div className="flex flex-col gap-1.5">
          <FieldLabel label="Additional parameters">
            <Input
              autoCapitalize="off"
              autoCorrect="off"
              name="extra_args"
              placeholder="--model glm-5 --settings ./glm.json"
              spellCheck={false}
              value={extraArgs}
              onChange={(event) => {
                setExtraArgs(event.target.value)
              }}
            />
          </FieldLabel>
          <span className="text-[11.5px] text-muted-foreground">
            Extra arguments for the provider CLI, split like a shell line with quotes respected. They are added after the agent's own arguments.          </span>
        </div>
      </div>
      {error !== null ? <p className="break-words pt-3 text-destructive" role="alert">{error}</p> : null}
      <div className="flex justify-end gap-2 border-t pt-4">
        <DialogClose className="rounded-full px-4 text-muted-foreground transition-colors hover:text-foreground">Cancel</DialogClose>
        <Button aria-busy={busy || undefined} disabled={!ready || busy} type="submit">
          {busy ? <LoaderIcon animate loop size={13} /> : null}
          {busy ? "Saving…" : editing === null ? "Create agent" : "Save"}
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
          <DialogTitle className="text-[15px] font-medium">{editing === null ? "New persistent agent" : `Edit ${editing.spec.name}`}</DialogTitle>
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
