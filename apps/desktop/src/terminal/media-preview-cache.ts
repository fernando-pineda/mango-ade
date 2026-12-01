import { previewFile, readImage, type FilePreview, type PlaceId } from "@/lib/ipc"

import { findLinks, parseFileUri } from "./links"

type MediaKind = "image" | "video"

type MediaInfo = {
  kind: MediaKind
  mimeType: string
}

export type MediaPreview = {
  kind: MediaKind
  url: string
  bytes: number
}

type MediaPreviewCache = {
  getCached: (place: PlaceId, path: string) => MediaPreview | null
  preload: (place: PlaceId, path: string) => Promise<MediaPreview | null>
  load: (place: PlaceId, path: string) => Promise<MediaPreview | null>
  clear: () => void
}

type MediaPreviewDeps = {
  previewFile?: (place: PlaceId, path: string) => Promise<FilePreview>
  readImage?: (place: PlaceId, path: string) => Promise<ArrayBuffer>
  createObjectUrl?: (blob: Blob) => string
  revokeObjectUrl?: (url: string) => void
  now?: () => number
  maxBytes?: number
  maxEntries?: number
  maxFileBytes?: number
  maxConcurrency?: number
  failureCooldownMs?: number
}

type QueueTask = {
  key: string
  run: () => void
}

const DEFAULT_MAX_BYTES = 64 * 1024 * 1024
const DEFAULT_MAX_ENTRIES = 32
const DEFAULT_MAX_FILE_BYTES = 32 * 1024 * 1024
const DEFAULT_MAX_CONCURRENCY = 2
const DEFAULT_FAILURE_COOLDOWN_MS = 3000

const LOCATION_SUFFIX = /(?::\d+){1,2}$/
const FILE_URI_PATTERN = /\bfile:\/\/[^\s<>"'`]+/gi
const TRAILING_PUNCTUATION = /[.,;:!?]+$/
const SVG_TAG = /<svg[\s>]/i

const MEDIA_TYPES: Record<string, MediaInfo> = {
  ".png": { kind: "image", mimeType: "image/png" },
  ".jpg": { kind: "image", mimeType: "image/jpeg" },
  ".jpeg": { kind: "image", mimeType: "image/jpeg" },
  ".webp": { kind: "image", mimeType: "image/webp" },
  ".gif": { kind: "image", mimeType: "image/gif" },
  ".avif": { kind: "image", mimeType: "image/avif" },
  ".svg": { kind: "image", mimeType: "image/svg+xml" },
  ".bmp": { kind: "image", mimeType: "image/bmp" },
  ".mp4": { kind: "video", mimeType: "video/mp4" },
  ".webm": { kind: "video", mimeType: "video/webm" },
  ".mov": { kind: "video", mimeType: "video/quicktime" },
  ".m4v": { kind: "video", mimeType: "video/mp4" },
  ".ogv": { kind: "video", mimeType: "video/ogg" },
}

function stripLocationSuffix(path: string): string {
  return path.replace(LOCATION_SUFFIX, "")
}

function extensionOf(path: string): string {
  const clean = stripLocationSuffix(path)
  const slash = Math.max(clean.lastIndexOf("/"), clean.lastIndexOf("\\"))
  const dot = clean.lastIndexOf(".")
  if (dot <= slash + 1) return ""
  return clean.slice(dot).toLowerCase()
}

export function mediaInfoForPath(path: string): MediaInfo | null {
  if (/^https?:\/\//i.test(path)) return null
  const ext = extensionOf(path)
  if (!ext) return null
  return MEDIA_TYPES[ext] ?? null
}

export function extractMediaTargets(text: string): string[] {
  const found: string[] = []
  const seen = new Set<string>()
  const pushIfMedia = (target: string) => {
    if (mediaInfoForPath(target) === null || seen.has(target)) return
    seen.add(target)
    found.push(target)
  }

  for (const candidate of findLinks(text)) {
    if (candidate.kind === "path") pushIfMedia(candidate.target)
  }
  for (const match of text.matchAll(FILE_URI_PATTERN)) {
    const raw = match[0].replace(TRAILING_PUNCTUATION, "").replace(LOCATION_SUFFIX, "")
    const parsed = parseFileUri(raw)
    if (parsed !== null) pushIfMedia(parsed)
  }
  return found
}

function verifiedKind(preview: FilePreview, ext: string, maxFileBytes: number): MediaKind | null {
  if (preview.size <= 0 || preview.size > maxFileBytes) return null
  if (preview.kind === "image" || preview.kind === "video") return preview.kind
  if (ext === ".svg" && preview.kind === "text" && SVG_TAG.test(preview.text)) return "image"
  return null
}

export function createMediaPreviewCache(deps: MediaPreviewDeps = {}): MediaPreviewCache {
  const fetchPreview = deps.previewFile ?? previewFile
  const fetchBytes = deps.readImage ?? readImage
  const createUrl = deps.createObjectUrl ?? ((blob: Blob) => URL.createObjectURL(blob))
  const revokeUrl =
    deps.revokeObjectUrl ??
    ((url: string) => {
      URL.revokeObjectURL(url)
    })
  const now = deps.now ?? (() => Date.now())
  const maxBytes = deps.maxBytes ?? DEFAULT_MAX_BYTES
  const maxEntries = deps.maxEntries ?? DEFAULT_MAX_ENTRIES
  const maxFileBytes = deps.maxFileBytes ?? DEFAULT_MAX_FILE_BYTES
  const maxConcurrency = Math.max(1, deps.maxConcurrency ?? DEFAULT_MAX_CONCURRENCY)
  const failureCooldownMs = deps.failureCooldownMs ?? DEFAULT_FAILURE_COOLDOWN_MS

  const entries = new Map<string, MediaPreview>()
  const inFlight = new Map<string, Promise<MediaPreview | null>>()
  const failedAt = new Map<string, number>()
  const queue: QueueTask[] = []
  let activeCount = 0
  let totalBytes = 0
  let generation = 0

  const cacheKey = (place: PlaceId, path: string) => `${place}:${stripLocationSuffix(path)}`

  const touch = (key: string, entry: MediaPreview): MediaPreview => {
    entries.delete(key)
    entries.set(key, entry)
    return entry
  }

  const evictIfNeeded = () => {
    for (const [oldestKey, oldest] of entries) {
      if (entries.size <= maxEntries && totalBytes <= maxBytes) break
      entries.delete(oldestKey)
      totalBytes -= oldest.bytes
      revokeUrl(oldest.url)
    }
  }

  const store = (key: string, entry: MediaPreview) => {
    const existing = entries.get(key)
    if (existing) {
      entries.delete(key)
      totalBytes -= existing.bytes
      revokeUrl(existing.url)
    }
    entries.set(key, entry)
    totalBytes += entry.bytes
    evictIfNeeded()
  }

  const pump = () => {
    while (activeCount < maxConcurrency) {
      const next = queue.shift()
      if (!next) break
      activeCount += 1
      next.run()
    }
  }

  const enqueue = (key: string, priority: boolean, work: () => Promise<MediaPreview | null>): Promise<MediaPreview | null> => {
    return new Promise((resolve) => {
      const task: QueueTask = {
        key,
        run: () => {
          work()
            .then(resolve, () => {
              resolve(null)
            })
            .finally(() => {
              activeCount -= 1
              pump()
            })
        },
      }
      if (priority) queue.unshift(task)
      else queue.push(task)
      pump()
    })
  }

  const getCached = (place: PlaceId, path: string): MediaPreview | null => {
    const key = cacheKey(place, path)
    const entry = entries.get(key)
    return entry ? touch(key, entry) : null
  }

  const fetchMedia = async (place: PlaceId, rawPath: string, priority: boolean): Promise<MediaPreview | null> => {
    const cleanPath = stripLocationSuffix(rawPath)
    const info = mediaInfoForPath(cleanPath)
    if (!info) return null

    const key = cacheKey(place, cleanPath)
    const cached = entries.get(key)
    if (cached) return touch(key, cached)

    const running = inFlight.get(key)
    if (running) {
      if (priority) {
        const queuedIndex = queue.findIndex((task) => task.key === key)
        if (queuedIndex > 0) {
          const [task] = queue.splice(queuedIndex, 1)
          if (task) queue.unshift(task)
        }
      }
      return running
    }

    if (!priority) {
      const lastFailed = failedAt.get(key)
      if (lastFailed !== undefined && now() - lastFailed < failureCooldownMs) return null
    }

    const runGeneration = generation
    const ext = extensionOf(cleanPath)

    const promise = enqueue(key, priority, async () => {
      try {
        const preview = await fetchPreview(place, cleanPath)
        const kind = verifiedKind(preview, ext, maxFileBytes)
        if (kind === null || runGeneration !== generation) return null
        const buffer = await fetchBytes(place, cleanPath)
        if (buffer.byteLength <= 0 || buffer.byteLength > maxFileBytes || buffer.byteLength > maxBytes) return null
        const url = createUrl(new Blob([buffer], { type: info.mimeType }))
        if (runGeneration !== generation) {
          revokeUrl(url)
          return null
        }
        failedAt.delete(key)
        const entry: MediaPreview = { kind, url, bytes: buffer.byteLength }
        store(key, entry)
        return entry
      } catch {
        failedAt.set(key, now())
        return null
      }
    }).finally(() => {
      inFlight.delete(key)
    })

    inFlight.set(key, promise)
    return promise
  }

  const clear = () => {
    generation += 1
    queue.length = 0
    for (const entry of entries.values()) revokeUrl(entry.url)
    entries.clear()
    failedAt.clear()
    totalBytes = 0
  }

  return {
    getCached,
    preload: (place, path) => fetchMedia(place, path, false),
    load: (place, path) => fetchMedia(place, path, true),
    clear,
  }
}