import { useEffect, useState } from "react"
import type { FileUIPart } from "ai"
import { AttachmentTile, Figure, Lightbox, Spinner, Stack, Text } from "rift-ds"
import { getFileKind } from "rift-ds/components/Attachment/fileTypes"

import {
  formatAttachmentSize,
  isSupportedImageMime,
  isSupportedVideoMime,
} from "@/components/ai-elements/prompt-attachments"

import { parseBotAttachmentUrl, type BotUIMessage } from "./chunks"
import { readBotAttachment } from "./ipc"

type PreviewImage = {
  url: string
  alt: string
}

const MAX_CACHED_VIDEO_URLS = 32
const videoBlobUrlCache = new Map<string, string>()

function cacheVideoBlobUrl(key: string, url: string): void {
  if (videoBlobUrlCache.size >= MAX_CACHED_VIDEO_URLS) {
    const oldest = videoBlobUrlCache.keys().next()
    if (!oldest.done) {
      const evicted = videoBlobUrlCache.get(oldest.value)
      videoBlobUrlCache.delete(oldest.value)
      if (evicted !== undefined && typeof URL.revokeObjectURL === "function") {
        URL.revokeObjectURL(evicted)
      }
    }
  }
  videoBlobUrlCache.set(key, url)
}

function estimateDataUrlBytes(url: string): number | null {
  const marker = ";base64,"
  const index = url.indexOf(marker)
  if (index < 0) return null
  const encoded = url.slice(index + marker.length)
  if (encoded.length === 0) return 0
  const padding = encoded.endsWith("==") ? 2 : encoded.endsWith("=") ? 1 : 0
  return Math.max(0, Math.floor((encoded.length * 3) / 4) - padding)
}

export function imagePartsOf(message: BotUIMessage): FileUIPart[] {
  return message.parts.filter(
    (part): part is FileUIPart => part.type === "file" && isSupportedImageMime(part.mediaType),
  )
}

export function videoPartsOf(message: BotUIMessage): FileUIPart[] {
  return message.parts.filter(
    (part): part is FileUIPart => part.type === "file" && isSupportedVideoMime(part.mediaType),
  )
}

export function filePartsOf(message: BotUIMessage): FileUIPart[] {
  return message.parts.filter(
    (part): part is FileUIPart =>
      part.type === "file" && !isSupportedImageMime(part.mediaType) && !isSupportedVideoMime(part.mediaType),
  )
}

export function textOfUserMessage(message: BotUIMessage): string {
  return message.parts
    .filter((part) => part.type === "text")
    .map((part) => part.text)
    .join("\n")
}

export function payloadFromUserMessage(message: BotUIMessage): { text: string; files: FileUIPart[] } | null {
  if (message.role !== "user") return null
  const text = textOfUserMessage(message)
  const files = message.parts.filter((part): part is FileUIPart => part.type === "file")
  if (text.length === 0 && files.length === 0) return null
  return { text, files }
}

export function dispatchPreparedBotMessage(
  sendMessage: (
    message:
      | { text: string; files?: FileUIPart[]; messageId?: string }
      | { files: FileUIPart[]; messageId?: string },
  ) => Promise<void>,
  payload: { text: string; files: FileUIPart[] },
  messageId?: string,
): Promise<void> {
  const target = messageId === undefined ? {} : { messageId }
  if (payload.text.length > 0 && payload.files.length > 0) {
    return sendMessage({ text: payload.text, files: payload.files, ...target })
  }
  if (payload.files.length > 0) {
    return sendMessage({ files: payload.files, ...target })
  }
  return sendMessage({ text: payload.text, ...target })
}

export function ImageLightbox({
  image,
  onOpenChange,
}: {
  image: PreviewImage | null
  onOpenChange: (open: boolean) => void
}) {
  return (
    <Lightbox
      alt={image?.alt ?? "Attached image"}
      caption={image?.alt}
      closeLabel="Close image preview"
      open={image !== null}
      src={image?.url}
      onOpenChange={onOpenChange}
    />
  )
}

function attachmentBytes(part: FileUIPart): number | null {
  const ref = parseBotAttachmentUrl(part.url)
  return ref !== null ? (ref.size > 0 ? ref.size : null) : estimateDataUrlBytes(part.url)
}

function fileExtensionBadge(name: string, mediaType: string): string {
  const dot = name.lastIndexOf(".")
  if (dot > 0 && dot < name.length - 1) return name.slice(dot + 1).toUpperCase().slice(0, 5)
  if (mediaType === "application/pdf") return "PDF"
  if (isSupportedVideoMime(mediaType)) return mediaType.slice("video/".length).toUpperCase().slice(0, 5)
  return "FILE"
}

function attachmentMeta(part: FileUIPart, label: string): string {
  const bytes = attachmentBytes(part)
  return [bytes === null ? null : formatAttachmentSize(bytes), fileExtensionBadge(label, part.mediaType)]
    .filter((entry) => entry !== null)
    .join(" · ")
}

function UserVideoAttachment({ part }: { part: FileUIPart }) {
  const ref = parseBotAttachmentUrl(part.url)
  const refPlace = ref?.place
  const refBot = ref?.bot
  const refAttachmentId = ref?.attachmentId
  const cacheKey =
    refPlace !== undefined && refBot !== undefined && refAttachmentId !== undefined
      ? `${refPlace}:${String(refBot)}:${refAttachmentId}`
      : null
  const [loaded, setLoaded] = useState<{ key: string; url: string | null; failed: boolean } | null>(null)
  const cachedSrc = cacheKey === null ? part.url : (videoBlobUrlCache.get(cacheKey) ?? null)
  const matchingLoaded = cacheKey !== null && loaded?.key === cacheKey ? loaded : null
  const resolvedSrc = cachedSrc ?? matchingLoaded?.url ?? null
  const failed = cachedSrc === null && (matchingLoaded?.failed ?? false)

  useEffect(() => {
    if (
      refPlace === undefined ||
      refBot === undefined ||
      refAttachmentId === undefined ||
      cacheKey === null ||
      videoBlobUrlCache.has(cacheKey)
    ) {
      return
    }
    let active = true
    void readBotAttachment(refPlace, refBot, refAttachmentId)
      .then((buffer) => {
        if (!active) return
        const blobUrl = URL.createObjectURL(new Blob([buffer], { type: part.mediaType }))
        cacheVideoBlobUrl(cacheKey, blobUrl)
        setLoaded({ key: cacheKey, url: blobUrl, failed: false })
      })
      .catch(() => {
        if (!active) return
        setLoaded({ key: cacheKey, url: null, failed: true })
      })
    return () => {
      active = false
    }
  }, [cacheKey, part.mediaType, refAttachmentId, refBot, refPlace])

  const label = part.filename ?? "Attached video"

  return (
    <Figure caption={`${label} · ${attachmentMeta(part, label)}`} data-user-video="">
      {resolvedSrc !== null ? (
        <video aria-label={label} controls playsInline preload="metadata" src={resolvedSrc} />
      ) : failed ? (
        <Text tier="caption" tone="neutral">
          Video preview unavailable
        </Text>
      ) : (
        <Stack align="center" direction="row" gap="100">
          <Spinner size="sm" />
          <Text tier="caption" tone="neutral">
            Loading video...
          </Text>
        </Stack>
      )}
    </Figure>
  )
}

export function UserMessageContent({
  message,
}: {
  message: BotUIMessage
  tone?: "desktop" | "mobile"
}) {
  const [preview, setPreview] = useState<PreviewImage | null>(null)
  const images = imagePartsOf(message)
  const videos = videoPartsOf(message)
  const files = filePartsOf(message)
  const text = textOfUserMessage(message)

  return (
    <>
      <Stack gap="200">
        {images.length > 0 ? (
          <Stack direction="row" gap="200" wrap>
            {images.map((part, index) => {
              const alt = part.filename ?? "Attached image"
              return (
                <AttachmentTile
                  key={`${message.id}-img-${String(index)}`}
                  data-user-image=""
                  kind="image"
                  name={alt}
                  previewAlt={alt}
                  previewSrc={part.url}
                  onClick={() => {
                    setPreview({ url: part.url, alt })
                  }}
                />
              )
            })}
          </Stack>
        ) : null}
        {videos.map((part, index) => (
          <UserVideoAttachment key={`${message.id}-vid-${String(index)}`} part={part} />
        ))}
        {files.length > 0 ? (
          <Stack direction="row" gap="200" wrap>
            {files.map((part, index) => {
              const label = part.filename ?? "Attached file"
              return (
                <AttachmentTile
                  key={`${message.id}-file-${String(index)}`}
                  data-user-file=""
                  kind={getFileKind({ name: label, type: part.mediaType })}
                  meta={attachmentMeta(part, label)}
                  name={label}
                  typeLabel={fileExtensionBadge(label, part.mediaType)}
                />
              )
            })}
          </Stack>
        ) : null}
        {text.length > 0 ? <span className="block whitespace-pre-wrap">{text}</span> : null}
      </Stack>
      <ImageLightbox
        image={preview}
        onOpenChange={(open) => {
          if (!open) setPreview(null)
        }}
      />
    </>
  )
}
