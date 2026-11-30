import * as v from "valibot"

import { placeIdSchema, type PlaceId } from "@/lib/ipc"
import { createStore } from "@/lib/store"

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
