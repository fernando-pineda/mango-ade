import { Badge, Button, IconButton, Stack, Text } from "rift-ds"

import { isSupportedImageMime, isSupportedVideoMime } from "@/components/ai-elements/prompt-attachments"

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

  return (
    <Stack className="shrink-0 border-t border-[var(--color-bg-container-border)] px-4 py-2" data-bot-queue="" data-queue-paused={queue.paused ? "true" : "false"} gap="100">
      <Stack align="center" direction="row" gap="200" justify="between">
        <Stack align="center" direction="row" gap="200">
          <Text as="span" tier="caption" weight="emphasis">
            Queued ({queue.items.length})
          </Text>
          {queue.paused ? <Badge label="Paused" variant="warning" /> : null}
        </Stack>
        <Stack direction="row" gap="100">
          <Button
            aria-label={queue.paused ? "Resume queue" : "Pause queue"}
            data-queue-toggle=""
            iconLeft={queue.paused ? "play_arrow" : "pause"}
            label={queue.paused ? "Resume" : "Pause"}
            size="compact"
            variant="tertiary"
            onClick={queue.paused ? onResume : onPause}
          />
          <Button
            aria-label="Clear all queued messages"
            data-queue-clear=""
            label="Clear all"
            size="compact"
            variant="tertiary"
            onClick={onClear}
          />
        </Stack>
      </Stack>
      <Stack as="ol" className="max-h-36 overflow-y-auto" gap="050">
        {queue.items.map((item, index) => (
          <Stack key={item.id} align="center" as="li" data-queue-item={item.id} direction="row" gap="200">
            <Text as="span" numeric tier="caption" tone="neutral">
              {index + 1}.
            </Text>
            <Text as="span" className="min-w-0 flex-1" tier="caption" truncate>
              {queueItemSummary(item)}
            </Text>
            {item.files.length > 0 ? <Badge label={attachmentCountLabel(item.files)} variant="neutral" /> : null}
            <IconButton
              data-remove-queued={item.id}
              icon="close"
              label={`Remove queued message ${String(index + 1)}`}
              size="compact"
              tooltip={false}
              variant="tertiary"
              onClick={() => {
                onRemoveItem(item.id)
              }}
            />
          </Stack>
        ))}
      </Stack>
    </Stack>
  )
}
