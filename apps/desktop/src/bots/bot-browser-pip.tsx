import { useEffect, useRef, useState, type RefObject } from "react"

import { GlobeIcon } from "@/components/animate-ui/icons/globe"
import { MaximizeIcon } from "@/components/animate-ui/icons/maximize"
import { decoderFor } from "@/display/decoder"
import type { DisplayPage, PlaceId } from "@/lib/ipc"
import { useDocumentVisible } from "@/lib/visibility"

import { previewDisplay } from "./browser-preview"

const HOST = /^[a-z][a-z0-9+.-]*:\/\/([^/?#:]+)/i

function labelOf(page: DisplayPage | null): string {
  if (page === null) return "Browser"
  const host = page.url === null ? undefined : HOST.exec(page.url)?.[1]
  return host ?? (page.title || "Browser")
}

export function BrowserPipWindow({
  onOpen,
  canvas,
  live,
  page,
}: {
  onOpen: () => void
  canvas: RefObject<HTMLCanvasElement | null>
  live: boolean
  page: DisplayPage | null
}) {
  return (
    <button
      aria-label="Open agent browser"
      className="group/pip absolute top-3 right-4 z-10 w-48 overflow-hidden rounded-lg border border-white/[0.12] bg-black/55 text-left shadow-lg backdrop-blur-md transition hover:border-white/25 hover:bg-black/70 focus-visible:ring-2 focus-visible:ring-ring/60 focus-visible:outline-none"
      data-bot-browser-pip={live ? "live" : "idle"}
      type="button"
      onClick={onOpen}
      onMouseDown={(event) => {
        event.preventDefault()
      }}
    >
      <span className="flex items-center gap-1.5 border-b border-white/[0.08] bg-white/[0.04] px-2 py-1.5">
        <span aria-hidden className="flex gap-1">
          <span className="size-1.5 rounded-full bg-white/25" />
          <span className="size-1.5 rounded-full bg-white/25" />
          <span className="size-1.5 rounded-full bg-white/25" />
        </span>
        <span className="flex min-w-0 flex-1 items-center gap-1 rounded-sm bg-white/[0.06] px-1.5 py-0.5 text-[10px] text-muted-foreground">
          <GlobeIcon className="shrink-0" size={10} />
          <span className="truncate">{labelOf(live ? page : null)}</span>
        </span>
        {live ? <span aria-label="Live" className="size-1.5 shrink-0 rounded-full bg-emerald-400" data-live-dot="" /> : null}
      </span>
      <span className="relative flex aspect-video items-center justify-center bg-black">
        {live ? null : <GlobeIcon className="text-white/20" size={28} />}
        <canvas ref={canvas} className={live ? "absolute inset-0 size-full object-contain" : "hidden"} />
        <span className="absolute inset-0 flex items-center justify-center gap-1.5 bg-black/60 text-[11px] font-medium text-white opacity-0 transition-opacity group-hover/pip:opacity-100 group-focus-visible/pip:opacity-100">
          <MaximizeIcon size={12} />
          Open browser
        </span>
      </span>
    </button>
  )
}

export function BotBrowserPip({ onOpen, place, bot, paused }: { onOpen: () => void; place: PlaceId; bot: number; paused: boolean }) {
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

  return <BrowserPipWindow canvas={canvas} live={live && watching} page={page} onOpen={onOpen} />
}
