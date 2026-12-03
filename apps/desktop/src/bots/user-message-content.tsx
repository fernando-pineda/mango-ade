import { useEffect, useState } from "react"
import type { FileUIPart } from "ai"

import {
  formatAttachmentSize,
  isSupportedImageMime,
  isSupportedVideoMime,
} from "@/components/ai-elements/prompt-attachments"
import { FileTextIcon } from "@/components/animate-ui/icons/file-text"
import { FileIcon } from "@/components/animate-ui/icons/file"
import { LoaderIcon } from "@/components/animate-ui/icons/loader"
import { PlayIcon } from "@/components/animate-ui/icons/play"
import { XIcon } from "@/components/animate-ui/icons/x"
import { Button } from "@/components/ui/button"
import { Dialog, DialogClose, DialogContent, DialogTitle } from "@/components/ui/dialog"
import { cn } from "@/lib/utils"

import { parseBotAttachmentUrl, type BotUIMessage } from "./chunks"
import { CollapsibleText } from "./collapsible-text"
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

function videoFormatBadge(mimeType: string): string {
  switch (mimeType.toLowerCase()) {
    case "video/mp4":
      return "MP4"
    case "video/webm":
      return "WEBM"
    case "video/quicktime":
      return "MOV"
    case "video/x-matroska":
      return "MKV"
    case "video/ogg":
      return "OGG"
    default:
      return "VIDEO"
  }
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

export function ImageLightboxBody({ image }: { image: PreviewImage | null }) {
  return (
    <>
      <div className="mb-2 flex items-center justify-between gap-3">
        <DialogTitle className="min-w-0 truncate text-sm font-medium">
          {image?.alt ?? "Attached image"}
        </DialogTitle>
        <DialogClose
          render={
            <Button aria-label="Close image preview" size="icon-sm" type="button" variant="ghost">
              <XIcon size={14} />
            </Button>
          }
        />
      </div>
      {image === null ? null : (
        <img
          alt={image.alt}
          className="max-h-[80vh] max-w-full rounded-lg object-contain"
          src={image.url}
        />
      )}
    </>
  )
}

export function ImageLightbox({
  image,
  onOpenChange,
}: {
  image: PreviewImage | null
  onOpenChange: (open: boolean) => void
}) {
  return (
    <Dialog open={image !== null} onOpenChange={onOpenChange}>
      <DialogContent className="w-auto max-w-[min(92vw,960px)] p-3">
        <ImageLightboxBody image={image} />
      </DialogContent>
    </Dialog>
  )
}

function UserVideoAttachment({ part, tone }: { part: FileUIPart; tone: "desktop" | "mobile" }) {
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
  const sizeBytes = ref !== null ? (ref.size > 0 ? ref.size : null) : estimateDataUrlBytes(part.url)
  const badge = videoFormatBadge(part.mediaType)
  const mobile = tone === "mobile"

  return (
    <div
      className={cn(
        "w-full max-w-[300px] overflow-hidden rounded-lg border",
        mobile ? "border-white/15 bg-black/40" : "border-border/70 bg-background/50",
      )}
      data-user-video=""
    >
      {resolvedSrc !== null ? (
        <video
          aria-label={label}
          className="block max-h-56 w-full bg-black object-contain"
          controls
          playsInline
          preload="metadata"
          src={resolvedSrc}
        />
      ) : failed ? (
        <div
          className={cn(
            "flex h-28 items-center justify-center gap-2 px-3 text-xs",
            mobile ? "text-white/60" : "text-muted-foreground",
          )}
        >
          <PlayIcon size={14} />
          <span>Video preview unavailable</span>
        </div>
      ) : (
        <div
          className={cn(
            "flex h-28 items-center justify-center gap-2 px-3 text-xs",
            mobile ? "text-white/60" : "text-muted-foreground",
          )}
        >
          <LoaderIcon className="animate-spin" size={14} />
          <span>Loading video...</span>
        </div>
      )}
      <div
        className={cn(
          "flex items-center justify-between gap-2 border-t px-2.5 py-1.5 text-[11px]",
          mobile ? "border-white/10 text-white/80" : "border-border/60 text-muted-foreground",
        )}
      >
        <span
          className={cn("min-w-0 truncate font-medium", mobile ? "text-white/90" : "text-foreground/90")}
          title={label}
        >
          {label}
        </span>
        <span className="flex shrink-0 items-center gap-1.5 tabular-nums">
          {sizeBytes !== null ? <span>{formatAttachmentSize(sizeBytes)}</span> : null}
          <span
            className={cn(
              "rounded px-1 py-0.5 text-[10px] font-medium tracking-wide",
              mobile ? "bg-white/10 text-white/75" : "bg-muted text-muted-foreground",
            )}
          >
            {badge}
          </span>
        </span>
      </div>
    </div>
  )
}

const TEXTUAL_MIME_PREFIXES = ["text/", "application/json", "application/xml", "application/javascript", "application/toml", "application/yaml"]

function isTextualMime(mediaType: string): boolean {
  const mime = mediaType.toLowerCase()
  return TEXTUAL_MIME_PREFIXES.some((prefix) => mime.startsWith(prefix))
}

function fileExtensionBadge(name: string, mediaType: string): string {
  const dot = name.lastIndexOf(".")
  if (dot > 0 && dot < name.length - 1) return name.slice(dot + 1).toUpperCase().slice(0, 5)
  if (mediaType === "application/pdf") return "PDF"
  return "FILE"
}

function UserFileChip({ part, tone }: { part: FileUIPart; tone: "desktop" | "mobile" }) {
  const ref = parseBotAttachmentUrl(part.url)
  const label = part.filename ?? "Attached file"
  const sizeBytes = ref !== null ? (ref.size > 0 ? ref.size : null) : estimateDataUrlBytes(part.url)
  const badge = fileExtensionBadge(label, part.mediaType)
  const Icon = isTextualMime(part.mediaType) ? FileTextIcon : FileIcon
  const mobile = tone === "mobile"

  return (
    <div
      className={cn(
        "flex w-full max-w-[300px] items-center gap-2.5 rounded-lg border px-2.5 py-2",
        mobile ? "border-white/15 bg-black/40" : "border-border/70 bg-background/50",
      )}
      data-user-file=""
    >
      <span
        className={cn(
          "flex size-8 shrink-0 items-center justify-center rounded-md",
          mobile ? "bg-white/10 text-white/80" : "bg-muted text-muted-foreground",
        )}
      >
        <Icon size={15} />
      </span>
      <span className="flex min-w-0 flex-1 flex-col gap-0.5">
        <span
          className={cn("truncate text-xs font-medium", mobile ? "text-white/90" : "text-foreground/90")}
          title={label}
        >
          {label}
        </span>
        <span
          className={cn(
            "flex items-center gap-1.5 text-[11px] tabular-nums",
            mobile ? "text-white/60" : "text-muted-foreground",
          )}
        >
          {sizeBytes !== null ? <span>{formatAttachmentSize(sizeBytes)}</span> : null}
          <span
            className={cn(
              "rounded px-1 py-0.5 text-[10px] font-medium tracking-wide",
              mobile ? "bg-white/10 text-white/75" : "bg-muted text-muted-foreground",
            )}
          >
            {badge}
          </span>
        </span>
      </span>
    </div>
  )
}

export function UserMessageContent({
  message,
  tone = "desktop",
}: {
  message: BotUIMessage
  tone?: "desktop" | "mobile"
}) {
  const [preview, setPreview] = useState<PreviewImage | null>(null)
  const images = imagePartsOf(message)
  const videos = videoPartsOf(message)
  const files = filePartsOf(message)
  const text = textOfUserMessage(message)
  const single = images.length === 1

  return (
    <>
      <div className="flex flex-col gap-2">
        {images.length > 0 ? (
          <div className="flex flex-wrap gap-2">
            {images.map((part, index) => {
              const alt = part.filename ?? "Attached image"
              return (
                <button
                  key={`${message.id}-img-${String(index)}`}
                  aria-label={`Open ${alt}`}
                  className={cn(
                    "group/img block overflow-hidden rounded-lg border transition-opacity hover:opacity-90 focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none",
                    tone === "mobile" ? "border-white/15 bg-black/30" : "border-border/70 bg-background/40",
                  )}
                  data-user-image=""
                  type="button"
                  onClick={() => {
                    setPreview({ url: part.url, alt })
                  }}
                >
                  <img
                    alt={alt}
                    className={single ? "max-h-60 max-w-64 object-cover" : "size-24 object-cover"}
                    src={part.url}
                  />
                </button>
              )
            })}
          </div>
        ) : null}
        {videos.length > 0 ? (
          <div className="flex flex-col gap-2">
            {videos.map((part, index) => (
              <UserVideoAttachment key={`${message.id}-vid-${String(index)}`} part={part} tone={tone} />
            ))}
          </div>
        ) : null}
        {files.length > 0 ? (
          <div className="flex flex-col gap-2">
            {files.map((part, index) => (
              <UserFileChip key={`${message.id}-file-${String(index)}`} part={part} tone={tone} />
            ))}
          </div>
        ) : null}
        {text.length > 0 ? (
          <CollapsibleText fadeClassName="from-muted" text={text}>
            <span className="block whitespace-pre-wrap">{text}</span>
          </CollapsibleText>
        ) : null}
      </div>
      <ImageLightbox
        image={preview}
        onOpenChange={(open) => {
          if (!open) setPreview(null)
        }}
      />
    </>
  )
}