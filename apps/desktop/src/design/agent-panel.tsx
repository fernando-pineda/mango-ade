import { RiAddLine, RiDeleteBinLine, RiPencilLine } from "@remixicon/react"
import { useEffect, useMemo, useState } from "react"

import {
  PromptInput,
  PromptInputAttachButton,
  PromptInputBody,
  PromptInputSubmit,
  PromptInputTextarea,
  PromptInputToolbar,
  PromptInputTools,
} from "@/components/ai-elements/prompt-input"
import { Button } from "@/components/base/buttons/button"
import { Modal, ModalBody, ModalFooter, ModalHeader } from "@/components/base/modal/modal"
import type { PlaceId } from "@/lib/ipc"
import { cx } from "@/utils/cx"
import { BotStatusAvatar } from "@/bots/bot-avatar"
import { chatAvatarState, ChatTranscript, QueuedMessages, useBotChat, useChatActions } from "@/bots/chat"
import { isChatBusy, type BotChatState } from "@/bots/chat-store"
import { ComposerAttachmentTiles } from "@/bots/composer-attachments"
import { useBotDraft, useBotDraftFiles } from "@/bots/drafts"
import type { Bot, ListedBot, Outgoing } from "@/bots/ipc"
import { botsStore, refreshBots } from "@/bots/store"

import { contextAttachment, designContext } from "./agent-context"
import { RiRobot2Line, RiSparklingLine } from "./icons"
import { DESIGN_SYSTEMS, designSystem, systemComponents, withSystem } from "./design-systems"
import { agentEditStore } from "./signals"
import { allSkills, BUILTIN_SKILLS, MAX_CUSTOM_SKILLS, MAX_SKILL_BODY, removedSkill, savedSkill, skillId, toggled } from "./skills"
import { addLibraryItems, designStore, setDesignSystem, setSkills } from "./store"
import type { CustomSkill } from "./types"

const AGENT_KEY = "mango.design-agent.v1"
const SELECT = "h-8 min-w-0 flex-1 cursor-pointer truncate rounded-lg bg-background-tertiary-default px-2 text-body-2-medium text-text-primary outline-none focus-visible:ring-2 focus-visible:ring-border-focus-ring"
const FIELD = "w-full rounded-xl border border-border-button-default bg-background-primary-default px-3 py-2 text-body-regular text-text-primary outline-none placeholder:text-text-placeholder focus:border-border-focus-ring"

function savedAgents(): Record<string, number> {
  try {
    const parsed: unknown = JSON.parse(localStorage.getItem(AGENT_KEY) ?? "{}")
    return typeof parsed === "object" && parsed !== null ? (parsed as Record<string, number>) : {}
  } catch {
    return {}
  }
}

export function pickDesignAgent(bots: readonly ListedBot[], saved: number | undefined, project: string | undefined): ListedBot | undefined {
  const name = project?.trim().toLowerCase() ?? ""
  return bots.find((item) => item.bot.id === saved) ?? (name === "" ? undefined : bots.find((item) => item.bot.spec.name.trim().toLowerCase() === name)) ?? bots[0]
}

function useDesignAgent(place: PlaceId, bots: readonly ListedBot[]): [ListedBot | undefined, (id: number) => void] {
  const project = designStore.use((state) => state.project)
  const key = `${place}:${String(project?.id ?? "")}`
  const [chosen, setChosen] = useState<{ key: string; id: number } | null>(null)
  const saved = chosen?.key === key ? chosen.id : savedAgents()[key]
  return [
    pickDesignAgent(bots, saved, project?.name),
    (id) => {
      setChosen({ key, id })
      localStorage.setItem(AGENT_KEY, JSON.stringify({ ...savedAgents(), [key]: id }))
    },
  ]
}

function currentContext(): string | null {
  const { project, pages, activePage, cache, selection } = designStore.get()
  if (project === null) return null
  return designContext({ project, page: pages.find((page) => page.id === activePage) ?? null, entry: activePage === null ? undefined : cache.get(activePage), selection })
}

function withDesignContext(outgoing: Outgoing): Outgoing {
  const context = currentContext()
  return context === null ? outgoing : { ...outgoing, files: [...outgoing.files, contextAttachment(context)] }
}

function ContextChip() {
  const names = designStore.use((state) => {
    const entry = state.activePage === null ? undefined : state.cache.get(state.activePage)
    return state.selection.map((id) => entry?.index.byId.get(id)?.name ?? id).join(", ")
  })
  const page = designStore.use((state) => state.pages.find((item) => item.id === state.activePage)?.name ?? "")
  return (
    <p className="truncate px-2 pb-1.5 text-caption-1-regular text-text-secondary" data-agent-context="">
      Context: {names === "" ? "no selection" : names} · {page}
    </p>
  )
}

function DesignComposer({ place, bot, chat }: { place: PlaceId; bot: Bot; chat: BotChatState }) {
  const draft = useBotDraft(place, bot.id)
  const draftFiles = useBotDraftFiles(place, bot.id)
  const { submit, stop, setDraft, setFiles, unqueue, steerQueued } = useChatActions(place, bot.id, withDesignContext)
  const busy = isChatBusy(chat)
  return (
    <div className="shrink-0 px-2 pt-1 pb-2" data-agent-composer="">
      <QueuedMessages className="mb-2" queue={chat.queue} replying={busy} onRemove={unqueue} onSteer={steerQueued} />
      <ContextChip />
      <PromptInput
        allowSubmitWhileBusy
        busy={busy}
        files={draftFiles}
        value={draft}
        variant="pill"
        onFilesChange={setFiles}
        onSubmit={submit}
        onValueChange={setDraft}
      >
        <ComposerAttachmentTiles className="px-3 pt-2 pb-0" />
        <PromptInputBody>
          <PromptInputTextarea aria-label={`Ask ${bot.spec.name} about this design`} className="px-4 pt-3 pb-1" placeholder="Ask to design or change the selection" />
        </PromptInputBody>
        <PromptInputToolbar className="px-2 pt-0.5 pb-2">
          <PromptInputTools className="gap-1">
            <PromptInputAttachButton className="size-8 rounded-full text-text-secondary hover:bg-background-tertiary-default hover:text-text-primary" icon={<RiAddLine size={16} />} size="small" />
          </PromptInputTools>
          <PromptInputTools className="shrink-0 gap-1">
            <PromptInputSubmit busy={busy} sendLabel="Send to agent" status={chat.status === "sending" ? "submitted" : busy ? "streaming" : "ready"} stopLabel="Stop response" onStop={stop} />
          </PromptInputTools>
        </PromptInputToolbar>
      </PromptInput>
    </div>
  )
}

function SkillDialog({ initial, taken, onSave, onClose }: { initial: CustomSkill | null; taken: readonly string[]; onSave: (skill: CustomSkill) => void; onClose: () => void }) {
  const [name, setName] = useState(initial?.name ?? "")
  const [body, setBody] = useState(initial?.body ?? "")
  const valid = name.trim() !== "" && body.trim() !== ""
  const save = () => {
    if (!valid) return
    onSave({ id: initial?.id ?? skillId(name, taken), name: name.trim().slice(0, 64), body: body.trim() })
    onClose()
  }
  return (
    <Modal
      isOpen
      size="sm"
      onOpenChange={(open) => {
        if (!open) onClose()
      }}
    >
      <ModalHeader title={initial === null ? "New skill" : "Edit skill"} />
      <ModalBody>
        <label className="flex flex-col gap-1.5">
          <span className="text-body-2-medium text-text-secondary">Name</span>
          <input
            autoFocus
            className={FIELD}
            data-skill-name=""
            maxLength={64}
            value={name}
            onChange={(event) => {
              setName(event.target.value)
            }}
          />
        </label>
        <label className="mt-3 flex flex-col gap-1.5">
          <span className="text-body-2-medium text-text-secondary">Guidance for the agent</span>
          <textarea
            className={cx(FIELD, "min-h-32 resize-y")}
            data-skill-body=""
            maxLength={MAX_SKILL_BODY}
            value={body}
            onChange={(event) => {
              setBody(event.target.value)
            }}
          />
        </label>
      </ModalBody>
      <ModalFooter>
        <Button size="small" variant="secondary" onClick={onClose}>
          Cancel
        </Button>
        <Button data-skill-save="" disabled={!valid} size="small" onClick={save}>
          Save skill
        </Button>
      </ModalFooter>
    </Modal>
  )
}

function SkillsPanel() {
  const skills = designStore.use((state) => state.project?.settings.skills)
  const [editing, setEditing] = useState<CustomSkill | "new" | null>(null)
  if (skills === undefined) return null
  const custom = new Set(skills.custom.map((skill) => skill.id))
  return (
    <div className="flex max-h-64 flex-col gap-0.5 overflow-y-auto border-b border-separator-border px-2 py-2" data-skills-panel="">
      {allSkills(skills.custom).map((skill) => (
        <div key={skill.id} className="group flex items-center gap-2 rounded-lg px-1.5 py-1 hover:bg-background-tertiary-default" data-skill={skill.id}>
          <input
            aria-label={`${skill.name} skill`}
            checked={skills.enabled.includes(skill.id)}
            className="size-3.5 shrink-0 cursor-pointer accent-[var(--color-accent-500)]"
            type="checkbox"
            onChange={(event) => {
              void setSkills(toggled(skills, skill.id, event.target.checked))
            }}
          />
          <span className="min-w-0 flex-1">
            <span className="block truncate text-body-2-medium text-text-primary">{skill.name}</span>
            <span className="block truncate text-caption-2-regular text-text-tertiary">{skill.description}</span>
          </span>
          {custom.has(skill.id) ? (
            <span className="flex shrink-0 gap-0.5 opacity-0 group-focus-within:opacity-100 group-hover:opacity-100">
              <button
                aria-label={`Edit ${skill.name}`}
                className="flex size-6 items-center justify-center rounded-md text-foreground-icon-secondary hover:bg-background-secondary-default"
                type="button"
                onClick={() => {
                  setEditing(skills.custom.find((item) => item.id === skill.id) ?? null)
                }}
              >
                <RiPencilLine aria-hidden size={13} />
              </button>
              <button
                aria-label={`Delete ${skill.name}`}
                className="flex size-6 items-center justify-center rounded-md text-text-destructive hover:bg-background-secondary-default"
                type="button"
                onClick={() => {
                  void setSkills(removedSkill(skills, skill.id))
                }}
              >
                <RiDeleteBinLine aria-hidden size={13} />
              </button>
            </span>
          ) : null}
        </div>
      ))}
      <button
        className="mt-1 flex h-7 items-center gap-1.5 rounded-lg px-1.5 text-body-2-medium text-text-secondary hover:bg-background-tertiary-default hover:text-text-primary disabled:opacity-50"
        data-skill-new=""
        disabled={skills.custom.length >= MAX_CUSTOM_SKILLS}
        type="button"
        onClick={() => {
          setEditing("new")
        }}
      >
        <RiAddLine aria-hidden size={14} />
        New skill
      </button>
      {editing !== null ? (
        <SkillDialog
          initial={editing === "new" ? null : editing}
          taken={[...BUILTIN_SKILLS.map((skill) => skill.id), ...skills.custom.map((skill) => skill.id)]}
          onClose={() => {
            setEditing(null)
          }}
          onSave={(skill) => {
            void setSkills(savedSkill(skills, skill))
          }}
        />
      ) : null}
    </div>
  )
}

function DesignSystemPicker() {
  const project = designStore.use((state) => state.project)
  if (project === null) return null
  const active = designSystem(project.settings.designSystem)
  return (
    <div className="flex items-center gap-1.5">
      <select
        aria-label="Design system"
        className={SELECT}
        data-design-system=""
        value={active?.id ?? ""}
        onChange={(event) => {
          const system = designSystem(event.target.value)
          if (system !== undefined) void setDesignSystem(system.id, withSystem(project.settings.tokens, system))
        }}
      >
        {active === undefined ? <option value="">Project tokens</option> : null}
        {DESIGN_SYSTEMS.map((system) => (
          <option key={system.id} title={system.description} value={system.id}>
            {system.name}
          </option>
        ))}
      </select>
      <button
        aria-label="Add design system components to the library"
        className="flex size-8 shrink-0 items-center justify-center rounded-lg text-foreground-icon-secondary hover:bg-background-tertiary-default"
        data-seed-components=""
        title="Add Button, Card, Input and Badge components bound to these tokens"
        type="button"
        onClick={() => {
          void addLibraryItems(systemComponents())
        }}
      >
        <RiAddLine aria-hidden size={16} />
      </button>
    </div>
  )
}

function AgentChat({ place, listed }: { place: PlaceId; listed: ListedBot }) {
  const chat = useBotChat(place, listed.bot.id, listed.replying)
  const editing = agentEditStore.use((edit) => edit !== null)
  const state = chatAvatarState(chat)
  return (
    <>
      <div className="flex shrink-0 items-center gap-2 px-3 pt-1 pb-1.5">
        <BotStatusAvatar avatar={listed.bot.spec.avatar} size={20} state={state} />
        <span className="truncate text-caption-1-regular text-text-secondary" data-agent-status={editing ? "editing" : state}>
          {editing ? "Editing the canvas" : state === "idle" ? "Ready" : state === "thinking" ? "Thinking" : "Working"}
        </span>
      </div>
      <div className="relative flex min-h-0 flex-1 flex-col" data-agent-chat="">
        <ChatTranscript bot={listed.bot} chat={chat} place={place} />
      </div>
      <DesignComposer bot={listed.bot} chat={chat} place={place} />
    </>
  )
}

export default function AgentPanel() {
  const place = designStore.use((state) => state.place)
  const bots = botsStore.use((state) => (place === null ? undefined : state.get(place)?.bots))
  const [skillsOpen, setSkillsOpen] = useState(false)
  const enabled = designStore.use((state) => state.project?.settings.skills.enabled.length ?? 0)
  useEffect(() => {
    if (place !== null) void refreshBots(place)
  }, [place])
  const list = useMemo(() => bots ?? [], [bots])
  const [listed, choose] = useDesignAgent(place ?? "", list)
  if (place === null) return null
  return (
    <div className="flex min-h-0 flex-1 flex-col" data-agent-panel="">
      <div className="flex shrink-0 flex-col gap-1.5 border-b border-separator-border px-2 py-2">
        <div className="flex items-center gap-1.5">
          <select
            aria-label="Agent"
            className={SELECT}
            data-agent-picker=""
            disabled={list.length === 0}
            value={listed?.bot.id ?? ""}
            onChange={(event) => {
              choose(Number(event.target.value))
            }}
          >
            {list.length === 0 ? <option value="">No agents on this machine</option> : null}
            {list.map((item) => (
              <option key={item.bot.id} value={item.bot.id}>
                {item.bot.spec.name}
              </option>
            ))}
          </select>
          <button
            aria-expanded={skillsOpen}
            className={cx("flex h-8 shrink-0 items-center gap-1 rounded-lg px-2 text-body-2-medium outline-none hover:bg-background-tertiary-default focus-visible:ring-2 focus-visible:ring-border-focus-ring", skillsOpen ? "bg-background-tertiary-default text-text-primary" : "text-text-secondary")}
            data-skills-toggle=""
            type="button"
            onClick={() => {
              setSkillsOpen((open) => !open)
            }}
          >
            <RiSparklingLine aria-hidden size={14} />
            Skills{enabled > 0 ? ` ${String(enabled)}` : ""}
          </button>
        </div>
        <DesignSystemPicker />
      </div>
      {skillsOpen ? <SkillsPanel /> : null}
      {listed === undefined ? (
        <div className="flex flex-1 flex-col items-center justify-center gap-2 px-4 text-center text-caption-1-regular text-text-tertiary">
          <RiRobot2Line aria-hidden size={24} />
          Create an agent in the Agents tab to design with it here.
        </div>
      ) : (
        <AgentChat key={`${place}-${String(listed.bot.id)}`} listed={listed} place={place} />
      )}
    </div>
  )
}
