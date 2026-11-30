import * as v from "valibot"

import { parentOf } from "@/dialogs/directory-path"
import { placeIdSchema, type EntryKind, type PlaceId } from "@/lib/ipc"
import { createStore } from "@/lib/store"
import { viewStore } from "@/state/view"

const PLACE_KEY = "mango.files-place.v1"

function loadPlace(): PlaceId {
  const stored = localStorage.getItem(PLACE_KEY)
  if (stored === null) return "host"
  const parsed = v.safeParse(placeIdSchema, stored)
  if (parsed.success) return parsed.output
  console.warn("saved Files place ignored", stored)
  return "host"
}

export const filesPlaceStore = createStore<PlaceId>(loadPlace(), (place) => {
  localStorage.setItem(PLACE_KEY, place)
})

export const openFolderStore = createStore<Partial<Record<PlaceId, string>>>({})

export const selectedFileStore = createStore<Partial<Record<PlaceId, { dir: string; name: string }>>>({})

export const showHiddenStore = createStore(false)

export function revealInFiles(place: PlaceId, path: string, kind: EntryKind) {
  const dir = kind === "directory" ? path : parentOf(path)
  const name = path.slice(path.lastIndexOf("/") + 1)
  filesPlaceStore.set(place)
  openFolderStore.set({ ...openFolderStore.get(), [place]: dir })
  selectedFileStore.set({ ...selectedFileStore.get(), [place]: kind === "directory" ? undefined : { dir, name } })
  if (kind !== "directory" && name.startsWith(".")) showHiddenStore.set(true)
  viewStore.set("files")
}
