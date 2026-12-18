import { useSyncExternalStore } from "react"

export const TABLET_MIN_WIDTH = 768
export const TABLET_MIN_HEIGHT = 480
export const TABLET_QUERY = `(min-width: ${String(TABLET_MIN_WIDTH)}px) and (min-height: ${String(TABLET_MIN_HEIGHT)}px)`

function tabletQuery(): MediaQueryList | null {
  return typeof window === "undefined" || typeof window.matchMedia !== "function" ? null : window.matchMedia(TABLET_QUERY)
}

function subscribe(onChange: () => void): () => void {
  const query = tabletQuery()
  query?.addEventListener("change", onChange)
  return () => {
    query?.removeEventListener("change", onChange)
  }
}

export function isTabletLayout(): boolean {
  return tabletQuery()?.matches ?? false
}

export function useIsTabletLayout(): boolean {
  return useSyncExternalStore(subscribe, isTabletLayout, () => false)
}
