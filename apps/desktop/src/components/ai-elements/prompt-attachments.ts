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
  maxBytes: number,
  kind: "image" | "video",
) => Promise<CompressionOutcome>

export type PrepareBotMessageOptions = {
  compressor?: AttachmentCompressor
  publishNotices?: boolean
}

export const COMPRESSION_NOTICE_TIMEOUT_MS = 5000

const MAX_INLINE_TEXT_BYTES = 32_768
const MAX_BOT_IMAGES_PER_MESSAGE = 8
const MAX_BOT_IMAGE_BYTES = 8 * 1024 * 1024
const MAX_BOT_VIDEOS_PER_MESSAGE = 4
const MAX_BOT_VIDEO_BYTES = 12 * 1024 * 1024
const MAX_BOT_TOTAL_ATTACHMENT_BYTES = 12 * 1024 * 1024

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

const TEXT_EXTENSIONS = new Set([
  ".c",
  ".cc",
  ".cfg",
  ".conf",
  ".cpp",
  ".css",
  ".csv",
  ".diff",
  ".env",
  ".go",
  ".h",
  ".html",
  ".ini",
  ".java",
  ".js",
  ".json",
  ".jsx",
  ".log",
  ".md",
  ".mjs",
  ".patch",
  ".py",
  ".rb",
  ".rs",
  ".sh",
  ".sql",
  ".svg",
  ".toml",
  ".ts",
  ".tsx",
  ".txt",
  ".xml",
  ".yaml",
  ".yml",
  ".zsh",
])

export function extractFilePath(file: File): string | undefined {
  if ("path" in file) {
    const candidate = (file as { path?: unknown }).path
    if (typeof candidate === "string" && candidate.length > 0) return candidate
  }
  return undefined
}

export function isReadableTextFile(file: File): boolean {
  if (file.type.startsWith("text/")) return true
  if (file.type === "application/json" || file.type === "application/xml" || file.type === "application/javascript") {
    return true
  }
  const dot = file.name.lastIndexOf(".")
  if (dot < 0) return false
  return TEXT_EXTENSIONS.has(file.name.slice(dot).toLowerCase())
}

function shellQuote(value: string): string {
  if (/^[a-zA-Z0-9._/@:-]+$/.test(value)) return value
  return `'${value.replace(/'/g, "'\\''")}'`
}

export async function formatPromptWithAttachments(
  text: string,
  files: readonly PromptInputAttachmentFile[],
): Promise<string> {
  const trimmed = text.trim()
  if (files.length === 0) return trimmed

  const blocks = await Promise.all(
    files.map(async (item) => {
      const size = formatAttachmentSize(item.size)
      const location = item.path ? `, path: ${item.path}` : ""
      if (isReadableTextFile(item.file) && item.size > 0 && item.size <= MAX_INLINE_TEXT_BYTES) {
        const content = await item.file.text()
        return `[Attached file: ${item.name} (${size}${location})]\n\`\`\`\n${content.trimEnd()}\n\`\`\``
      }
      const typeLabel = item.mediaType.length > 0 ? `${item.mediaType}, ` : ""
      return `[Attached file: ${item.name} (${typeLabel}${size}${location})]`
    }),
  )

  return [trimmed, ...blocks].filter((part) => part.length > 0).join("\n\n")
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

function normalizedImageMime(item: Pick<PromptInputAttachmentFile, "mediaType" | "name">): string | null {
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

export function normalizedVideoMime(item: Pick<PromptInputAttachmentFile, "mediaType" | "name">): string | null {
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

export function isVideoAttachment(item: Pick<PromptInputAttachmentFile, "mediaType" | "name">): boolean {
  return normalizedVideoMime(item) !== null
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
  const otherFiles: PromptInputAttachmentFile[] = []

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
    otherFiles.push(item)
  }

  if (imageItems.length > MAX_BOT_IMAGES_PER_MESSAGE) {
    return { error: `Attach at most ${String(MAX_BOT_IMAGES_PER_MESSAGE)} images per message.` }
  }
  if (videoItems.length > MAX_BOT_VIDEOS_PER_MESSAGE) {
    return { error: `Attach at most ${String(MAX_BOT_VIDEOS_PER_MESSAGE)} videos per message.` }
  }

  const entries: PreparedMediaEntry[] = []

  for (const { item, mimeType } of imageItems) {
    if (!SUPPORTED_BOT_IMAGE_MIMES.has(mimeType)) {
      return { error: `Unsupported image format (${mimeType}). Use PNG, JPEG, WebP, or GIF.` }
    }
    const bytes = new Uint8Array(await item.file.arrayBuffer())
    if (bytes.byteLength === 0) {
      return { error: `Attached image "${item.name}" is empty.` }
    }
    entries.push({
      kind: "image",
      item,
      mimeType,
      name: item.name,
      bytes,
      originalBytes: bytes.byteLength,
      individualMaxBytes: MAX_BOT_IMAGE_BYTES,
      compressed: false,
    })
  }

  for (const { item, mimeType } of videoItems) {
    if (!SUPPORTED_BOT_VIDEO_MIMES.has(mimeType)) {
      return { error: `Unsupported video format (${mimeType}). Use MP4, WebM, MOV, MKV, or OGG.` }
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
  if (totalBytes > MAX_BOT_TOTAL_ATTACHMENT_BYTES) {
    const budgetTried = new Set<number>()
    const failed = new Set<number>()
    let lastError: string | null = null

    while (totalBytes > MAX_BOT_TOTAL_ATTACHMENT_BYTES) {
      const untried = entries
        .map((entry, index) => ({ entry, index }))
        .filter(({ index }) => !budgetTried.has(index) && !failed.has(index))
        .sort((a, b) => b.entry.bytes.byteLength - a.entry.bytes.byteLength)

      const candidate = untried[0]
      if (candidate === undefined) break

      const { entry, index } = candidate
      const otherBytes = totalBytes - entry.bytes.byteLength
      const remainingForEntry = MAX_BOT_TOTAL_ATTACHMENT_BYTES - otherBytes

      const remainingUntriedBytes = untried.reduce((sum, item) => sum + item.entry.bytes.byteLength, 0)
      const lockedBudget = MAX_BOT_TOTAL_ATTACHMENT_BYTES - (totalBytes - remainingUntriedBytes)
      const proportionalTarget =
        lockedBudget > 0 && remainingUntriedBytes > 0
          ? Math.max(1, Math.floor((entry.bytes.byteLength * lockedBudget) / remainingUntriedBytes))
          : Math.max(1, Math.floor((entry.bytes.byteLength * MAX_BOT_TOTAL_ATTACHMENT_BYTES) / totalBytes))

      const rawTarget =
        remainingForEntry > 0 && remainingForEntry >= Math.floor(entry.bytes.byteLength * 0.4)
          ? remainingForEntry
          : proportionalTarget
      const targetBytes = Math.min(entry.individualMaxBytes, rawTarget)

      budgetTried.add(index)
      const outcome = await runCompressor(
        { ...entry.item, mediaType: entry.mimeType },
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

    if (totalBytes > MAX_BOT_TOTAL_ATTACHMENT_BYTES) {
      const squeezable = entries
        .map((entry, index) => ({ entry, index }))
        .filter(({ entry, index }) => !failed.has(index) && MAX_BOT_TOTAL_ATTACHMENT_BYTES - (totalBytes - entry.bytes.byteLength) > 0)
        .sort((a, b) => b.entry.bytes.byteLength - a.entry.bytes.byteLength)

      for (const { entry, index } of squeezable) {
        if (totalBytes <= MAX_BOT_TOTAL_ATTACHMENT_BYTES) break
        const targetBytes = Math.min(
          entry.individualMaxBytes,
          MAX_BOT_TOTAL_ATTACHMENT_BYTES - (totalBytes - entry.bytes.byteLength),
        )
        if (targetBytes <= 0 || targetBytes >= entry.bytes.byteLength) continue

        const outcome = await runCompressor(
          { ...entry.item, mediaType: entry.mimeType },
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

    if (totalBytes > MAX_BOT_TOTAL_ATTACHMENT_BYTES) {
      return {
        error:
          lastError ??
          `Attached files exceed the ${formatAttachmentSize(MAX_BOT_TOTAL_ATTACHMENT_BYTES)} message limit (${formatAttachmentSize(totalBytes)}).`,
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

  const formattedText = await formatPromptWithAttachments(text, otherFiles)
  const finalText = [formattedText, ...videoMetadataNotes].filter((part) => part.length > 0).join("\n\n")

  if (notices.length > 0 && options?.publishNotices !== false) {
    publishAttachmentCompressionNotices(notices)
  }

  return { text: finalText, files: mediaParts, notices }
}
