import { RiFullscreenLine, RiGlobalLine } from "@remixicon/react"
import { useEffect, useRef, useState, type RefObject } from "react"

import { Chip } from "@/components/base/badges/chip"
import { decoderFor } from "@/display/decoder"
import type { DisplayPage, PlaceId } from "@/lib/ipc"
import { useDocumentVisible } from "@/lib/visibility"
import { cx } from "@/utils/cx"

import { previewDisplay } from "./browser-preview"

const HOST = /^[a-z][a-z0-9+.-]*:\/\/([^/?#:]+)/i

function labelOf(page: DisplayPage | null): string {
  if (page === null) return "Browser"
  const host = page.url === null ? undefined : HOST.exec(page.url)?.[1]
  return host ?? (page.title || "Browser")
}

const FLOATING = "absolute top-3 right-4 z-10 w-48 shadow-lg"

export function BrowserPipWindow({
  onOpen,
  canvas,
  live,
  page,
  className = FLOATING,
}: {
  onOpen: () => void
  className?: string
  canvas: RefObject<HTMLCanvasElement | null>
  live: boolean
  page: DisplayPage | null
}) {
  return (
    <button
      aria-label="Open agent browser"
      className={cx(
        "group/pip cursor-pointer overflow-hidden rounded-xl border border-separator-border bg-background-primary-default text-start outline-none transition-colors hover:border-border-button-hover focus-visible:ring-2 focus-visible:ring-border-focus-ring",
        className,
      )}
      data-bot-browser-pip={live ? "live" : "idle"}
      type="button"
      onClick={onOpen}
      onMouseDown={(event) => {
        event.preventDefault()
      }}
    >
      <span className="flex items-center gap-1.5 border-b border-separator-border bg-background-secondary-default px-2 py-1.5">
        <span className="flex min-w-0 flex-1 items-center gap-1 rounded-md bg-background-tertiary-default px-1.5 py-0.5 text-caption-1-regular text-text-secondary">
          <RiGlobalLine aria-hidden className="size-3 shrink-0 text-foreground-icon-tertiary" />
          <span className="truncate">{labelOf(live ? page : null)}</span>
        </span>
        {live ? (
          <Chip color="lime" data-live-dot="" variant="caption">
            Live
          </Chip>
        ) : null}
      </span>
      <span className="relative flex aspect-video items-center justify-center bg-background-full">
        {live ? null : <RiGlobalLine aria-hidden className="size-7 text-foreground-icon-quaternary" />}
        <canvas ref={canvas} className={live ? "absolute inset-0 size-full object-contain" : "hidden"} />
        <span className="absolute inset-0 flex items-center justify-center gap-1.5 bg-background-full/80 text-caption-1-medium text-text-primary opacity-0 transition-opacity group-hover/pip:opacity-100 group-focus-visible/pip:opacity-100">
          <RiFullscreenLine aria-hidden className="size-3" />
          Open browser
        </span>
      </span>
    </button>
  )
}

export function BotBrowserPip({
  onOpen,
  place,
  bot,
  paused,
  className,
}: {
  onOpen: () => void
  place: PlaceId
  bot: number
  paused: boolean
  className?: string
}) {
  const canvas = useRef<HTMLCanvasElement>(null)
  const visible = useDocumentVisible()
  const [live, setLive] = useState(false)
  const [page, setPage] = useState<DisplayPage | null>(null)
  const [undecodable, setUndecodable] = useState(false)
  const watching = !paused && !undecodable && visible && typeof VideoDecoder !== "undefined"

  useEffect(() => {
    if (!watching) return
    const decoder = decoderFor(canvas, (phase) => {
      setLive(phase.kind === "live")
      setUndecodable(phase.kind !== "live")
    })
    const stop = previewDisplay({ kind: "bot", place, bot }, decoder, {
      onPage: setPage,
      onEnd: () => {
        setLive(false)
        setPage(null)
      },
    })
    return () => {
      stop()
      decoder.close()
    }
  }, [watching, place, bot])

  return <BrowserPipWindow canvas={canvas} className={className} live={live && watching} page={page} onOpen={onOpen} />
}
