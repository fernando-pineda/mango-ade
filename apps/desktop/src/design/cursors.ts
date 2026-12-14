import type { Mode, Theme } from "./types"

function svgUrl(svg: string): string {
  return `url("data:image/svg+xml,${encodeURIComponent(svg)}")`
}

export function commentCursorSvg(theme: Theme): string {
  const [fill, ring] = theme === "dark" ? ["#f4f4f5", "#0b0b0c"] : ["#111113", "#ffffff"]
  return `<svg xmlns="http://www.w3.org/2000/svg" width="32" height="32" viewBox="0 0 32 32"><path d="M4.5 28.5V14a10 10 0 0 1 10-10h3a10 10 0 0 1 0 20h-8.2z" fill="#000" opacity=".18" transform="translate(0 1.2)"/><path d="M3.5 28.5V14a10.5 10.5 0 0 1 10.5-10.5h3a10.5 10.5 0 0 1 0 21H9.2z" fill="${fill}" stroke="${ring}" stroke-width="1.75" stroke-linejoin="round"/><circle cx="10.6" cy="14" r="1.35" fill="${ring}"/><circle cx="15.5" cy="14" r="1.35" fill="${ring}"/><circle cx="20.4" cy="14" r="1.35" fill="${ring}"/></svg>`
}

export function selectCursorSvg(theme: Theme): string {
  const [fill, ring] = theme === "dark" ? ["#f4f4f5", "#0b0b0c"] : ["#111113", "#ffffff"]
  return `<svg xmlns="http://www.w3.org/2000/svg" width="28" height="28" viewBox="0 0 28 28"><path d="M5.2 4.6l15.6 7.1-6.6 1.9-2.9 6.4z" fill="#000" opacity=".16" transform="translate(.6 1.1)"/><path d="M4.4 3.6l16.8 7.6-7.1 2.1-3.1 6.9z" fill="${fill}" stroke="${ring}" stroke-width="1.6" stroke-linejoin="round"/></svg>`
}

export const COMMENT_HOTSPOT = [4, 28] as const
export const SELECT_HOTSPOT = [4, 4] as const

export function cursorFor(mode: Mode, theme: Theme, panning: "idle" | "ready" | "active"): string {
  if (panning === "active") return "grabbing"
  if (panning === "ready") return "grab"
  return mode === "comment"
    ? `${svgUrl(commentCursorSvg(theme))} ${String(COMMENT_HOTSPOT[0])} ${String(COMMENT_HOTSPOT[1])}, crosshair`
    : `${svgUrl(selectCursorSvg(theme))} ${String(SELECT_HOTSPOT[0])} ${String(SELECT_HOTSPOT[1])}, default`
}
