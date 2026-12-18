import { RiRobot2Line } from "@remixicon/react"
import { useEffect, useMemo, useRef, useState, type ClipboardEvent, type KeyboardEvent, type RefObject } from "react"

import { usePromptInputContext } from "@/components/ai-elements/prompt-input"
import {
  TokenInput,
  toText,
  type Token,
  type TokenInputHandle,
  type TokenInputValue,
  type TokenTrigger,
} from "@/components/base/token-input/token-input"
import type { PlaceId } from "@/lib/ipc"
import { report } from "@/lib/report"
import { createStore } from "@/lib/store"
import { cx } from "@/utils/cx"

import {
  AGENT_MENTION_TYPE,
  agentMentionCodec,
  agentSuggestions,
  GROUP_MENTION_TYPE,
  groupSuggestions,
  mentionAvatar,
  parseMentions,
  suggestionToken,
  type AgentMention,
  type AgentSuggestion,
  type GroupSource,
} from "./agent-mentions"
import { BotAvatar } from "./bot-avatar"
import { GroupAvatar } from "./group-avatar"
import { peerBots, type Avatar, type ListedBot, type ListedGroup, type PeerBot } from "./ipc"
import { botsStore, organizationStore } from "./store"

export const peerAgentsStore = createStore<ReadonlyMap<PlaceId, readonly PeerBot[]>>(new Map())

const loading = new Map<PlaceId, Promise<void>>()

function loadPeerAgents(place: PlaceId): Promise<void> {
  const pending =
    loading.get(place) ??
    peerBots(place)
      .then((peers) => {
        peerAgentsStore.set(new Map(peerAgentsStore.get()).set(place, peers))
      })
      .finally(() => {
        loading.delete(place)
      })
  loading.set(place, pending)
  return pending
}

function usePeerAgents(place: PlaceId): readonly PeerBot[] | undefined {
  const peers = peerAgentsStore.use((current) => current.get(place))
  useEffect(() => {
    loadPeerAgents(place).catch(report)
  }, [place])
  return peers
}

function groupAvatars(listed: ListedGroup, bots: readonly ListedBot[]): Avatar[] {
  return listed.group.spec.members.flatMap((member) => {
    const found = bots.find((candidate) => candidate.bot.id === member.bot)
    return found === undefined ? [] : [found.bot.spec.avatar]
  })
}

export function useAgentSuggestions(place: PlaceId, bot: number): AgentSuggestion[] | null {
  const peers = usePeerAgents(place)
  const groups = organizationStore.use((current) => current.get(place)?.groups)
  const bots = botsStore.use((current) => current.get(place)?.bots)
  return useMemo(() => {
    if (peers === undefined) return null
    const machine = peers.find((peer) => peer.local)?.place
    const sources: GroupSource[] =
      machine === undefined
        ? []
        : (groups ?? [])
            .filter((listed) => listed.group.spec.members.some((member) => member.bot === bot))
            .map((listed) => ({ place: machine, id: listed.group.id, name: listed.group.spec.name, avatars: groupAvatars(listed, bots ?? []) }))
    return agentSuggestions(peers, bot, sources)
  }, [peers, bot, groups, bots])
}

export function useGroupSuggestions(place: PlaceId, members: readonly number[]): AgentSuggestion[] | null {
  const peers = usePeerAgents(place)
  return useMemo(() => (peers === undefined ? null : groupSuggestions(peers, members)), [peers, members])
}

function MentionAvatar({ avatar, size }: { avatar: Avatar | null; size: number }) {
  if (avatar === null) return <RiRobot2Line aria-hidden className="shrink-0 text-foreground-icon-secondary" size={size} />
  return <BotAvatar avatar={avatar} size={size} />
}

function useMentionedGroupAvatars(place: PlaceId, target: string): readonly Avatar[] {
  const listed = organizationStore.use((current) => current.get(place)?.groups.find((candidate) => String(candidate.group.id) === target.slice(target.lastIndexOf(":") + 1)))
  const bots = botsStore.use((current) => current.get(place)?.bots)
  return useMemo(() => (listed === undefined ? [] : groupAvatars(listed, bots ?? [])), [listed, bots])
}

function GroupMentionAvatar({ place, target, size }: { place: PlaceId; target: string; size: number }) {
  return <GroupAvatar avatars={useMentionedGroupAvatars(place, target)} size={size} />
}

export function MentionChip({ place, mention }: { place: PlaceId; mention: AgentMention }) {
  const group = mention.kind === GROUP_MENTION_TYPE
  const avatar = peerAgentsStore.use((current) => mentionAvatar(current.get(place), mention.target))
  return (
    <span
      className="mx-px inline-flex max-w-full items-center gap-1 rounded-md bg-dropdown-item-hover-background px-1 align-bottom text-body-medium whitespace-nowrap text-text-primary"
      {...(group ? { "data-group-mention": mention.target } : { "data-agent-mention": mention.target })}
    >
      {group ? <GroupMentionAvatar place={place} size={16} target={mention.target} /> : <MentionAvatar avatar={avatar} size={16} />}
      <span className="truncate">{mention.label}</span>
    </span>
  )
}

export function MentionText({ place, text }: { place: PlaceId; text: string }) {
  const segments = useMemo(() => parseMentions(text), [text])
  return segments.map((segment, index) =>
    typeof segment === "string" ? segment : <MentionChip key={`${segment.target}-${String(index)}`} mention={segment} place={place} />,
  )
}

function agentTrigger(suggestions: readonly AgentSuggestion[] | null, touch: boolean): TokenTrigger<AgentSuggestion> {
  return {
    char: "@",
    type: AGENT_MENTION_TYPE,
    title: "Agents and groups",
    items: suggestions ?? [],
    ...(suggestions === null ? { emptyState: "Loading agents…" } : {}),
    toToken: suggestionToken,
    renderItem: (item) => (
      <span className={cx("flex min-w-0 flex-1 items-center gap-2", touch && "min-h-8")} data-agent-suggestion={item.id}>
        {item.group === undefined ? <MentionAvatar avatar={item.avatar} size={touch ? 24 : 20} /> : <GroupAvatar avatars={item.group} size={touch ? 24 : 20} />}
        <span className="min-w-0 flex-1 truncate text-body-medium text-text-primary">{item.label}</span>
        {item.description === undefined ? null : (
          <span className="max-w-[45%] shrink-0 truncate text-body-2-regular text-text-tertiary">{item.description}</span>
        )}
      </span>
    ),
  }
}

function useCodecValue(text: string, onText: (next: string) => void) {
  const [last, setLast] = useState<{ text: string; value: TokenInputValue }>(() => ({ text, value: agentMentionCodec.parse(text) }))
  const value = useMemo(() => (last.text === text ? last.value : agentMentionCodec.parse(text)), [last, text])
  const change = (next: TokenInputValue) => {
    const serialized = toText(next, agentMentionCodec)
    setLast({ text: serialized, value: next })
    onText(serialized)
  }
  return { value, change }
}

export function AgentMentionInput({
  value: text,
  place,
  suggestions,
  ariaLabel,
  placeholder,
  className,
  disabled = false,
  autoFocus = false,
  touch = false,
  handle,
  onValueChange,
  onSubmit,
  onKeyDown,
  onPasteCapture,
}: {
  value: string
  place: PlaceId
  suggestions: readonly AgentSuggestion[] | null
  ariaLabel: string
  placeholder?: string
  className?: string
  disabled?: boolean
  autoFocus?: boolean
  touch?: boolean
  handle?: RefObject<TokenInputHandle | null>
  onValueChange: (next: string) => void
  onSubmit: () => void
  onKeyDown?: (event: KeyboardEvent<HTMLDivElement>) => void
  onPasteCapture?: (event: ClipboardEvent<HTMLDivElement>) => void
}) {
  const own = useRef<TokenInputHandle>(null)
  const input = handle ?? own
  const { value, change } = useCodecValue(text, onValueChange)
  const triggers = useMemo(() => [agentTrigger(suggestions, touch)], [suggestions, touch])
  const peers = peerAgentsStore.use((current) => current.get(place))
  useEffect(() => {
    if (touch) input.current?.element?.setAttribute("enterkeyhint", "send")
  }, [input, touch])
  const renderToken = (token: Token) => (
    <>
      {token.type === GROUP_MENTION_TYPE ? <GroupMentionAvatar place={place} size={16} target={token.value} /> : <MentionAvatar avatar={mentionAvatar(peers, token.value)} size={16} />}
      <span className="truncate">{token.label}</span>
    </>
  )
  return (
    <div className="min-w-0" data-agent-mention-input="" onKeyDown={onKeyDown} onPasteCapture={onPasteCapture}>
      <TokenInput
        ref={input}
        aria-label={ariaLabel}
        autoFocus={autoFocus}
        className={className}
        codec={agentMentionCodec}
        getTokenDescription={(token) => (token.type === GROUP_MENTION_TYPE ? "group" : "agent")}
        isDisabled={disabled}
        menuClassName={touch ? "w-[min(18rem,calc(100vw-32px))]" : undefined}
        placeholder={placeholder}
        renderToken={renderToken}
        triggers={triggers}
        value={value}
        onSubmit={onSubmit}
        onValueChange={change}
      />
    </div>
  )
}

function pastedFiles(event: ClipboardEvent<HTMLDivElement>): File[] {
  if (event.clipboardData.files.length > 0) return Array.from(event.clipboardData.files)
  return Array.from(event.clipboardData.items).flatMap((item) => {
    const file = item.kind === "file" ? item.getAsFile() : null
    return file === null ? [] : [file]
  })
}

function plainArrow(event: KeyboardEvent<HTMLDivElement>): boolean {
  const composing = event.nativeEvent.isComposing || event.key === "Process"
  return !composing && !event.shiftKey && !event.altKey && !event.ctrlKey && !event.metaKey && !event.defaultPrevented
}

function caretText(element: HTMLElement): { before: string; after: string } | null {
  const selection = element.ownerDocument.getSelection()
  if (selection === null || selection.rangeCount === 0 || !selection.isCollapsed) return null
  const caret = selection.getRangeAt(0)
  if (!element.contains(caret.startContainer)) return null
  const before = element.ownerDocument.createRange()
  before.selectNodeContents(element)
  before.setEnd(caret.startContainer, caret.startOffset)
  const after = element.ownerDocument.createRange()
  after.selectNodeContents(element)
  after.setStart(caret.startContainer, caret.startOffset)
  return { before: before.toString(), after: after.toString() }
}

function useRestoreFocus(handle: RefObject<TokenInputHandle | null>, empty: boolean, files: number, mobile: boolean) {
  const previous = useRef({ empty, files })
  useEffect(() => {
    const cleared = empty && !previous.current.empty
    const attached = files !== previous.current.files
    previous.current = { empty, files }
    const element = handle.current?.element
    if (mobile || (!cleared && !attached) || element === null || element === undefined) return
    const active = element.ownerDocument.activeElement
    if (active === element) return
    if (active === null || active === element.ownerDocument.body || element.closest("form")?.contains(active)) {
      handle.current?.focus()
    }
  }, [handle, empty, files, mobile])
}

export function PromptInputMentionField({
  place,
  suggestions,
  ariaLabel,
  placeholder,
  className,
  touch = false,
}: {
  place: PlaceId
  suggestions: readonly AgentSuggestion[] | null
  ariaLabel: string
  placeholder: string
  className?: string
  touch?: boolean
}) {
  const { text, setText, disabled, submit, files, addFiles, cycleHistoryUp, cycleHistoryDown, variant } = usePromptInputContext()
  const handle = useRef<TokenInputHandle>(null)
  useRestoreFocus(handle, text === "", files.length, variant === "mobile")
  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (!plainArrow(event) || event.currentTarget.querySelector("[aria-controls]") !== null) return
    const caret = caretText(event.currentTarget)
    if (caret === null) return
    const cycled =
      (event.key === "ArrowUp" && !caret.before.includes("\n") && cycleHistoryUp(0)) ||
      (event.key === "ArrowDown" && !caret.after.includes("\n") && cycleHistoryDown(text.length))
    if (cycled) event.preventDefault()
  }
  const onPasteCapture = (event: ClipboardEvent<HTMLDivElement>) => {
    const pasted = pastedFiles(event)
    if (pasted.length === 0) return
    event.preventDefault()
    event.stopPropagation()
    addFiles(pasted)
  }
  return (
    <AgentMentionInput
      ariaLabel={ariaLabel}
      className={cx(
        variant === "mobile" ? "max-h-32 min-h-9 py-2 text-[15px] leading-5" : "max-h-48 min-h-9 px-2 py-1.5 text-[14px] leading-6",
        className,
      )}
      disabled={disabled}
      handle={handle}
      place={place}
      placeholder={placeholder}
      suggestions={suggestions}
      touch={touch}
      value={text}
      onKeyDown={onKeyDown}
      onPasteCapture={onPasteCapture}
      onSubmit={submit}
      onValueChange={setText}
    />
  )
}
