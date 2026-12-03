import { isLocalPlace, type FileEntry, type PlaceId, type PlaceSnapshot } from "@/lib/ipc"
import { isConnected, placeText } from "@/lib/place-status"

export type FileAction = { action: "download" | "terminal" | "send"; enabled: boolean }

function isSettling(snapshot: PlaceSnapshot): boolean {
  return (
    snapshot.status.kind === "connecting" ||
    snapshot.status.kind === "updating" ||
    snapshot.status.kind === "lost"
  )
}

export function shownPlace(places: readonly PlaceSnapshot[], remembered: PlaceId): PlaceSnapshot | undefined {
  const kept = places.find((snapshot) => snapshot.place === remembered)
  if (kept !== undefined && (isConnected(kept) || isSettling(kept))) return kept
  return places.find(isConnected)
}

export function placeNotice(shown: PlaceSnapshot | undefined): string | null {
  if (shown === undefined) return "No machine is connected."
  return isConnected(shown) ? null : `${shown.label} is ${placeText(shown)}.`
}

export function hasTransfers(place: PlaceId): boolean {
  return !isLocalPlace(place)
}

export function fileActions(place: PlaceId, selected: FileEntry | null): FileAction[] {
  const shared: FileAction[] = [
    { action: "terminal", enabled: true },
    { action: "send", enabled: true },
  ]
  if (!hasTransfers(place)) return shared
  const downloadable = selected !== null && selected.kind !== "directory" && selected.readable
  return [{ action: "download", enabled: downloadable }, ...shared]
}
