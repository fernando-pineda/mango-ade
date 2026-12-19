import { useId, useMemo, useState, type ReactNode } from "react"

import { AgentCreator, AgentCreatorCard, AgentCreatorRow } from "@/components/application/agent-creator/agent-creator"
import { Button } from "@/components/base/buttons/button"
import { PendingGlyph } from "@/components/pending-glyph"
import { Input } from "@/components/base/input/input"
import { Modal, ModalBody, ModalFooter, ModalHeader, useModalClose } from "@/components/base/modal/modal"
import { Select, SelectItem } from "@/components/base/select/select"
import { Switch } from "@/components/base/switch/switch"
import { Textarea } from "@/components/base/textarea/textarea"
import { DirectoryField, usePlaceHome } from "@/dialogs/directory-field"
import type { PlaceId } from "@/lib/ipc"
import { cx } from "@/utils/cx"
import { settingsSectionStore, viewStore } from "@/state/view"

import { AVATAR_COLORS, DEFAULT_AVATAR, avatarConfig, avatarHex, resolveEyes } from "./avatar-model"
import { botEditorStore, botSidebarStore, usableProviders } from "./store"
import { saveBot, type Bot, type BotSpec, type Provider } from "./ipc"

export type BotFormFields = {
  name: string
  shape: string
  color: string
  eyes: string
  provider: string
  soul: string
  workspace: string
  extraArgs: string
  orchestrate: boolean
  notifications: boolean
}

export function botSpecFromForm(editing: Bot | null, fields: BotFormFields): BotSpec {
  const kept = editing?.spec.provider === fields.provider ? editing.spec : null
  return {
    name: fields.name.trim(),
    avatar: { shape: fields.shape, color: fields.color, eyes: fields.eyes },
    provider: fields.provider,
    model: kept?.model ?? null,
    effort: kept?.effort ?? null,
    soul: fields.soul,
    instructions: editing?.spec.instructions ?? "",
    workspace: fields.workspace === "" ? null : fields.workspace,
    extra_args: fields.extraArgs.trim(),
    orchestrate: fields.orchestrate,
    notifications: fields.notifications,
  }
}

export function specChanged(saved: BotSpec, next: BotSpec): boolean {
  return (
    saved.name !== next.name ||
    saved.avatar.shape !== next.avatar.shape ||
    saved.avatar.color !== next.avatar.color ||
    resolveEyes(saved.avatar.eyes) !== resolveEyes(next.avatar.eyes) ||
    saved.provider !== next.provider ||
    saved.soul !== next.soul ||
    (saved.workspace ?? null) !== next.workspace ||
    saved.extra_args !== next.extra_args ||
    (saved.orchestrate ?? true) !== next.orchestrate ||
    (saved.notifications ?? true) !== next.notifications
  )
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
  botSidebarStore.set(false)
  settingsSectionStore.set("providers")
  viewStore.set("settings")
}

function firstUsable(providers: readonly Provider[]): string {
  return providers.find((provider) => provider.status.state === "ready")?.id ?? ""
}

export function providerReason(status: Provider["status"]): string | null {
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
    case "needs-login":
      return "Needs a login — see Settings"
    case "cannot-start":
      return "Cannot start"
  }
}

function PanelBody({ className, children }: { className?: string; children: ReactNode }) {
  return <div className={className}>{children}</div>
}

function PanelFooter({ children }: { children: ReactNode }) {
  return <div className="mt-3 flex justify-end">{children}</div>
}

export function BotForm({
  place,
  editing,
  providers,
  variant = "modal",
  onSaved,
}: {
  place: PlaceId
  editing: Bot | null
  providers: readonly Provider[]
  variant?: "modal" | "panel"
  onSaved: (bot: Bot) => void
}) {
  const panel = variant === "panel"
  const Body = panel ? PanelBody : ModalBody
  const Footer = panel ? PanelFooter : ModalFooter
  const [name, setName] = useState(editing?.spec.name ?? "")
  const [shape, setShape] = useState(editing?.spec.avatar.shape ?? DEFAULT_AVATAR.shape)
  const [color, setColor] = useState(editing?.spec.avatar.color ?? DEFAULT_AVATAR.color)
  const [eyes, setEyes] = useState<string>(resolveEyes(editing?.spec.avatar.eyes))
  const [provider, setProvider] = useState(editing?.spec.provider ?? firstUsable(providers))
  const [soul, setSoul] = useState(editing?.spec.soul ?? "")
  const [workspace, setWorkspace] = useState(editing?.spec.workspace ?? "")
  const [extraArgs, setExtraArgs] = useState(editing?.spec.extra_args ?? "")
  const [orchestrate, setOrchestrate] = useState(editing?.spec.orchestrate ?? true)
  const [notifications, setNotifications] = useState(editing?.spec.notifications ?? true)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const close = useModalClose()
  const id = useId()
  const config = useMemo(() => avatarConfig({ shape, color, eyes }, "idle"), [shape, color, eyes])
  const home = usePlaceHome(place)
  const chosen = providers.find((candidate) => candidate.id === provider)
  const listed = providers.filter((candidate) => candidate.status.state === "ready" || candidate.id === editing?.spec.provider)
  const spec = botSpecFromForm(editing, { name, shape, color, eyes, provider, soul, workspace, extraArgs, orchestrate, notifications })
  const changed = editing === null || specChanged(editing.spec, spec)
  const ready = name.trim() !== "" && chosen?.status.state === "ready" && changed && !busy

  const submit = async () => {
    if (!ready) return
    setBusy(true)
    setError(null)
    try {
      onSaved(await saveBot(place, editing?.id ?? null, spec))
      if (panel) setBusy(false)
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
      <Body className="flex flex-col">
        <AgentCreator
          color={avatarHex(color)}
          config={config}
          label={name.trim() === "" ? "New agent" : name.trim()}
          swatches={AVATAR_COLORS}
          onColorChange={setColor}
          onEyesChange={setEyes}
          onShapeChange={setShape}
        >
          <AgentCreatorCard>
            <AgentCreatorRow htmlFor={`${id}-name`} label="Name">
              <Input autoFocus={!panel} id={`${id}-name`} name="name" placeholder="Pip" size="small" value={name} onChange={setName} />
            </AgentCreatorRow>
            <AgentCreatorRow label="Provider">
              <div className="flex flex-col items-start gap-1">
                <Select
                  aria-label="Provider"
                  className="w-full"
                  disabledKeys={listed.filter((option) => providerReason(option.status) !== null).map((option) => option.id)}
                  placeholder="Choose a provider"
                  size="sm"
                  value={provider === "" ? null : provider}
                  onChange={(next) => {
                    if (typeof next !== "string") return
                    setProvider(next)
                  }}
                >
                  {listed.map((option) => {
                    const reason = providerReason(option.status)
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
            </AgentCreatorRow>
          </AgentCreatorCard>
          <AgentCreatorCard className="flex flex-col gap-4 p-3">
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
            <div className="flex flex-col gap-1.5" data-bot-field="orchestrate">
              <Switch isSelected={orchestrate} name="orchestrate" size="sm" onChange={setOrchestrate}>
                <span className="text-body-medium text-text-primary">Orchestrate workers</span>
              </Switch>
              <FieldHint>
                {orchestrate ? "The agent hands coding and implementation work to worker sessions it launches." : "The agent does every task directly itself, without launching workers."}
              </FieldHint>
            </div>
            <div className="flex flex-col gap-1.5" data-bot-field="notifications">
              <Switch isSelected={notifications} name="notifications" size="sm" onChange={setNotifications}>
                <span className="text-body-medium text-text-primary">Notifications</span>
              </Switch>
              <FieldHint>
                {notifications ? "You get a desktop and push alert when the agent finishes a reply to you." : "No desktop or push alerts from this agent."}
              </FieldHint>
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
          </AgentCreatorCard>
        </AgentCreator>
      </Body>
      {error !== null ? (
        <p className={cx("break-words pt-2 text-text-destructive", !panel && "px-4")} role="alert">
          {error}
        </p>
      ) : null}
      <Footer>
        {panel ? null : (
          <Button variant="secondary" onClick={close}>
            Cancel
          </Button>
        )}
        <Button aria-busy={busy || undefined} disabled={!ready || busy} leadingIcon={busy ? PendingGlyph : undefined} type="submit">
          {busy ? "Saving…" : editing === null ? "Create agent" : "Save"}
        </Button>
      </Footer>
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
  const showsForm = place !== undefined && providers !== null && (editing !== null || usableProviders(providers).length > 0)
  return (
    <Modal className={cx("max-h-[calc(100dvh-2rem)]", showsForm && "max-sm:h-full")} isOpen={open} size="md" onOpenChange={onOpenChange}>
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
