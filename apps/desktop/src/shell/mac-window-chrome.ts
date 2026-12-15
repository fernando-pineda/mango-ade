import { IS_MAC } from "@/lib/platform"

export function shellPadding(mac: boolean = IS_MAC): string {
  return mac ? "p-[calc(12px/var(--app-zoom,1))]" : "p-3"
}

export function sidebarHeaderInset(mac: boolean = IS_MAC): string {
  return mac
    ? "h-[calc(44px/var(--app-zoom,1))] pl-[calc(88px/var(--app-zoom,1))] transition-[padding] duration-200 in-data-fullscreen:pl-3.5 motion-reduce:transition-none"
    : "h-11 pl-3.5"
}
