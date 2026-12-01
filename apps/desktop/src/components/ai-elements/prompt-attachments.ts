import type { FileUIPart } from "ai"

export type PromptInputAttachmentFile = {
  id: string
  name: string
  mediaType: string
  size: number
  url: string
  file: File
  path?: string
}

const MAX_INLINE_TEXT_BYTES = 32_768
const MAX_BOT_IMAGES_PER_MESSAGE = 8
const MAX_BOT_IMAGE_BYTES = 8 * 1024 * 1024
const MAX_BOT_VIDEOS_PER_MESSAGE = 4
const MAX_BOT_VIDEO_BYTES = 12 * 1024 * 1024
const MAX_BOT_TOTAL_ATTACHMENT_BYTES = 12 * 1024 * 1024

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

export function formatAttachmentSize(bytes: number): string {
  if (bytes < 1024) return `${String(bytes)} B`
  const kb = bytes / 1024
  if (kb < 1024) return `${kb.toFixed(kb >= 100 ? 0 : 1)} KB`
  const mb = kb / 1024
  return `${mb.toFixed(mb >= 100 ? 0 : 1)} MB`
}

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

export async function prepareBotMessagePayload(
  text: string,
  files: readonly PromptInputAttachmentFile[],
): Promise<{ text: string; files: FileUIPart[] } | { error: string }> {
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

  let totalBytes = 0
  const mediaParts: FileUIPart[] = []
  for (const { item, mimeType } of imageItems) {
    if (!SUPPORTED_BOT_IMAGE_MIMES.has(mimeType)) {
      return { error: `Unsupported image format (${mimeType}). Use PNG, JPEG, WebP, or GIF.` }
    }
    const bytes = new Uint8Array(await item.file.arrayBuffer())
    if (bytes.byteLength === 0) {
      return { error: `Attached image "${item.name}" is empty.` }
    }
    if (bytes.byteLength > MAX_BOT_IMAGE_BYTES) {
      return { error: `Image "${item.name}" exceeds the 8 MB limit.` }
    }
    totalBytes += bytes.byteLength
    if (totalBytes > MAX_BOT_TOTAL_ATTACHMENT_BYTES) {
      return { error: "Attached files exceed the 12 MB message limit." }
    }
    mediaParts.push({
      type: "file",
      mediaType: mimeType,
      filename: item.name,
      url: `data:${mimeType};base64,${bytesToBase64(bytes)}`,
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
    if (bytes.byteLength > MAX_BOT_VIDEO_BYTES) {
      return { error: `Video "${item.name}" exceeds the 12 MB limit.` }
    }
    totalBytes += bytes.byteLength
    if (totalBytes > MAX_BOT_TOTAL_ATTACHMENT_BYTES) {
      return { error: "Attached files exceed the 12 MB message limit." }
    }
    mediaParts.push({
      type: "file",
      mediaType: mimeType,
      filename: item.name,
      url: `data:${mimeType};base64,${bytesToBase64(bytes)}`,
    })
  }

  const formattedText = await formatPromptWithAttachments(text, otherFiles)
  return { text: formattedText, files: mediaParts }
}