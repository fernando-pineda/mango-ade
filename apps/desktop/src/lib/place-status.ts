import type { PlaceId, PlaceSnapshot, Settings } from "@/lib/ipc"

export function placeDot(snapshot: PlaceSnapshot): string {
  switch (snapshot.status.kind) {
    case "connected":
      return "bg-emerald-400"
    case "connecting":
    case "lost":
      return "bg-primary"
    case "unreachable":
      return "bg-muted-foreground"
    case "mismatch":
    case "unsupported":
    case "invalid":
      return "bg-destructive"
  }
}

export function placeText(snapshot: PlaceSnapshot): string {
  switch (snapshot.status.kind) {
    case "connected":
      return "connected"
    case "connecting":
      return "connecting"
    case "lost":
      return "reconnecting"
    case "unreachable":
      return snapshot.place === "local" ? "not running" : "unreachable"
    case "mismatch":
      return snapshot.status.update === "app" ? "app needs update" : "daemon needs update"
    case "unsupported":
      return "no sessions"
    case "invalid":
      return "config error"
  }
}

export function placeAddress(place: PlaceId, settings: Settings): string {
  return place === "local" ? "this computer" : (settings.host?.address ?? "not set")
}
