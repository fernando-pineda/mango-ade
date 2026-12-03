import { isSupportedImageMime, isSupportedVideoMime } from "@/components/ai-elements/prompt-attachments"
import { PauseIcon } from "@/components/animate-ui/icons/pause"
import { PlayIcon } from "@/components/animate-ui/icons/play"
import { XIcon } from "@/components/animate-ui/icons/x"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { cn } from "@/lib/utils"

import type { BotQueueItem, BotQueueState } from "./queue"

function attachmentCountLabel(files: BotQueueItem["files"]): string {
  let images = 0
  let videos = 0
  let others = 0
  for (const file of files) {
    if (isSupportedVideoMime(file.mediaType)) videos += 1
    else if (isSupportedImageMime(file.mediaType)) images += 1
    else others += 1
  }
  const parts: string[] = []
  if (images > 0) parts.push(images === 1 ? "1 image" : `${String(images)} images`)
  if (videos > 0) parts.push(videos === 1 ? "1 video" : `${String(videos)} videos`)
  if (others > 0) parts.push(others === 1 ? "1 file" : `${String(others)} files`)
  return parts.length > 0 ? parts.join(", ") : `${String(files.length)} attachments`
}

function queueItemSummary(item: BotQueueItem): string {
  const trimmed = item.text.trim()
  if (trimmed.length > 0) return trimmed
  const count = item.files.length
  if (count === 1) {
    const first = item.files[0]
    if (first?.filename !== undefined && first.filename.length > 0) return first.filename
    if (isSupportedVideoMime(first?.mediaType ?? "")) return "Video attachment"
    if (isSupportedImageMime(first?.mediaType ?? "")) return "Image attachment"
    return "File attachment"
  }
  return attachmentCountLabel(item.files)
}

export function BotQueuePanel({
  queue,
  tone = "desktop",
  onPause,
  onResume,
  onClear,
  onRemoveItem,
}: {
  queue: BotQueueState
  tone?: "desktop" | "mobile"
  onPause: () => void
  onResume: () => void
  onClear: () => void
  onRemoveItem: (id: string) => void
}) {
  if (queue.items.length === 0) return null

  const mobile = tone === "mobile"
  const count = queue.items.length

  return (
    <div
      className={cn(
        "shrink-0 border-t px-3 py-2",
        mobile ? "border-white/10 bg-white/[0.03] text-white" : "border-border bg-muted/25 text-foreground",
      )}
      data-bot-queue=""
      data-queue-paused={queue.paused ? "true" : "false"}
    >
      <div className="mb-1.5 flex items-center justify-between gap-2">
        <div className="flex min-w-0 items-center gap-2 text-xs">
          <span className="font-medium">Queued ({count})</span>
          {queue.paused ? (
            <Badge
              className={cn(
                "h-4 px-1.5 text-[10px]",
                mobile ? "border-amber-400/30 bg-amber-400/15 text-amber-300" : "border-amber-500/30 bg-amber-500/10 text-amber-400",
              )}
              variant="outline"
            >
              Paused
            </Badge>
          ) : null}
        </div>
        <div className="flex shrink-0 items-center gap-1">
          <Button
            aria-label={queue.paused ? "Resume queue" : "Pause queue"}
            className={cn("h-6 gap-1 px-2 text-[11px]", mobile && "text-white/85 hover:bg-white/[0.08] hover:text-white")}
            data-queue-toggle=""
            size="xs"
            type="button"
            variant="ghost"
            onClick={queue.paused ? onResume : onPause}
          >
            {queue.paused ? <PlayIcon animateOnHover size={11} /> : <PauseIcon animateOnHover size={11} />}
            <span>{queue.paused ? "Resume" : "Pause"}</span>
          </Button>
          <Button
            aria-label="Clear all queued messages"
            className={cn("h-6 px-2 text-[11px]", mobile ? "text-white/65 hover:bg-white/[0.08] hover:text-white" : "text-muted-foreground")}
            data-queue-clear=""
            size="xs"
            type="button"
            variant="ghost"
            onClick={onClear}
          >
            Clear all
          </Button>
        </div>
      </div>
      <div className="flex max-h-36 flex-col gap-1 overflow-y-auto">
        {queue.items.map((item, index) => {
          const preview = queueItemSummary(item)
          const fileCount = item.files.length
          const firstFile = item.files[0]
          const firstIsVideo = firstFile?.mediaType.startsWith("video/") ?? false
          return (
            <div
              key={item.id}
              className={cn(
                "flex items-center gap-2 rounded-md border px-2 py-1 text-xs",
                mobile ? "border-white/10 bg-white/[0.04]" : "border-border/80 bg-background/70",
              )}
              data-queue-item={item.id}
            >
              <span className={cn("w-4 shrink-0 text-[11px] tabular-nums", mobile ? "text-white/45" : "text-muted-foreground")}>
                {index + 1}.
              </span>
              {firstFile !== undefined ? (
                firstIsVideo ? (
                  <span className="flex size-4 shrink-0 items-center justify-center rounded bg-black/50 text-white">
                    <PlayIcon size={9} />
                  </span>
                ) : (
                  <img
                    alt={firstFile.filename ?? "Queued image"}
                    className="size-4 shrink-0 rounded object-cover"
                    src={firstFile.url}
                  />
                )
              ) : null}
              <span className="min-w-0 flex-1 truncate">{preview}</span>
              {fileCount > 0 ? (
                <span className={cn("shrink-0 text-[11px]", mobile ? "text-white/55" : "text-muted-foreground")}>
                  {attachmentCountLabel(item.files)}
                </span>
              ) : null}
              <button
                aria-label={`Remove queued message ${String(index + 1)}`}
                className={cn(
                  "flex size-5 shrink-0 items-center justify-center rounded-sm transition-colors",
                  mobile
                    ? "text-white/55 hover:bg-white/[0.12] hover:text-white"
                    : "text-muted-foreground hover:bg-accent hover:text-foreground",
                )}
                data-remove-queued={item.id}
                type="button"
                onClick={() => {
                  onRemoveItem(item.id)
                }}
              >
                <XIcon size={12} />
              </button>
            </div>
          )
        })}
      </div>
    </div>
  )
}
