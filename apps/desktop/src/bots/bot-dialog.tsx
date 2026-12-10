import { useState, type ReactNode } from "react"

import { Button } from "@/components/base/buttons/button"
import { PendingGlyph } from "@/components/pending-glyph"
import { Input } from "@/components/base/input/input"
import { Modal, ModalBody, ModalFooter, ModalHeader, useModalClose } from "@/components/base/modal/modal"
import { Select, SelectItem } from "@/components/base/select/select"
import { Textarea } from "@/components/base/textarea/textarea"
import { DirectoryField, usePlaceHome } from "@/dialogs/directory-field"
import type { PlaceId } from "@/lib/ipc"
import { cx } from "@/utils/cx"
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

function FieldHint({ children }: { children: ReactNode }) {
  return <span className="text-body-2-regular text-text-tertiary">{children}</span>
}

export function NoReadyProvider({ className }: { className?: string }) {
  return (
    <p className={cx("text-text-secondary", className)} data-no-provider="">
      No provider is ready here yet.{" "}
      <button className="text-text-primary underline underline-offset-2 hover:text-accent-600" type="button" onClick={manageProviders}>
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
  const close = useModalClose()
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
      <ModalBody className="flex flex-col gap-4">
        <div className="flex items-start gap-4">
          <BotAvatar avatar={{ shape, color }} className="rounded-2xl bg-background-secondary-default" size={88} />
          <div className="flex min-w-0 flex-1 flex-col gap-3">
            <Input autoFocus label="Name" name="name" placeholder="Pip" value={name} onChange={setName} />
            <div className="flex flex-wrap gap-1.5" role="radiogroup" aria-label="Color">
              {AVATAR_COLORS.map((swatch) => (
                <button
                  key={swatch}
                  aria-checked={swatch === color}
                  aria-label={swatch}
                  className={cx("size-5 rounded-full ring-offset-2 ring-offset-background-full transition-shadow", swatch === color && "ring-2 ring-border-focus-ring")}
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
              className={cx(
                "rounded-xl border p-1 transition-colors hover:bg-background-secondary-hover",
                option.id === shape ? "border-accent-500 bg-background-secondary-default" : "border-transparent",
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
        <div className="flex flex-col gap-1">
          <Select
            aria-label="Provider"
            disabledKeys={listed.filter((option) => disabledReason(option.status) !== null).map((option) => option.id)}
            label="Provider"
            placeholder="Choose a provider"
            value={provider === "" ? null : provider}
            onChange={(next) => {
              if (typeof next === "string") setProvider(next)
            }}
          >
            {listed.map((option) => {
              const reason = disabledReason(option.status)
              return (
                <SelectItem key={option.id} id={option.id} textValue={option.label}>
                  <span className="flex min-w-0 flex-col">
                    <span>{option.label}</span>
                    {reason === null ? null : <span className="text-body-2-regular text-text-secondary">{reason}</span>}
                  </span>
                </SelectItem>
              )
            })}
          </Select>
          <button className="w-fit text-body-2-medium text-text-secondary hover:text-text-primary" type="button" onClick={manageProviders}>
            Manage providers
          </button>
        </div>
        <div className="flex flex-col gap-1.5" data-bot-field="workspace">
          <span className="text-body-medium text-text-primary">Project folder</span>
          <div className="flex items-center gap-2">
            <div className="min-w-0 flex-1">
              <DirectoryField emptyLabel="No project folder" home={home} place={place} value={workspace} onValueChange={setWorkspace} />
            </div>
            {workspace === "" ? null : (
              <Button variant="quiet" size="small" onClick={() => { setWorkspace("") }}>
                Clear
              </Button>
            )}
          </div>
          <FieldHint>The agent works here, and its memory, wiki and new workers default to this folder.</FieldHint>
        </div>
        <Textarea label="Soul" name="soul" placeholder="Cheerful, curious, never wordy." rows={2} value={soul} onChange={setSoul} />
        <Input
          autoCapitalize="off"
          autoCorrect="off"
          hint="Extra arguments for the provider CLI, split like a shell line with quotes respected. They are added after the agent's own arguments."
          label="Additional parameters"
          name="extra_args"
          placeholder="--model glm-5 --settings ./glm.json"
          spellCheck="false"
          value={extraArgs}
          onChange={setExtraArgs}
        />
      </ModalBody>
      {error !== null ? (
        <p className="break-words px-4 pt-2 text-text-destructive" role="alert">
          {error}
        </p>
      ) : null}
      <ModalFooter>
        <Button variant="secondary" onClick={close}>
          Cancel
        </Button>
        <Button aria-busy={busy || undefined} disabled={!ready || busy} leadingIcon={busy ? PendingGlyph : undefined} type="submit">
          {busy ? "Saving…" : editing === null ? "Create agent" : "Save"}
        </Button>
      </ModalFooter>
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
    <Modal className="max-h-[calc(100dvh-2rem)]" isOpen={open} size="md" onOpenChange={onOpenChange}>
      <ModalHeader title={editing === null ? "New persistent agent" : `Edit ${editing.spec.name}`}>
        {placePicker}
      </ModalHeader>
      {place === undefined ? (
        <p className="px-4 text-text-secondary">No place is connected.</p>
      ) : providers === null ? (
        failure === null ? (
          <p className="px-4 text-text-secondary">Loading…</p>
        ) : (
          <p className="break-words px-4 text-text-destructive" role="alert">
            {failure}
          </p>
        )
      ) : editing === null && usableProviders(providers).length === 0 ? (
        <NoReadyProvider className="px-4" />
      ) : (
        <BotForm key={`${place}-${String(editing?.id ?? "new")}`} editing={editing} place={place} providers={providers} onSaved={onSaved} />
      )}
    </Modal>
  )
}
