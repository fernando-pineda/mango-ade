import { RiEraserLine, RiErrorWarningLine, RiSettings3Line } from "@remixicon/react"
import { Fragment, useEffect, useMemo, useState } from "react"

import { ScrollSurface } from "@/components/application/multi-agent-chat/scroll-surface"
import {
  PromptInput,
  PromptInputBody,
  PromptInputSubmit,
  PromptInputToolbar,
  PromptInputTools,
  type PromptInputMessage,
} from "@/components/ai-elements/prompt-input"
import { Button } from "@/components/base/buttons/button"
import { Spinner } from "@/components/base/spinner/spinner"
import { NoticeCard } from "@/components/notice-card"
import { ConfirmDialog } from "@/dialogs/confirm-dialog"
import type { PlaceId } from "@/lib/ipc"
import { createStore } from "@/lib/store"

import { DEFAULT_AVATAR } from "./avatar-model"
import { PromptInputMentionField, useGroupSuggestions } from "./agent-mention-input"
import { BotAvatar, BotStatusAvatar } from "./bot-avatar"
import { useStickToBottom } from "./chat"
import { DatePill, MessageActions, MessageAnchor, ReplyButton, ReplyPreview, SwipeToReply } from "./chat-bubble"
import { ChatEventNotice } from "./chat-notice"
import { AssistantParts, UserParts } from "./chat-parts"
import { dayDividers } from "./chat-time"
import { GroupAvatar } from "./group-avatar"
import {
  clearGroupChat,
  EMPTY_GROUP_CHAT,
  groupChatsStore,
  isGroupBusy,
  loadGroupChat,
  sendGroupChat,
  showGroupChatError,
  stopGroupChat,
  type GroupChatState,
} from "./group-chat-store"
import type { Avatar, ListedBot, ListedGroup, MessageDto, PartDto } from "./ipc"
import { groupEditorStore } from "./organization"
import { getReplyTarget, replyTargetOf, setReplyTarget, startReply, useReplyTarget } from "./reply"
import { botsStore, groupKey, markGroupSeen } from "./store"

export type GroupMemberView = { id: number; name: string; avatar: Avatar }

const groupDraftsStore = createStore<ReadonlyMap<string, string>>(new Map())

export function useGroupDraft(place: PlaceId, group: number): [string, (next: string) => void] {
  const key = groupKey(place, group)
  const draft = groupDraftsStore.use((current) => current.get(key) ?? "")
  return [
    draft,
    (next) => {
      groupDraftsStore.set(new Map(groupDraftsStore.get()).set(key, next))
    },
  ]
}

export function useGroupChat(place: PlaceId, group: number): GroupChatState {
  const key = groupKey(place, group)
  const chat = groupChatsStore.use((current) => current.get(key) ?? EMPTY_GROUP_CHAT)
  useEffect(() => {
    void loadGroupChat(place, group)
  }, [place, group])
  const latest = chat.messages.at(-1)?.sentAtMs ?? 0
  useEffect(() => {
    markGroupSeen(place, group)
  }, [place, group, latest])
  return chat
}

export function groupMembers(listed: ListedGroup, bots: readonly ListedBot[]): GroupMemberView[] {
  return listed.group.spec.members.flatMap((member) => {
    const found = bots.find((candidate) => candidate.bot.id === member.bot)
    return found === undefined ? [] : [{ id: member.bot, name: found.bot.spec.name, avatar: found.bot.spec.avatar }]
  })
}

export function useGroupMembers(place: PlaceId, listed: ListedGroup): GroupMemberView[] {
  const bots = botsStore.use((current) => current.get(place)?.bots)
  return useMemo(() => groupMembers(listed, bots ?? []), [listed, bots])
}

export function groupSubtitle(members: readonly GroupMemberView[]): string {
  return members.length === 1 ? "1 agent" : `${String(members.length)} agents`
}

function MemberName({ name }: { name: string }) {
  return <span className="truncate text-body-2-medium text-text-primary">{name}</span>
}

function MemberAvatar({ avatar }: { avatar: Avatar }) {
  return (
    <span className="mt-0.5 shrink-0">
      <BotAvatar avatar={avatar} size={28} still />
    </span>
  )
}

function GroupMessage({ place, group, message, members, index }: { place: PlaceId; group: number; message: MessageDto; members: readonly GroupMemberView[]; index: number }) {
  if (message.kind !== undefined || message.role === "system") return <ChatEventNotice message={message} />
  const mine = message.role === "user"
  const author = message.member
  const current = members.find((member) => member.id === author?.botId)
  const name = mine ? "You" : (author?.name ?? current?.name ?? "Agent")
  const target = replyTargetOf(message, name, mine ? undefined : author?.botId)
  const onReply = target === null ? undefined : () => { startReply(groupKey(place, group), target) }
  const id = message.id ?? 0
  return (
    <MessageAnchor id={id > 0 ? id : undefined}>
      <SwipeToReply onReply={onReply}>
        {mine ? (
          <UserParts bubble owner={{ place, bot: members[0]?.id ?? 0 }} parts={message.parts} sentAtMs={message.sentAtMs}>
            {onReply === undefined ? null : (
              <MessageActions>
                <ReplyButton onReply={onReply} />
              </MessageActions>
            )}
          </UserParts>
        ) : (
          <div data-group-reply={author?.botId}>
            <AssistantParts
              bubble
              avatar={<MemberAvatar avatar={author?.avatar ?? current?.avatar ?? DEFAULT_AVATAR} />}
              header={<MemberName name={name} />}
              live={false}
              messageKey={`group-${String(message.id ?? index)}`}
              owner={{ place, bot: author?.botId ?? 0 }}
              parts={message.parts}
              sentAtMs={message.sentAtMs}
              onReply={onReply}
            />
          </div>
        )}
      </SwipeToReply>
    </MessageAnchor>
  )
}

function LiveReply({ place, member, parts }: { place: PlaceId; member: GroupMemberView; parts: readonly PartDto[] }) {
  const visible = parts.filter((part) => part.type === "text" && part.text.trim() !== "")
  if (visible.length === 0) return null
  return (
    <div data-group-live={member.id}>
      <AssistantParts
        bubble
        live
        avatar={<MemberAvatar avatar={member.avatar} />}
        header={<MemberName name={member.name} />}
        messageKey={`group-live-${String(member.id)}`}
        owner={{ place, bot: member.id }}
        parts={visible}
      />
    </div>
  )
}

const MAX_WORKING_AVATARS = 3

function replyingMembers(members: readonly GroupMemberView[], replying: readonly number[]): GroupMemberView[] {
  return members.filter((member) => replying.includes(member.id))
}

export function GroupWorkingIndicator({ members, replying }: { members: readonly GroupMemberView[]; replying: readonly number[] }) {
  const working = replyingMembers(members, replying)
  const [first] = working
  if (first === undefined) return null
  return (
    <div aria-live="polite" className="flex min-w-0 items-center gap-2 px-2 pb-2" data-group-working={working.length} role="status">
      <span className="flex shrink-0 items-center -space-x-1.5">
        {working.slice(0, MAX_WORKING_AVATARS).map((member) => (
          <BotStatusAvatar key={member.id} avatar={member.avatar} size={22} state="working" />
        ))}
      </span>
      <p className="min-w-0 truncate text-body-2-regular text-text-secondary">
        <span className="text-body-2-medium text-text-primary">{first.name}</span>
        {working.length === 1 ? " is working..." : ` + ${String(working.length - 1)} more are working...`}
      </p>
    </div>
  )
}

export function GroupTranscript({
  place,
  group,
  name,
  members,
  chat,
}: {
  place: PlaceId
  group: number
  name: string
  members: readonly GroupMemberView[]
  chat: GroupChatState
}) {
  const [viewport, setViewport] = useState<HTMLDivElement | null>(null)
  useStickToBottom(viewport, chat, groupKey(place, group))
  const dividers = useMemo(() => dayDividers(chat.messages), [chat.messages])
  const replying = replyingMembers(members, chat.replying)
  if (chat.loading && chat.messages.length === 0) {
    return (
      <div className="flex min-h-0 flex-1 items-center justify-center" data-chat="loading">
        <Spinner aria-label="Loading the conversation" size="sm" />
      </div>
    )
  }
  if (chat.messages.length === 0 && replying.length === 0 && chat.error === null) {
    return (
      <div className="flex min-h-0 flex-1 flex-col items-center justify-center gap-3 px-6 text-center" data-chat="empty">
        <GroupAvatar avatars={members.map((member) => member.avatar)} size={56} />
        <div className="flex max-w-sm flex-col gap-1">
          <p className="text-title-3-medium text-text-primary">Say hi to {name}</p>
          <p className="text-body-regular text-text-secondary">Type @ to mention an agent. Mentioned agents reply here, and they answer each other only when mentioned.</p>
        </div>
      </div>
    )
  }
  return (
    <ScrollSurface className="flex-1" contentClassName="px-4" fadeBottom label={`Group chat ${name}`} scrollRef={setViewport} surface="secondary">
      <div aria-busy={replying.length > 0} className="mx-auto flex w-full max-w-3xl min-w-0 flex-col gap-6 py-6 select-text" data-chat="messages" data-group-chat="">
        {chat.messages.map((message, index) => (
          <Fragment key={`${String(message.id ?? 0)}-${String(message.sentAtMs)}-${String(index)}`}>
            {dividers.has(index) ? <DatePill sentAtMs={message.sentAtMs} /> : null}
            <GroupMessage group={group} index={index} members={members} message={message} place={place} />
          </Fragment>
        ))}
        {replying.map((member) => (
          <LiveReply key={member.id} member={member} parts={chat.live.get(member.id) ?? []} place={place} />
        ))}
        {chat.error === null ? null : (
          <NoticeCard
            className="shadow-card"
            data-chat-error=""
            description={chat.error}
            dismissLabel="Dismiss"
            icon={RiErrorWarningLine}
            title="Something went wrong"
            tone="error"
            onDismiss={() => {
              showGroupChatError(place, group, null)
            }}
          />
        )}
      </div>
    </ScrollSurface>
  )
}

export function useGroupActions(place: PlaceId, group: number, setDraft: (next: string) => void) {
  const key = groupKey(place, group)
  return {
    submit: async ({ text, files }: PromptInputMessage) => {
      if (files.length > 0) {
        showGroupChatError(place, group, "Group chats take text only. Send files to an agent in its own chat.")
        return
      }
      if (text.trim() === "") return
      const reply = getReplyTarget(key)
      setDraft("")
      setReplyTarget(key, undefined)
      try {
        await sendGroupChat(place, group, text, reply?.messageId)
      } catch {
        setDraft(text)
        setReplyTarget(key, reply)
      }
    },
    stop: () => {
      void stopGroupChat(place, group)
    },
  }
}

export function ClearGroupDialog({ place, group, name, open, onOpenChange }: { place: PlaceId; group: number; name: string; open: boolean; onOpenChange: (open: boolean) => void }) {
  return (
    <ConfirmDialog
      confirmation={{
        title: `Clear ${name}?`,
        detail: "The group chat is cleared and every agent starts a fresh group session. Their own chats stay as they are.",
        action: "Clear chat",
        run: () => clearGroupChat(place, group),
      }}
      open={open}
      onOpenChange={onOpenChange}
    />
  )
}

function GroupComposer({ place, listed, members, chat }: { place: PlaceId; listed: ListedGroup; members: readonly GroupMemberView[]; chat: GroupChatState }) {
  const { group } = listed
  const [draft, setDraft] = useGroupDraft(place, group.id)
  const { submit, stop } = useGroupActions(place, group.id, setDraft)
  const memberIds = useMemo(() => members.map((member) => member.id), [members])
  const suggestions = useGroupSuggestions(place, memberIds)
  const busy = isGroupBusy(chat)
  const reply = useReplyTarget(groupKey(place, group.id))
  return (
    <div className="mx-auto w-full max-w-3xl shrink-0 px-4 pt-1 pb-4" data-chat-composer="" data-group-composer="">
      <GroupWorkingIndicator members={members} replying={chat.replying} />
      {reply === undefined ? null : (
        <ReplyPreview
          className="mb-2"
          place={place}
          target={reply}
          onCancel={() => {
            setReplyTarget(groupKey(place, group.id), undefined)
          }}
        />
      )}
      <PromptInput allowSubmitWhileBusy busy={busy} value={draft} variant="pill" onSubmit={submit} onValueChange={setDraft}>
        <PromptInputBody>
          <PromptInputMentionField
            ariaLabel={`Message ${group.spec.name}`}
            className="px-5 pt-4 pb-2"
            place={place}
            placeholder={`Message ${group.spec.name}, @ to mention an agent`}
            suggestions={suggestions}
          />
        </PromptInputBody>
        <PromptInputToolbar className="px-3 pt-0.5 pb-3">
          <PromptInputTools className="gap-1" />
          <PromptInputTools className="shrink-0 gap-1">
            <PromptInputSubmit
              busy={busy}
              sendLabel="Send message"
              status={chat.sending ? "submitted" : busy ? "streaming" : "ready"}
              stopLabel="Stop all replies"
              onStop={stop}
            />
          </PromptInputTools>
        </PromptInputToolbar>
      </PromptInput>
    </div>
  )
}

export function GroupPane({ place, listed }: { place: PlaceId; listed: ListedGroup }) {
  const { group } = listed
  const chat = useGroupChat(place, group.id)
  const members = useGroupMembers(place, listed)
  const [clearing, setClearing] = useState(false)
  return (
    <div className="flex min-h-0 flex-1" data-group-pane={group.id}>
      <div className="flex min-h-0 min-w-0 flex-1 flex-col">
        <div className="flex shrink-0 items-center gap-3 border-b border-separator-border px-4 py-2">
          <GroupAvatar avatars={members.map((member) => member.avatar)} size={40} />
          <div className="min-w-0 flex-1">
            <p className="truncate text-body-medium text-text-primary">{group.spec.name}</p>
            <p className="truncate text-caption-1-regular text-text-secondary">{groupSubtitle(members)}</p>
          </div>
          <Button
            iconOnly
            aria-label="Clear chat"
            data-group-clear=""
            leadingIcon={RiEraserLine}
            size="small"
            variant="quiet"
            onClick={() => {
              setClearing(true)
            }}
          />
          <Button
            iconOnly
            aria-label="Group settings"
            data-group-settings=""
            leadingIcon={RiSettings3Line}
            size="small"
            variant="quiet"
            onClick={() => {
              groupEditorStore.set({ place, group })
            }}
          />
        </div>
        <div className="relative flex min-h-0 flex-1 flex-col">
          <GroupTranscript chat={chat} group={group.id} members={members} name={group.spec.name} place={place} />
          <GroupComposer chat={chat} listed={listed} members={members} place={place} />
        </div>
      </div>
      <ClearGroupDialog group={group.id} name={group.spec.name} open={clearing} place={place} onOpenChange={setClearing} />
    </div>
  )
}
