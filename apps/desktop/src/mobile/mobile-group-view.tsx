import { RiEraserLine, RiSettings3Line } from "@remixicon/react"
import { useMemo, useState } from "react"

import { useGroupSuggestions } from "@/bots/agent-mention-input"
import { GroupAvatar } from "@/bots/group-avatar"
import { ReplyPreview } from "@/bots/chat-bubble"
import { isGroupBusy } from "@/bots/group-chat-store"
import {
  ClearGroupDialog,
  groupSubtitle,
  GroupTranscript,
  GroupWorkingIndicator,
  useGroupActions,
  useGroupChat,
  useGroupDraft,
  useGroupMembers,
} from "@/bots/group-view"
import type { ListedGroup } from "@/bots/ipc"
import { groupEditorStore } from "@/bots/organization"
import { setReplyTarget, useReplyTarget } from "@/bots/reply"
import { groupKey } from "@/bots/store"
import type { PlaceId } from "@/lib/ipc"

import { MobileComposer } from "./mobile-composer"
import { MobileHeader, MobileOfflineBanner } from "./mobile-header"

const HEADER_BUTTON =
  "flex size-9 items-center justify-center rounded-xl text-text-secondary transition-colors active:bg-background-tertiary-default active:text-text-primary disabled:opacity-35"

export function MobileGroupPane({
  place,
  listed,
  offline,
  offlineMessage,
  reconnect,
  onOpenDrawer,
}: {
  place: PlaceId
  listed: ListedGroup
  offline: boolean
  offlineMessage: string | null
  reconnect: readonly PlaceId[]
  onOpenDrawer: () => void
}) {
  const { group } = listed
  const chat = useGroupChat(place, group.id)
  const members = useGroupMembers(place, listed)
  const memberIds = useMemo(() => members.map((member) => member.id), [members])
  const suggestions = useGroupSuggestions(place, memberIds)
  const [draft, setDraft] = useGroupDraft(place, group.id)
  const { submit, stop } = useGroupActions(place, group.id, setDraft)
  const [clearing, setClearing] = useState(false)
  const busy = isGroupBusy(chat)
  const reply = useReplyTarget(groupKey(place, group.id))
  return (
    <div className="flex min-h-0 flex-1 flex-col bg-background-full" data-screen="mobile-group">
      <MobileHeader
        leadingExtra={<GroupAvatar avatars={members.map((member) => member.avatar)} size={28} />}
        subtitle={groupSubtitle(members)}
        title={group.spec.name}
        trailing={
          <>
            <button
              aria-label="Clear chat"
              className={HEADER_BUTTON}
              data-group-clear=""
              disabled={offline}
              type="button"
              onClick={() => {
                setClearing(true)
              }}
            >
              <RiEraserLine size={17} />
            </button>
            <button
              aria-label="Group settings"
              className={HEADER_BUTTON}
              data-group-settings=""
              disabled={offline}
              type="button"
              onClick={() => {
                groupEditorStore.set({ place, group })
              }}
            >
              <RiSettings3Line size={17} />
            </button>
          </>
        }
        onOpenDrawer={onOpenDrawer}
      />
      <MobileOfflineBanner message={offlineMessage} reconnect={reconnect} />
      <GroupTranscript chat={chat} group={group.id} members={members} name={group.spec.name} place={place} />
      <MobileComposer
        allowSubmitWhileBusy
        above={
          <>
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
          </>
        }
        attachments={false}
        busy={busy}
        disabled={offline}
        mentions={{ place, suggestions }}
        placeholder={offline ? "Offline — waiting to reconnect" : `Message ${group.spec.name}`}
        status={chat.sending ? "submitted" : busy ? "streaming" : "ready"}
        value={draft}
        onStop={stop}
        onSubmit={submit}
        onValueChange={setDraft}
      />
      <ClearGroupDialog group={group.id} name={group.spec.name} open={clearing} place={place} onOpenChange={setClearing} />
    </div>
  )
}
