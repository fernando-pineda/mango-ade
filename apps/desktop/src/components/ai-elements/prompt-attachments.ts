import type { FileUIPart } from "ai"

import { createStore } from "@/lib/store"

import {
  compressAttachment,
  formatAttachmentSize,
  formatCompressionNotice,
  formatMediaMetadata,
  type CompressionOutcome,
  type MediaMetadata,
} from "./media-compress"

export { formatAttachmentSize }

export type PromptInputAttachmentFile = {
  id: string
  name: string
  mediaType: string
  size: number
  url: string
  file: File
  path?: string
}

export type AttachmentCompressionNotice = {
  id: string
  message: string
}

export type AttachmentCompressor = (
  file: PromptInputAttachmentFile,
  bytes: Uint8Array,
  maxBytes: number,
  kind: "image" | "video",
) => Promise<CompressionOutcome>

export type PrepareBotMessageOptions = {
  compressor?: AttachmentCompressor
  publishNotices?: boolean
}

export const COMPRESSION_NOTICE_TIMEOUT_MS = 5000

const MAX_BOT_IMAGES_PER_MESSAGE = 8
const MAX_BOT_IMAGE_BYTES = 8 * 1024 * 1024
const MAX_BOT_VIDEOS_PER_MESSAGE = 4
const MAX_BOT_VIDEO_BYTES = 12 * 1024 * 1024
const MAX_BOT_DOCUMENTS_PER_MESSAGE = 8
const MAX_BOT_DOCUMENT_BYTES = 12 * 1024 * 1024
const MAX_BOT_TOTAL_ATTACHMENT_BYTES = 12 * 1024 * 1024
const MAX_VIDEO_SOURCE_BYTES = 512 * 1024 * 1024

export const attachmentCompressionNoticeStore = createStore<readonly AttachmentCompressionNotice[]>([])

let noticeSequence = 0
let activeNoticeTimer: ReturnType<typeof setTimeout> | null = null
let activeNoticeBatchId = 0

function clearActiveNoticeTimer(): void {
  if (activeNoticeTimer !== null) {
    clearTimeout(activeNoticeTimer)
    activeNoticeTimer = null
  }
}

export function publishAttachmentCompressionNotices(
  notices: readonly string[],
  durationMs: number = COMPRESSION_NOTICE_TIMEOUT_MS,
): void {
  const nonEmpty = notices.filter((entry) => entry.trim().length > 0)
  if (nonEmpty.length === 0) return

  clearActiveNoticeTimer()
  activeNoticeBatchId += 1
  const batchId = activeNoticeBatchId

  const items: AttachmentCompressionNotice[] = nonEmpty.map((message) => {
    noticeSequence += 1
    return {
      id: `compression-notice-${String(noticeSequence)}`,
      message,
    }
  })

  attachmentCompressionNoticeStore.set(items)

  if (durationMs > 0) {
    activeNoticeTimer = setTimeout(() => {
      if (activeNoticeBatchId === batchId) {
        activeNoticeTimer = null
        attachmentCompressionNoticeStore.set([])
      }
    }, durationMs)
  }
}

export function dismissAttachmentCompressionNotice(id?: string): void {
  if (id === undefined) {
    clearActiveNoticeTimer()
    activeNoticeBatchId += 1
    attachmentCompressionNoticeStore.set([])
    return
  }

  const remaining = attachmentCompressionNoticeStore.get().filter((item) => item.id !== id)
  if (remaining.length === 0) {
    clearActiveNoticeTimer()
    activeNoticeBatchId += 1
  }
  attachmentCompressionNoticeStore.set(remaining)
}

export function clearAttachmentCompressionNotices(): void {
  dismissAttachmentCompressionNotice()
}

const SUPPORTED_BOT_IMAGE_MIMES = new Set(["image/png", "image/jpeg", "image/webp", "image/gif"])
const SUPPORTED_BOT_VIDEO_MIMES = new Set([
  "video/mp4",
  "video/webm",
  "video/quicktime",
  "video/x-matroska",
  "video/ogg",
])

export function isSupportedBotImageMime(mimeType: string): boolean {
  return SUPPORTED_BOT_IMAGE_MIMES.has(mimeType.trim().toLowerCase())
}

export function isSupportedBotVideoMime(mimeType: string): boolean {
  return SUPPORTED_BOT_VIDEO_MIMES.has(mimeType.trim().toLowerCase())
}

const IMAGE_EXTENSION_MIMES: Readonly<Record<string, string>> = {
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".gif": "image/gif",
}

const VIDEO_EXTENSION_MIMES: Readonly<Record<string, string>> = {
  ".mp4": "video/mp4",
  ".m4v": "video/mp4",
  ".webm": "video/webm",
  ".mov": "video/quicktime",
  ".mkv": "video/x-matroska",
  ".ogv": "video/ogg",
  ".ogg": "video/ogg",
}

const DOCUMENT_EXTENSION_MIMES: Readonly<Record<string, string>> = {
  ".pdf": "application/pdf",
  ".doc": "application/msword",
  ".docx": "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  ".xls": "application/vnd.ms-excel",
  ".xlsx": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  ".ppt": "application/vnd.ms-powerpoint",
  ".pptx": "application/vnd.openxmlformats-officedocument.presentationml.presentation",
  ".zip": "application/zip",
  ".tar": "application/x-tar",
  ".gz": "application/gzip",
  ".mp3": "audio/mpeg",
  ".wav": "audio/wav",
  ".m4a": "audio/mp4",
  ".txt": "text/plain",
  ".log": "text/plain",
  ".md": "text/markdown",
  ".csv": "text/csv",
  ".json": "application/json",
  ".xml": "application/xml",
  ".html": "text/html",
  ".htm": "text/html",
  ".css": "text/css",
  ".js": "application/javascript",
  ".mjs": "application/javascript",
  ".ts": "text/plain",
  ".tsx": "text/plain",
  ".rs": "text/plain",
  ".py": "text/plain",
  ".go": "text/plain",
  ".java": "text/plain",
  ".c": "text/plain",
  ".h": "text/plain",
  ".cpp": "text/plain",
  ".rb": "text/plain",
  ".sh": "text/plain",
  ".zsh": "text/plain",
  ".sql": "text/plain",
  ".svg": "image/svg+xml",
  ".toml": "application/toml",
  ".yaml": "application/yaml",
  ".yml": "application/yaml",
  ".ini": "text/plain",
  ".cfg": "text/plain",
  ".conf": "text/plain",
  ".env": "text/plain",
  ".diff": "text/plain",
  ".patch": "text/plain",
}

export function extractFilePath(file: File): string | undefined {
  if ("path" in file) {
    const candidate = (file as { path?: unknown }).path
    if (typeof candidate === "string" && candidate.length > 0) return candidate
  }
  return undefined
}

function shellQuote(value: string): string {
  if (/^[a-zA-Z0-9._/@:-]+$/.test(value)) return value
  return `'${value.replace(/'/g, "'\\''")}'`
}

export function splitNativeAttachmentPaths(files: readonly PromptInputAttachmentFile[]): {
  nativePaths: string[]
  fallbackFiles: PromptInputAttachmentFile[]
} {
  const nativePaths: string[] = []
  const fallbackFiles: PromptInputAttachmentFile[] = []
  for (const item of files) {
    if (item.path !== undefined) {
      nativePaths.push(item.path)
    } else {
      fallbackFiles.push(item)
    }
  }
  return { nativePaths, fallbackFiles }
}

export function formatTerminalFallbackAttachments(files: readonly PromptInputAttachmentFile[]): string {
  return files.map((item) => shellQuote(item.name)).join(" ")
}

function rawImageMime(item: Pick<PromptInputAttachmentFile, "mediaType" | "name">): string | null {
  const raw = item.mediaType.trim().toLowerCase()
  if (raw === "image/jpg") return "image/jpeg"
  if (raw.startsWith("image/") && raw !== "image/svg+xml") return raw
  if (raw === "" || raw === "application/octet-stream") {
    const dot = item.name.lastIndexOf(".")
    if (dot >= 0) {
      return IMAGE_EXTENSION_MIMES[item.name.slice(dot).toLowerCase()] ?? null
    }
  }
  return null
}

function normalizedImageMime(item: Pick<PromptInputAttachmentFile, "mediaType" | "name">): string | null {
  const candidate = rawImageMime(item)
  return candidate !== null && isSupportedBotImageMime(candidate) ? candidate : null
}

function rawVideoMime(item: Pick<PromptInputAttachmentFile, "mediaType" | "name">): string | null {
  const raw = item.mediaType.trim().toLowerCase()
  if (raw === "video/x-m4v") return "video/mp4"
  if (raw.startsWith("video/")) return raw
  if (raw === "" || raw === "application/octet-stream") {
    const dot = item.name.lastIndexOf(".")
    if (dot >= 0) {
      return VIDEO_EXTENSION_MIMES[item.name.slice(dot).toLowerCase()] ?? null
    }
  }
  return null
}

export function normalizedVideoMime(item: Pick<PromptInputAttachmentFile, "mediaType" | "name">): string | null {
  const candidate = rawVideoMime(item)
  return candidate !== null && isSupportedBotVideoMime(candidate) ? candidate : null
}

export function isVideoAttachment(item: Pick<PromptInputAttachmentFile, "mediaType" | "name">): boolean {
  return normalizedVideoMime(item) !== null
}

export function normalizedDocumentMime(item: Pick<PromptInputAttachmentFile, "mediaType" | "name">): string {
  const raw = item.mediaType.trim().toLowerCase()
  if (raw !== "" && raw !== "application/octet-stream") return raw
  const dot = item.name.lastIndexOf(".")
  if (dot >= 0) {
    return DOCUMENT_EXTENSION_MIMES[item.name.slice(dot).toLowerCase()] ?? "application/octet-stream"
  }
  return "application/octet-stream"
}

export function createAttachment(file: File, id: string = newAttachmentId(file)): PromptInputAttachmentFile {
  const rawMediaType = file.type || "application/octet-stream"
  const videoMime = normalizedVideoMime({ mediaType: rawMediaType, name: file.name })
  const documentMime = normalizedDocumentMime({ mediaType: rawMediaType, name: file.name })
  const mediaType = videoMime ?? (documentMime === "image/svg+xml" ? documentMime : rawMediaType)
  const isMedia = mediaType.startsWith("image/") || videoMime !== null
  const url = isMedia && typeof URL.createObjectURL === "function" ? URL.createObjectURL(file) : ""
  const path = extractFilePath(file)
  return path === undefined
    ? { id, name: file.name, mediaType, size: file.size, url, file }
    : { id, name: file.name, mediaType, size: file.size, url, file, path }
}

function newAttachmentId(file: File): string {
  return typeof crypto !== "undefined" && typeof crypto.randomUUID === "function"
    ? crypto.randomUUID()
    : `${file.name}-${String(file.size)}-${String(Date.now())}-${String(Math.random())}`
}

export function revokeAttachmentUrl(attachment: PromptInputAttachmentFile): void {
  if (attachment.url.startsWith("blob:") && typeof URL.revokeObjectURL === "function") {
    URL.revokeObjectURL(attachment.url)
  }
}

function bytesToBase64(bytes: Uint8Array): string {
  const chunkSize = 0x8000
  let binary = ""
  for (let offset = 0; offset < bytes.length; offset += chunkSize) {
    const slice = bytes.subarray(offset, offset + chunkSize)
    binary += String.fromCharCode(...slice)
  }
  return btoa(binary)
}

type PreparedMediaEntry = {
  kind: "image" | "video"
  item: PromptInputAttachmentFile
  mimeType: string
  name: string
  source: Uint8Array
  bytes: Uint8Array
  originalBytes: number
  individualMaxBytes: number
  compressed: boolean
  metadata?: MediaMetadata
}

function totalMediaBytes(entries: readonly PreparedMediaEntry[]): number {
  let total = 0
  for (const entry of entries) total += entry.bytes.byteLength
  return total
}

function applyCompressionOutcome(entry: PreparedMediaEntry, outcome: Extract<CompressionOutcome, { ok: true }>): void {
  entry.bytes = outcome.bytes
  entry.mimeType = outcome.mimeType
  entry.name = outcome.name
  entry.compressed = entry.compressed || outcome.compressed
  if (outcome.metadata !== undefined) {
    entry.metadata = outcome.metadata
  }
}

export async function prepareBotMessagePayload(
  text: string,
  files: readonly PromptInputAttachmentFile[],
  options?: PrepareBotMessageOptions,
): Promise<{ text: string; files: FileUIPart[]; notices: string[] } | { error: string }> {
  const imageItems: Array<{ item: PromptInputAttachmentFile; mimeType: string }> = []
  const videoItems: Array<{ item: PromptInputAttachmentFile; mimeType: string }> = []
  const documentItems: Array<{ item: PromptInputAttachmentFile; mimeType: string }> = []

  for (const item of files) {
    const imageMime = normalizedImageMime(item)
    if (imageMime !== null) {
      imageItems.push({ item, mimeType: imageMime })
      continue
    }
    const videoMime = normalizedVideoMime(item)
    if (videoMime !== null) {
      videoItems.push({ item, mimeType: videoMime })
      continue
    }
    documentItems.push({ item, mimeType: normalizedDocumentMime(item) })
  }

  if (imageItems.length > MAX_BOT_IMAGES_PER_MESSAGE) {
    return { error: `Attach at most ${String(MAX_BOT_IMAGES_PER_MESSAGE)} images per message.` }
  }
  if (videoItems.length > MAX_BOT_VIDEOS_PER_MESSAGE) {
    return { error: `Attach at most ${String(MAX_BOT_VIDEOS_PER_MESSAGE)} videos per message.` }
  }
  if (documentItems.length > MAX_BOT_DOCUMENTS_PER_MESSAGE) {
    return { error: `Attach at most ${String(MAX_BOT_DOCUMENTS_PER_MESSAGE)} files per message.` }
  }

  const documentEntries: Array<{ item: PromptInputAttachmentFile; mimeType: string; bytes: Uint8Array }> = []
  let documentBytes = 0
  for (const { item, mimeType } of documentItems) {
    const bytes = new Uint8Array(await item.file.arrayBuffer())
    if (bytes.byteLength === 0) {
      return { error: `Attached file "${item.name}" is empty.` }
    }
    if (bytes.byteLength > MAX_BOT_DOCUMENT_BYTES) {
      return {
        error: `File "${item.name}" is ${formatAttachmentSize(bytes.byteLength)}, exceeding the ${formatAttachmentSize(MAX_BOT_DOCUMENT_BYTES)} per-file limit.`,
      }
    }
    documentBytes += bytes.byteLength
    documentEntries.push({ item, mimeType, bytes })
  }
  if (documentBytes > MAX_BOT_TOTAL_ATTACHMENT_BYTES) {
    return {
      error: `Attached files exceed the ${formatAttachmentSize(MAX_BOT_TOTAL_ATTACHMENT_BYTES)} message limit (${formatAttachmentSize(documentBytes)}).`,
    }
  }
  const mediaBudgetBytes = MAX_BOT_TOTAL_ATTACHMENT_BYTES - documentBytes

  const entries: PreparedMediaEntry[] = []

  for (const { item, mimeType } of imageItems) {
    const bytes = new Uint8Array(await item.file.arrayBuffer())
    if (bytes.byteLength === 0) {
      return { error: `Attached image "${item.name}" is empty.` }
    }
    entries.push({
      kind: "image",
      item,
      mimeType,
      name: item.name,
      source: bytes,
      bytes,
      originalBytes: bytes.byteLength,
      individualMaxBytes: MAX_BOT_IMAGE_BYTES,
      compressed: false,
    })
  }

  for (const { item, mimeType } of videoItems) {
    if (item.file.size > MAX_VIDEO_SOURCE_BYTES) {
      return {
        error: `Video "${item.name}" is ${formatAttachmentSize(item.file.size)}, too large to compress (limit ${formatAttachmentSize(MAX_VIDEO_SOURCE_BYTES)}). Trim or re-export a shorter clip.`,
      }
    }
    const bytes = new Uint8Array(await item.file.arrayBuffer())
    if (bytes.byteLength === 0) {
      return { error: `Attached video "${item.name}" is empty.` }
    }
    entries.push({
      kind: "video",
      item,
      mimeType,
      name: item.name,
      source: bytes,
      bytes,
      originalBytes: bytes.byteLength,
      individualMaxBytes: MAX_BOT_VIDEO_BYTES,
      compressed: false,
    })
  }

  const runCompressor: AttachmentCompressor = options?.compressor ?? compressAttachment

  for (const entry of entries) {
    if (entry.bytes.byteLength <= entry.individualMaxBytes) continue

    const outcome = await runCompressor(
      { ...entry.item, mediaType: entry.mimeType },
      entry.source,
      entry.individualMaxBytes,
      entry.kind,
    )
    if (!outcome.ok) {
      return { error: outcome.error }
    }
    if (outcome.bytes.byteLength > entry.individualMaxBytes) {
      const label = entry.kind === "image" ? "Image" : "Video"
      return {
        error: `${label} "${entry.item.name}" is still ${formatAttachmentSize(outcome.bytes.byteLength)} after compression, exceeding the ${formatAttachmentSize(entry.individualMaxBytes)} limit.`,
      }
    }
    applyCompressionOutcome(entry, outcome)
  }

  let totalBytes = totalMediaBytes(entries)
  if (totalBytes > mediaBudgetBytes) {
    const budgetTried = new Set<number>()
    const failed = new Set<number>()
    let lastError: string | null = null

    while (totalBytes > mediaBudgetBytes) {
      const untried = entries
        .map((entry, index) => ({ entry, index }))
        .filter(({ index }) => !budgetTried.has(index) && !failed.has(index))
        .sort((a, b) => b.entry.bytes.byteLength - a.entry.bytes.byteLength)

      const candidate = untried[0]
      if (candidate === undefined) break

      const { entry, index } = candidate
      const otherBytes = totalBytes - entry.bytes.byteLength
      const remainingForEntry = mediaBudgetBytes - otherBytes

      const remainingUntriedBytes = untried.reduce((sum, item) => sum + item.entry.bytes.byteLength, 0)
      const lockedBudget = mediaBudgetBytes - (totalBytes - remainingUntriedBytes)
      const proportionalTarget =
        lockedBudget > 0 && remainingUntriedBytes > 0
          ? Math.max(1, Math.floor((entry.bytes.byteLength * lockedBudget) / remainingUntriedBytes))
          : Math.max(1, Math.floor((entry.bytes.byteLength * mediaBudgetBytes) / totalBytes))

      const rawTarget =
        remainingForEntry > 0 && remainingForEntry >= Math.floor(entry.bytes.byteLength * 0.4)
          ? remainingForEntry
          : proportionalTarget
      const targetBytes = Math.min(entry.individualMaxBytes, rawTarget)

      budgetTried.add(index)
      const outcome = await runCompressor(
        { ...entry.item, mediaType: entry.mimeType },
        entry.source,
        targetBytes,
        entry.kind,
      )

      if (!outcome.ok) {
        failed.add(index)
        lastError = outcome.error
        continue
      }

      if (outcome.bytes.byteLength >= entry.bytes.byteLength || outcome.bytes.byteLength > targetBytes) {
        if (outcome.bytes.byteLength < entry.bytes.byteLength) {
          applyCompressionOutcome(entry, outcome)
          totalBytes = totalMediaBytes(entries)
        }
        failed.add(index)
        lastError = `${entry.kind === "image" ? "Image" : "Video"} "${entry.item.name}" is still ${formatAttachmentSize(outcome.bytes.byteLength)} after compression, exceeding the ${formatAttachmentSize(MAX_BOT_TOTAL_ATTACHMENT_BYTES)} message limit.`
        continue
      }

      applyCompressionOutcome(entry, outcome)
      totalBytes = totalMediaBytes(entries)
    }

    if (totalBytes > mediaBudgetBytes) {
      const squeezable = entries
        .map((entry, index) => ({ entry, index }))
        .filter(({ entry, index }) => !failed.has(index) && mediaBudgetBytes - (totalBytes - entry.bytes.byteLength) > 0)
        .sort((a, b) => b.entry.bytes.byteLength - a.entry.bytes.byteLength)

      for (const { entry, index } of squeezable) {
        if (totalBytes <= mediaBudgetBytes) break
        const targetBytes = Math.min(
          entry.individualMaxBytes,
          mediaBudgetBytes - (totalBytes - entry.bytes.byteLength),
        )
        if (targetBytes <= 0 || targetBytes >= entry.bytes.byteLength) continue

        const outcome = await runCompressor(
          { ...entry.item, mediaType: entry.mimeType },
          entry.source,
          targetBytes,
          entry.kind,
        )
        if (outcome.ok && outcome.bytes.byteLength < entry.bytes.byteLength) {
          applyCompressionOutcome(entry, outcome)
          totalBytes = totalMediaBytes(entries)
        } else {
          failed.add(index)
          if (!outcome.ok) lastError = outcome.error
        }
      }
    }

    if (totalBytes > mediaBudgetBytes) {
      return {
        error:
          lastError ??
          `Attached files exceed the ${formatAttachmentSize(MAX_BOT_TOTAL_ATTACHMENT_BYTES)} message limit (${formatAttachmentSize(totalBytes + documentBytes)}).`,
      }
    }
  }

  const mediaParts: FileUIPart[] = []
  const notices: string[] = []
  const videoMetadataNotes: string[] = []

  for (const entry of entries) {
    mediaParts.push({
      type: "file",
      mediaType: entry.mimeType,
      filename: entry.name,
      url: `data:${entry.mimeType};base64,${bytesToBase64(entry.bytes)}`,
    })

    if (entry.compressed) {
      notices.push(formatCompressionNotice(entry.item.name, entry.originalBytes, entry.bytes.byteLength))
      if (entry.kind === "video") {
        const metaSummary = formatMediaMetadata(entry.metadata)
        if (metaSummary !== null) {
          videoMetadataNotes.push(
            `[Video metadata: ${entry.item.name} (${metaSummary}, original ${formatAttachmentSize(entry.originalBytes)}, attached ${formatAttachmentSize(entry.bytes.byteLength)})]`,
          )
        }
      }
    }
  }

  const fileParts: FileUIPart[] = documentEntries.map((entry) => ({
    type: "file",
    mediaType: entry.mimeType,
    filename: entry.item.name,
    url: `data:${entry.mimeType};base64,${bytesToBase64(entry.bytes)}`,
  }))

  const finalText = [text.trim(), ...videoMetadataNotes].filter((part) => part.length > 0).join("\n\n")

  if (notices.length > 0 && options?.publishNotices !== false) {
    publishAttachmentCompressionNotices(notices)
  }

  return { text: finalText, files: [...mediaParts, ...fileParts], notices }
}
