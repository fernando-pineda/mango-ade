import { useMemo } from "react"

import type { PlaceId, PlaceSnapshot } from "@/lib/ipc"
import { isConnected } from "@/lib/place-status"
import { createStore } from "@/lib/store"
import type { BotEntry, FolderEntry, GroupEntry, Organized } from "@/sidebar/rows"
import { placesStore } from "@/state/places"
import { viewStore } from "@/state/view"

import { forgetGroupChat } from "./group-chat-store"
import { deleteBotFolder, deleteBotGroup, moveBotGroupToFolder, moveBotToFolder, type Folder, type Group, type Organization } from "./ipc"
import {
  botActivityStore,
  botKey,
  botSeenStore,
  deleteTimestampKey,
  groupKey,
  isUnseen,
  organizationStore,
  refreshBots,
  shownGroupStore,
  type ShownGroup,
} from "./store"

export type FolderEditor = { place: PlaceId | null; folder: Folder | null }

export type FolderDeletion = { place: PlaceId; folder: Folder }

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
  const folders: FolderEntry[] = []
  const groups: GroupEntry[] = []
  for (const snapshot of visible) {
    const organization = byPlace.get(snapshot.place)
    if (organization === undefined) continue
    for (const folder of organization.folders) {
      folders.push({ key: `${snapshot.place}:${String(folder.id)}`, place: snapshot.place, placeLabel: snapshot.label, folder })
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

export async function moveToFolder(place: PlaceId, target: MoveTarget, folder: number | null): Promise<void> {
  if (target.kind === "bot") await moveBotToFolder(place, target.id, folder)
  else await moveBotGroupToFolder(place, target.id, folder)
  await refreshBots(place)
}

export async function removeFolder(place: PlaceId, folder: number): Promise<void> {
  await deleteBotFolder(place, folder)
  await refreshBots(place)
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
