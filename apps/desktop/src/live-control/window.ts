export const HUD_WINDOW = "live-control-hud"

export function isLiveHud(search: string = typeof window === "undefined" ? "" : window.location.search): boolean {
  return new URLSearchParams(search).get("window") === HUD_WINDOW
}

export const IS_LIVE_HUD = isLiveHud()
