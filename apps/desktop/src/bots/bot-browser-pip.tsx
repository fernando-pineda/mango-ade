import { GlobeIcon } from "@/components/animate-ui/icons/globe"
import { MaximizeIcon } from "@/components/animate-ui/icons/maximize"

export function BotBrowserPip({ onOpen }: { onOpen: () => void }) {
  return (
    <button
      aria-label="Open agent browser"
      className="group/pip absolute top-3 right-4 z-10 w-48 overflow-hidden rounded-lg border border-white/[0.12] bg-black/55 text-left shadow-lg backdrop-blur-md transition hover:border-white/25 hover:bg-black/70 focus-visible:ring-2 focus-visible:ring-ring/60 focus-visible:outline-none"
      data-bot-browser-pip=""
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
          <span className="truncate">Browser</span>
        </span>
      </span>
      <span className="relative flex aspect-video items-center justify-center">
        <GlobeIcon className="text-white/20" size={28} />
        <span className="absolute inset-0 flex items-center justify-center gap-1.5 bg-black/60 text-[11px] font-medium text-white opacity-0 transition-opacity group-hover/pip:opacity-100 group-focus-visible/pip:opacity-100">
          <MaximizeIcon size={12} />
          Open browser
        </span>
      </span>
    </button>
  )
}
