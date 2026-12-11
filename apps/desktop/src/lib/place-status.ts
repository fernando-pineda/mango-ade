import {
  DEFAULT_HOST_PLACE_ID,
  isLocalPlace,
  type PlaceId,
  type PlaceSnapshot,
  type Settings,
} from "@/lib/ipc"

type PlaceChoice = { value: PlaceId; label: string; disabled: boolean }

export function isConnected(snapshot: PlaceSnapshot | undefined): boolean {
  return snapshot?.status.kind === "connected"
}

export function canReconnect(snapshot: PlaceSnapshot): boolean {
  return snapshot.status.kind === "lost" || snapshot.status.kind === "unreachable"
}

export function placeDot(snapshot: PlaceSnapshot): string {
  switch (snapshot.status.kind) {
    case "connected":
      return "bg-emerald-400"
    case "connecting":
    case "updating":
    case "lost":
      return "bg-accent-500"
    case "unreachable":
      return "bg-foreground-icon-tertiary"
    case "mismatch":
    case "unsupported":
    case "invalid":
      return "bg-red-500"
  }
}

export function machinesDot(places: readonly PlaceSnapshot[]): string | null {
  if (places.length === 0) return null
  if (places.some((snapshot) => placeDot(snapshot) === "bg-red-500")) return "bg-red-500"
  return places.every(isConnected) ? "bg-emerald-400" : "bg-accent-500"
}

export function placeText(snapshot: PlaceSnapshot): string {
  switch (snapshot.status.kind) {
    case "connected":
      return "connected"
    case "connecting":
      return "connecting"
    case "updating":
      return snapshot.status.targetVersion ? `updating to ${snapshot.status.targetVersion}` : "updating"
    case "lost":
      return "reconnecting"
    case "unreachable":
      return isLocalPlace(snapshot.place) ? "not running" : "unreachable"
    case "mismatch":
      return snapshot.status.update === "app" ? "app needs update" : "daemon needs update"
    case "unsupported":
      return "no sessions"
    case "invalid":
      return "config error"
  }
}

export function placeAddress(place: PlaceId, settings: Settings): string {
  if (isLocalPlace(place)) return "this computer"
  const configured = settings.hosts.find((host) => host.id === place)?.address
  if (configured !== undefined) return configured
  if (place === DEFAULT_HOST_PLACE_ID) return settings.host?.address ?? "not set"
  return "not set"
}

export function placeChoices(places: readonly PlaceSnapshot[]): PlaceChoice[] {
  return places.map((snapshot) => ({
    value: snapshot.place,
    label: isConnected(snapshot) ? snapshot.label : `${snapshot.label} · ${placeText(snapshot)}`,
    disabled: !isConnected(snapshot),
  }))
}
