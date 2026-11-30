import { useVirtualizer } from "@tanstack/react-virtual"
import { useRef } from "react"

import { DownloadIcon } from "@/components/animate-ui/icons/download"
import { UploadIcon } from "@/components/animate-ui/icons/upload"
import { XIcon } from "@/components/animate-ui/icons/x"
import { HaloProgress } from "@/components/ui/halo-progress"
import type { Transfer } from "@/lib/ipc"
import { report } from "@/lib/report"

import { formatSize } from "./format"
import { isFinished } from "./use-transfers"

const ROW_HEIGHT = 44

function stateText(transfer: Transfer): string {
  const amount = `${formatSize(transfer.transferred)} of ${formatSize(transfer.size)}`
  switch (transfer.state.kind) {
    case "queued":
      return "Waiting"
    case "running":
      return amount
    case "interrupted":
      return `${amount} · ${transfer.state.reason}, retrying`
    case "done":
      return transfer.direction === "upload" ? `Uploaded to ${transfer.remote}` : `Saved to ${transfer.local}`
    case "failed":
      return transfer.state.reason
  }
}

function TransferRow({ transfer, onRemove }: { transfer: Transfer; onRemove: () => void }) {
  const Icon = transfer.direction === "upload" ? UploadIcon : DownloadIcon
  const finished = isFinished(transfer)
  return (
    <>
      <Icon className="shrink-0 text-muted-foreground" size={14} />
      <div className="flex min-w-0 flex-1 flex-col gap-1">
        <div className="flex min-w-0 items-baseline gap-2">
          <span className="min-w-0 shrink truncate">{transfer.name}</span>
          <span
            className={
              transfer.state.kind === "failed"
                ? "min-w-0 flex-1 truncate text-[12px] text-destructive"
                : "min-w-0 flex-1 truncate text-[12px] text-muted-foreground tabular-nums"
            }
          >
            {stateText(transfer)}
          </span>
        </div>
        {finished ? null : <HaloProgress aria-label={transfer.name} max={Math.max(transfer.size, 1)} value={transfer.transferred} />}
      </div>
      <button
        aria-label={finished ? `Remove ${transfer.name}` : `Cancel ${transfer.name}`}
        className="flex size-6 shrink-0 items-center justify-center rounded text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
        type="button"
        onClick={onRemove}
      >
        <XIcon size={14} />
      </button>
    </>
  )
}

export function TransfersPanel({
  transfers,
  onRemove,
}: {
  transfers: readonly Transfer[]
  onRemove: (ids: readonly number[]) => Promise<void>
}) {
  const scroller = useRef<HTMLDivElement>(null)
  const virtualizer = useVirtualizer({
    count: transfers.length,
    getScrollElement: () => scroller.current,
    estimateSize: () => ROW_HEIGHT,
    overscan: 6,
  })
  const finished = transfers.filter(isFinished).map((transfer) => transfer.id)

  if (transfers.length === 0) return null
  return (
    <section aria-label="Transfers" className="flex shrink-0 flex-col gap-1 border-t pt-2" data-slot="transfers">
      <div className="flex h-7 items-center justify-between text-[12px] text-muted-foreground">
        <span>Transfers</span>
        <button
          className="rounded px-2 py-1 transition-colors hover:bg-accent hover:text-foreground disabled:opacity-40"
          disabled={finished.length === 0}
          type="button"
          onClick={() => {
            onRemove(finished).catch(report)
          }}
        >
          Clear finished
        </button>
      </div>
      <div ref={scroller} className="max-h-44 overflow-y-auto">
        <div className="relative w-full" style={{ height: virtualizer.getTotalSize() }}>
          {virtualizer.getVirtualItems().map((virtual) => {
            const transfer = transfers[virtual.index]
            if (!transfer) return null
            return (
              <div
                key={transfer.id}
                className="absolute inset-x-0 top-0 flex items-center gap-2 px-1 text-[13px]"
                data-transfer={transfer.state.kind}
                style={{ height: virtual.size, transform: `translateY(${String(virtual.start)}px)` }}
              >
                <TransferRow
                  transfer={transfer}
                  onRemove={() => {
                    onRemove([transfer.id]).catch(report)
                  }}
                />
              </div>
            )
          })}
        </div>
      </div>
    </section>
  )
}
