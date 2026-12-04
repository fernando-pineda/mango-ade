import { useVirtualizer } from "@tanstack/react-virtual"
import { useRef } from "react"
import { Button, Icon, IconButton, ProgressBar, Text } from "rift-ds"

import type { Transfer } from "@/lib/ipc"
import { report } from "@/lib/report"

import { formatSize } from "./format"
import "./files.css"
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
  const finished = isFinished(transfer)
  const failed = transfer.state.kind === "failed"
  return (
    <>
      <Icon className="files-transfer-icon" name={transfer.direction === "upload" ? "upload" : "download"} size="500" tone="neutral" />
      <div className="files-transfer-main">
        <div className="files-transfer-line">
          <Text truncate as="span" className="files-transfer-name" tier="paragraph-sm">
            {transfer.name}
          </Text>
          <Text truncate as="span" className="files-transfer-state" numeric={!failed} tier="caption" tone={failed ? "error" : "neutral"}>
            {stateText(transfer)}
          </Text>
        </div>
        {finished ? null : (
          <ProgressBar aria-label={transfer.name} size="compact" value={(transfer.transferred / Math.max(transfer.size, 1)) * 100} />
        )}
      </div>
      <IconButton
        className="files-transfer-remove"
        icon="close"
        label={finished ? `Remove ${transfer.name}` : `Cancel ${transfer.name}`}
        size="compact"
        variant="tertiary"
        onClick={onRemove}
      />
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
    <section aria-label="Transfers" className="files-transfers" data-slot="transfers">
      <div className="files-transfers-head">
        <Text as="span" tier="caption" tone="neutral">
          Transfers
        </Text>
        <Button
          disabled={finished.length === 0}
          label="Clear finished"
          size="compact"
          variant="tertiary"
          onClick={() => {
            onRemove(finished).catch(report)
          }}
        />
      </div>
      <div ref={scroller} className="files-transfers-scroll">
        <div className="files-transfers-body" style={{ height: virtualizer.getTotalSize() }}>
          {virtualizer.getVirtualItems().map((virtual) => {
            const transfer = transfers[virtual.index]
            if (!transfer) return null
            return (
              <div
                key={transfer.id}
                className="files-transfer"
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
