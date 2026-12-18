import { useMemo } from "react"

import type { PlaceId, PlaceSnapshot } from "@/lib/ipc"
import { isConnected } from "@/lib/place-status"
import { createStore } from "@/lib/store"
import { folderRowKey, type BotEntry, type FolderEntry, type GroupEntry, type Organized, type PlacedFolder } from "@/sidebar/rows"
import { placesStore } from "@/state/places"
import { viewStore } from "@/state/view"
import { forgetSidebarKey, renameSidebarKey, unpinBot } from "@/state/workspace"

import { forgetGroupChat } from "./group-chat-store"
import { createBotFolder, deleteBotFolder, deleteBotGroup, moveBotGroupToFolder, moveBotToFolder, renameBotFolder, type Group, type Organization } from "./ipc"
import {
  botActivityStore,
  botKey,
  botsStore,
  botSeenStore,
  deleteTimestampKey,
  groupKey,
  isUnseen,
  organizationOf,
  organizationStore,
  refreshBots,
  shownGroupStore,
  type ShownGroup,
} from "./store"

export type FolderEditor = { place: PlaceId | null; folder: FolderEntry | null }

export type FolderDeletion = FolderEntry

export type MoveTarget = { kind: "bot" | "group"; id: number; name: string; folder: number | null }

export type MoveRequest = { place: PlaceId; target: MoveTarget }

export type GroupEditor = { place: PlaceId | null; group: Group | null }

export type GroupDeletion = { place: PlaceId; group: Group }

export const folderEditorStore = createStore<FolderEditor | null>(null)

export const folderDeletionStore = createStore<FolderDeletion | null>(null)

export const moveRequestStore = createStore<MoveRequest | null>(null)

export const groupEditorStore = createStore<GroupEditor | null>(null)

export const groupDeletionStore = createStore<GroupDeletion | null>(null)

export function collectOrganized(
  places: readonly PlaceSnapshot[],
  byPlace: ReadonlyMap<PlaceId, Organization>,
  bots: readonly BotEntry[],
  activity: Readonly<Record<string, number>>,
  seen: Readonly<Record<string, number>>,
  shown: ShownGroup | null,
  botsShown: boolean,
  includeDisconnected = false,
): Organized {
  const visible = includeDisconnected ? places : places.filter(isConnected)
  const byKey = new Map(bots.map((entry) => [entry.key, entry]))
  const folders: PlacedFolder[] = []
  const groups: GroupEntry[] = []
  for (const snapshot of visible) {
    const organization = byPlace.get(snapshot.place)
    if (organization === undefined) continue
    for (const folder of organization.folders) {
      folders.push({ place: snapshot.place, placeLabel: snapshot.label, folder })
    }
    for (const listed of organization.groups) {
      const key = groupKey(snapshot.place, listed.group.id)
      const open = botsShown && shown?.place === snapshot.place && shown.group === listed.group.id
      groups.push({
        key,
        place: snapshot.place,
        placeLabel: snapshot.label,
        listed,
        members: listed.group.spec.members.flatMap((member) => byKey.get(botKey(snapshot.place, member.bot)) ?? []),
        unseen: isUnseen(key, open, activity, seen),
      })
    }
  }
  return { folders, groups }
}

export function useOrganized(bots: readonly BotEntry[], places?: readonly PlaceSnapshot[], includeDisconnected = false): Organized {
  const storePlaces = placesStore.use((state) => state.places)
  const byPlace = organizationStore.use((current) => current)
  const activity = botActivityStore.use((current) => current)
  const seen = botSeenStore.use((current) => current)
  const shown = shownGroupStore.use((current) => current)
  const botsShown = viewStore.use((current) => current === "bots")
  const shownPlaces = places ?? storePlaces
  return useMemo(
    () => collectOrganized(shownPlaces, byPlace, bots, activity, seen, shown, botsShown, includeDisconnected),
    [shownPlaces, byPlace, bots, activity, seen, shown, botsShown, includeDisconnected],
  )
}

const creating = new Map<string, Promise<number>>()

function ensureFolder(place: PlaceId, name: string): Promise<number> {
  const key = folderRowKey(name)
  const existing = organizationOf(place).folders.find((folder) => folderRowKey(folder.name) === key)
  if (existing !== undefined) return Promise.resolve(existing.id)
  const slot = `${place}\n${key}`
  const pending =
    creating.get(slot) ??
    createBotFolder(place, name.trim())
      .then(async (folder) => {
        await refreshBots(place)
        return folder.id
      })
      .finally(() => {
        creating.delete(slot)
      })
  creating.set(slot, pending)
  return pending
}

function currentFolder(place: PlaceId, target: MoveTarget): number | null {
  if (target.kind === "bot") return botsStore.get().get(place)?.bots.find((listed) => listed.bot.id === target.id)?.folder ?? null
  return organizationOf(place).groups.find((listed) => listed.group.id === target.id)?.group.folder ?? null
}

export async function moveItem(place: PlaceId, target: MoveTarget, folderName: string | null): Promise<void> {
  const folder = folderName === null ? null : await ensureFolder(place, folderName)
  if (target.kind === "bot" && folder !== null) unpinBot(place, target.id)
  if (folder === currentFolder(place, target)) return
  if (target.kind === "bot") await moveBotToFolder(place, target.id, folder)
  else await moveBotGroupToFolder(place, target.id, folder)
  await refreshBots(place)
}

async function onEveryPlace(entry: FolderEntry, run: (placed: PlacedFolder) => Promise<unknown>): Promise<string[]> {
  const results = await Promise.allSettled(entry.folders.map(run))
  await Promise.all(entry.folders.map((placed) => refreshBots(placed.place)))
  return entry.folders.flatMap((placed, index) => {
    const result = results[index]
    return result?.status === "rejected" ? [`${placed.placeLabel}: ${String(result.reason)}`] : []
  })
}

export async function renameFolder(entry: FolderEntry, name: string): Promise<void> {
  const failed = await onEveryPlace(entry, (placed) => renameBotFolder(placed.place, placed.folder.id, name.trim()))
  if (failed.length < entry.folders.length) renameSidebarKey(entry.key, folderRowKey(name))
  if (failed.length > 0) throw new Error(`Could not rename the folder on ${failed.join("; ")}`)
}

export async function removeFolder(entry: FolderEntry): Promise<void> {
  const failed = await onEveryPlace(entry, (placed) => deleteBotFolder(placed.place, placed.folder.id))
  if (failed.length > 0) throw new Error(`Could not delete the folder on ${failed.join("; ")}`)
  forgetSidebarKey(entry.key)
}

export async function removeGroup(place: PlaceId, group: number): Promise<void> {
  await deleteBotGroup(place, group)
  forgetGroupChat(place, group)
  const key = groupKey(place, group)
  deleteTimestampKey(botActivityStore, key)
  deleteTimestampKey(botSeenStore, key)
  const shown = shownGroupStore.get()
  if (shown?.place === place && shown.group === group) shownGroupStore.set(null)
  await refreshBots(place)
}
