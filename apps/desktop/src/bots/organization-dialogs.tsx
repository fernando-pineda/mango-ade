import { RiCheckLine, RiFolder3Line, RiHome5Line } from "@remixicon/react"
import { useState, type SyntheticEvent } from "react"

import { Button } from "@/components/base/buttons/button"
import { Checkbox } from "@/components/base/checkbox/checkbox"
import { Input } from "@/components/base/input/input"
import { Modal, ModalBody, ModalFooter, ModalHeader, useModalClose } from "@/components/base/modal/modal"
import { Switch } from "@/components/base/switch/switch"
import { PendingGlyph } from "@/components/pending-glyph"
import { PlaceSwitch } from "@/components/place-switch"
import { ConfirmDialog } from "@/dialogs/confirm-dialog"
import type { PlaceId } from "@/lib/ipc"
import { isConnected } from "@/lib/place-status"
import { placesStore } from "@/state/places"
import { cx } from "@/utils/cx"

import { BotAvatar } from "./bot-avatar"
import { folderRowKey, type FolderEntry } from "@/sidebar/rows"

import { createBotFolder, saveBotGroup, type Folder, type Group, type GroupMember, type ListedBot } from "./ipc"
import {
  folderDeletionStore,
  folderEditorStore,
  groupDeletionStore,
  groupEditorStore,
  moveItem,
  moveRequestStore,
  removeFolder,
  removeGroup,
  renameFolder,
} from "./organization"
import { botsStore, organizationStore, refreshBots, showGroup } from "./store"

function useChosenPlace(requested: PlaceId | null, editing: boolean) {
  const places = placesStore.use((state) => state.places)
  const [chosen, setChosen] = useState<PlaceId | null>(requested)
  const connected = places.filter(isConnected)
  const place = editing ? (requested ?? undefined) : (connected.find((snapshot) => snapshot.place === (chosen ?? requested)) ?? connected[0])?.place
  const picker = !editing && connected.length > 1 ? <PlaceSwitch places={connected} value={place} onValueChange={setChosen} /> : null
  return { place, picker }
}

function useSubmit(run: () => Promise<void>) {
  const close = useModalClose()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const submit = (event: SyntheticEvent) => {
    event.preventDefault()
    setBusy(true)
    setError(null)
    run()
      .then(close)
      .catch((failure: unknown) => {
        setError(String(failure))
        setBusy(false)
      })
  }
  return { busy, error, submit, close }
}

function FormError({ error }: { error: string | null }) {
  if (error === null) return null
  return (
    <p className="break-words text-text-destructive" role="alert">
      {error}
    </p>
  )
}

function FolderForm({ place, folder }: { place: PlaceId; folder: FolderEntry | null }) {
  const [name, setName] = useState(folder?.name ?? "")
  const { busy, error, submit, close } = useSubmit(async () => {
    if (folder !== null) {
      await renameFolder(folder, name)
      return
    }
    await createBotFolder(place, name.trim())
    await refreshBots(place)
  })
  return (
    <form className="contents" data-folder-form="" onSubmit={submit}>
      <ModalBody className="flex flex-col gap-3">
        <Input autoFocus label="Name" name="folder-name" placeholder="Projects" value={name} onChange={setName} />
        <FormError error={error} />
      </ModalBody>
      <ModalFooter>
        <Button variant="secondary" onClick={close}>
          Cancel
        </Button>
        <Button aria-busy={busy || undefined} disabled={name.trim() === "" || busy} leadingIcon={busy ? PendingGlyph : undefined} type="submit">
          {folder === null ? "Create folder" : "Save"}
        </Button>
      </ModalFooter>
    </form>
  )
}

function FolderEditorDialog() {
  const editor = folderEditorStore.use((current) => current)
  const [shown, setShown] = useState(editor)
  if (editor !== null && editor !== shown) setShown(editor)
  const editing = shown?.folder != null
  const { place, picker } = useChosenPlace(shown?.place ?? null, editing)
  return (
    <Modal
      isOpen={editor !== null}
      size="sm"
      onOpenChange={(open) => {
        if (!open) folderEditorStore.set(null)
      }}
    >
      <ModalHeader title={editing ? "Rename folder" : "New folder"}>{picker}</ModalHeader>
      {place === undefined ? (
        <p className="px-4 pb-4 text-text-secondary">No place is connected.</p>
      ) : (
        <FolderForm key={`${place}-${shown?.folder?.key ?? "new"}`} folder={shown?.folder ?? null} place={place} />
      )}
    </Modal>
  )
}

function MoveChoice({ label, icon, current, onPick }: { label: string; icon: React.ReactNode; current: boolean; onPick: () => void }) {
  return (
    <button
      aria-current={current || undefined}
      className={cx(
        "flex h-10 w-full items-center gap-2.5 rounded-xl px-3 text-start text-body-medium text-text-primary transition-colors hover:bg-background-secondary-hover",
        current && "bg-background-tertiary-default",
      )}
      data-move-choice={label}
      type="button"
      onClick={onPick}
    >
      <span className="flex shrink-0 text-foreground-icon-secondary">{icon}</span>
      <span className="min-w-0 flex-1 truncate">{label}</span>
      {current ? <RiCheckLine className="shrink-0 text-foreground-icon-secondary" size={16} /> : null}
    </button>
  )
}

function folderChoices(byPlace: ReadonlyMap<PlaceId, { folders: readonly Folder[] }>, places: readonly PlaceId[]): Folder[] {
  const seen = new Set<string>()
  return places.flatMap((place) =>
    (byPlace.get(place)?.folders ?? []).filter((folder) => {
      const key = folderRowKey(folder.name)
      if (seen.has(key)) return false
      seen.add(key)
      return true
    }),
  )
}

function MoveBody({ place, target }: { place: PlaceId; target: NonNullable<ReturnType<typeof moveRequestStore.get>>["target"] }) {
  const places = placesStore.use((state) => state.places)
  const byPlace = organizationStore.use((current) => current)
  const connected = places.filter(isConnected).map((snapshot) => snapshot.place)
  const folders = folderChoices(byPlace, [place, ...connected.filter((candidate) => candidate !== place)])
  const currentName = byPlace.get(place)?.folders.find((folder) => folder.id === target.folder)?.name
  const current = currentName === undefined ? null : folderRowKey(currentName)
  const close = useModalClose()
  const [error, setError] = useState<string | null>(null)
  const pick = (name: string | null) => {
    setError(null)
    moveItem(place, target, name)
      .then(close)
      .catch((failure: unknown) => {
        setError(String(failure))
      })
  }
  return (
    <>
      <ModalBody className="flex flex-col gap-1">
        <MoveChoice
          current={current === null}
          icon={<RiHome5Line size={16} />}
          label="No folder"
          onPick={() => {
            pick(null)
          }}
        />
        {folders.map((folder) => (
          <MoveChoice
            key={folderRowKey(folder.name)}
            current={current === folderRowKey(folder.name)}
            icon={<RiFolder3Line size={16} />}
            label={folder.name}
            onPick={() => {
              pick(folder.name)
            }}
          />
        ))}
        {folders.length === 0 ? <p className="px-3 py-2 text-body-2-regular text-text-tertiary">No folders yet. Create one first.</p> : null}
        <FormError error={error} />
      </ModalBody>
      <ModalFooter>
        <Button
          variant="secondary"
          onClick={() => {
            close()
            folderEditorStore.set({ place, folder: null })
          }}
        >
          New folder
        </Button>
        <Button variant="secondary" onClick={close}>
          Cancel
        </Button>
      </ModalFooter>
    </>
  )
}

function MoveDialog() {
  const request = moveRequestStore.use((current) => current)
  const [shown, setShown] = useState(request)
  if (request !== null && request !== shown) setShown(request)
  return (
    <Modal
      isOpen={request !== null}
      size="sm"
      onOpenChange={(open) => {
        if (!open) moveRequestStore.set(null)
      }}
    >
      <ModalHeader title={shown === null ? "Move" : `Move ${shown.target.name}`} />
      {shown === null ? null : <MoveBody place={shown.place} target={shown.target} />}
    </Modal>
  )
}

export function groupMembersFrom(group: Group | null, bots: readonly ListedBot[]): GroupMember[] {
  return (group?.spec.members ?? []).filter((member) => bots.some((listed) => listed.bot.id === member.bot))
}

export function toggleMember(members: readonly GroupMember[], bot: number, on: boolean): GroupMember[] {
  if (!on) return members.filter((member) => member.bot !== bot)
  if (members.some((member) => member.bot === bot)) return [...members]
  return [...members, { bot, reply_without_mention: false }]
}

export function setMemberSwitch(members: readonly GroupMember[], bot: number, key: "reply_without_mention" | "supervise_agents", on: boolean): GroupMember[] {
  return members.map((member) => (member.bot === bot ? { ...member, [key]: on } : member))
}

export function GroupMembersField({
  bots,
  members,
  onChange,
}: {
  bots: readonly ListedBot[]
  members: readonly GroupMember[]
  onChange: (members: GroupMember[]) => void
}) {
  if (bots.length === 0) return <p className="text-body-2-regular text-text-tertiary">This machine has no agents yet.</p>
  return (
    <div className="flex flex-col gap-1" data-group-members="" role="group" aria-label="Members">
      <p className="text-body-2-medium text-text-secondary">Members</p>
      {bots.map(({ bot }) => {
        const member = members.find((candidate) => candidate.bot === bot.id)
        return (
          <div key={bot.id} className="flex min-h-11 items-center gap-3 rounded-xl px-1 py-1.5" data-group-member={bot.id}>
            <Checkbox
              aria-label={`Add ${bot.spec.name}`}
              isSelected={member !== undefined}
              onChange={(on) => {
                onChange(toggleMember(members, bot.id, on))
              }}
            />
            <BotAvatar avatar={bot.spec.avatar} size={24} />
            <span className="min-w-0 flex-1 truncate text-body-medium text-text-primary">{bot.spec.name}</span>
            <div className="flex flex-col items-start gap-1">
              <Switch
                aria-label={`${bot.spec.name} replies without @mention`}
                data-reply-without-mention={bot.id}
                isDisabled={member === undefined}
                isSelected={member?.reply_without_mention ?? false}
                size="sm"
                onChange={(on) => {
                  onChange(setMemberSwitch(members, bot.id, "reply_without_mention", on))
                }}
              >
                <span className="text-body-2-regular text-text-secondary">Reply without @mention</span>
              </Switch>
              <Switch
                aria-label={`${bot.spec.name} supervises agents`}
                data-supervise-agents={bot.id}
                isDisabled={member === undefined}
                isSelected={member?.supervise_agents ?? false}
                size="sm"
                onChange={(on) => {
                  onChange(setMemberSwitch(members, bot.id, "supervise_agents", on))
                }}
              >
                <span className="text-body-2-regular text-text-secondary">Supervise agents</span>
              </Switch>
            </div>
          </div>
        )
      })}
      <p className="pt-1 text-body-2-regular text-text-tertiary">
        Agents answer your messages only when you @mention them, unless they reply without @mention. Agents talk to each other only by @mentioning one another. A supervisor also reads other agents' replies and steps in once they have all finished.
      </p>
    </div>
  )
}

function GroupForm({ place, group }: { place: PlaceId; group: Group | null }) {
  const bots = botsStore.use((current) => current.get(place)?.bots ?? [])
  const [name, setName] = useState(group?.spec.name ?? "")
  const [members, setMembers] = useState<GroupMember[]>(() => groupMembersFrom(group, bots))
  const { busy, error, submit, close } = useSubmit(async () => {
    const saved = await saveBotGroup(place, group?.id ?? null, { name, members })
    await refreshBots(place)
    if (group === null) showGroup(place, saved.id)
  })
  return (
    <form className="contents" data-group-form="" onSubmit={submit}>
      <ModalBody className="flex flex-col gap-4">
        <Input autoFocus label="Name" name="group-name" placeholder="Launch team" value={name} onChange={setName} />
        <GroupMembersField bots={bots} members={members} onChange={setMembers} />
        <FormError error={error} />
      </ModalBody>
      <ModalFooter>
        <Button variant="secondary" onClick={close}>
          Cancel
        </Button>
        <Button
          aria-busy={busy || undefined}
          disabled={name.trim() === "" || members.length === 0 || busy}
          leadingIcon={busy ? PendingGlyph : undefined}
          type="submit"
        >
          {group === null ? "Create group" : "Save"}
        </Button>
      </ModalFooter>
    </form>
  )
}

function GroupEditorDialog() {
  const editor = groupEditorStore.use((current) => current)
  const [shown, setShown] = useState(editor)
  if (editor !== null && editor !== shown) setShown(editor)
  const editing = shown?.group != null
  const { place, picker } = useChosenPlace(shown?.place ?? null, editing)
  return (
    <Modal
      className="max-h-[calc(100dvh-2rem)]"
      isOpen={editor !== null}
      size="md"
      onOpenChange={(open) => {
        if (!open) groupEditorStore.set(null)
      }}
    >
      <ModalHeader title={editing ? "Group settings" : "New group"}>{picker}</ModalHeader>
      {place === undefined ? (
        <p className="px-4 pb-4 text-text-secondary">No place is connected.</p>
      ) : (
        <GroupForm key={`${place}-${String(shown?.group?.id ?? "new")}`} group={shown?.group ?? null} place={place} />
      )}
    </Modal>
  )
}

function FolderDeletionDialog() {
  const deletion = folderDeletionStore.use((current) => current)
  const [shown, setShown] = useState(deletion)
  if (deletion !== null && deletion !== shown) setShown(deletion)
  return (
    <ConfirmDialog
      confirmation={
        shown && {
          title: `Delete ${shown.name}?`,
          detail: "Its agents and groups move out of the folder. Nothing else is deleted.",
          action: "Delete folder",
          run: () => removeFolder(shown),
        }
      }
      open={deletion !== null}
      onOpenChange={(next) => {
        if (!next) folderDeletionStore.set(null)
      }}
    />
  )
}

function GroupDeletionDialog() {
  const deletion = groupDeletionStore.use((current) => current)
  const [shown, setShown] = useState(deletion)
  if (deletion !== null && deletion !== shown) setShown(deletion)
  return (
    <ConfirmDialog
      confirmation={
        shown && {
          title: `Delete ${shown.group.spec.name}?`,
          detail: "Its group chat is removed. The agents and their own chats stay.",
          action: "Delete group",
          run: () => removeGroup(shown.place, shown.group.id),
        }
      }
      open={deletion !== null}
      onOpenChange={(next) => {
        if (!next) groupDeletionStore.set(null)
      }}
    />
  )
}

export function OrganizationDialogs() {
  return (
    <>
      <FolderEditorDialog />
      <FolderDeletionDialog />
      <MoveDialog />
      <GroupEditorDialog />
      <GroupDeletionDialog />
    </>
  )
}
