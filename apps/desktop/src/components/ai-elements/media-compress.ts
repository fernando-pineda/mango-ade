import { invoke } from "@tauri-apps/api/core"

import type { PromptInputAttachmentFile } from "./prompt-attachments"

export type MediaAttachmentKind = "image" | "video"

export type MediaMetadata = {
  durationSeconds?: number
  width?: number
  height?: number
}

export type CompressionSuccess = {
  ok: true
  compressed: boolean
  bytes: Uint8Array
  mimeType: string
  name: string
  originalBytes: number
  compressedBytes: number
  metadata?: MediaMetadata
  notice?: string
}

export type CompressionFailure = {
  ok: false
  error: string
  originalBytes: number
  resultingBytes?: number
  metadata?: MediaMetadata
}

export type CompressionOutcome = CompressionSuccess | CompressionFailure

export type NativeInvokeFn = (
  command: string,
  body: Uint8Array,
  options: { headers: Record<string, string> },
) => Promise<unknown>

export type ClientImageCompressResult = {
  bytes: Uint8Array
  mimeType: string
  width?: number
  height?: number
}

export type CompressAttachmentOptions = {
  invokeCommand?: NativeInvokeFn | null
  compressImageClient?: (
    file: PromptInputAttachmentFile,
    originalBytes: Uint8Array,
    maxBytes: number,
  ) => Promise<ClientImageCompressResult | null>
  extractVideoMetadata?: (file: PromptInputAttachmentFile) => Promise<MediaMetadata | undefined>
}

const IMAGE_QUALITY_STEPS = [0.92, 0.85, 0.75, 0.65] as const
const IMAGE_SCALE_STEPS = [1, 0.85, 0.7, 0.5] as const
const VIDEO_METADATA_TIMEOUT_MS = 2000

export function formatAttachmentSize(bytes: number): string {
  if (bytes < 1024) return `${String(bytes)} B`
  const kb = bytes / 1024
  if (kb < 1024) return `${kb.toFixed(kb >= 100 ? 0 : 1)} KB`
  const mb = kb / 1024
  return `${mb.toFixed(mb >= 100 ? 0 : 1)} MB`
}

export function formatCompressionNotice(name: string, originalBytes: number, compressedBytes: number): string {
  return `Compressed ${name} from ${formatAttachmentSize(originalBytes)} to ${formatAttachmentSize(compressedBytes)} to attach`
}

export function formatDuration(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds <= 0) return ""
  const totalSeconds = Math.round(seconds)
  const hours = Math.floor(totalSeconds / 3600)
  const minutes = Math.floor((totalSeconds % 3600) / 60)
  const secs = totalSeconds % 60
  if (hours > 0) {
    return `${String(hours)}:${String(minutes).padStart(2, "0")}:${String(secs).padStart(2, "0")}`
  }
  return `${String(minutes)}:${String(secs).padStart(2, "0")}`
}

export function formatMediaMetadata(metadata?: MediaMetadata): string | null {
  if (metadata === undefined) return null
  const parts: string[] = []
  if (
    metadata.width !== undefined &&
    metadata.height !== undefined &&
    metadata.width > 0 &&
    metadata.height > 0
  ) {
    parts.push(`${String(Math.round(metadata.width))}x${String(Math.round(metadata.height))}`)
  }
  if (metadata.durationSeconds !== undefined && Number.isFinite(metadata.durationSeconds) && metadata.durationSeconds > 0) {
    const formatted = formatDuration(metadata.durationSeconds)
    if (formatted.length > 0) parts.push(formatted)
  }
  return parts.length > 0 ? parts.join(", ") : null
}

function hasTauriInternals(): boolean {
  if (typeof window === "undefined") return false
  return "__TAURI_INTERNALS__" in window && (window as { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__ != null
}

function asPositiveNumber(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) && value > 0 ? value : undefined
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return typeof value === "object" && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : undefined
}

function parseMetadata(record: Record<string, unknown>): MediaMetadata | undefined {
  const metadata = asRecord(record.metadata)
  const media = asRecord(metadata?.video) ?? asRecord(metadata?.image)
  if (media === undefined) return undefined
  const durationSeconds = asPositiveNumber(media.durationSecs)
  const width = asPositiveNumber(media.width)
  const height = asPositiveNumber(media.height)
  if (durationSeconds === undefined && width === undefined && height === undefined) return undefined
  return {
    ...(durationSeconds !== undefined ? { durationSeconds } : {}),
    ...(width !== undefined ? { width } : {}),
    ...(height !== undefined ? { height } : {}),
  }
}

function mergeMetadata(primary?: MediaMetadata, secondary?: MediaMetadata): MediaMetadata | undefined {
  if (primary === undefined) return secondary
  if (secondary === undefined) return primary
  const durationSeconds = primary.durationSeconds ?? secondary.durationSeconds
  const width = primary.width ?? secondary.width
  const height = primary.height ?? secondary.height
  if (durationSeconds === undefined && width === undefined && height === undefined) return undefined
  return {
    ...(durationSeconds !== undefined ? { durationSeconds } : {}),
    ...(width !== undefined ? { width } : {}),
    ...(height !== undefined ? { height } : {}),
  }
}

type ParsedNativeResponse = {
  bytes: Uint8Array
  mimeType: string
  name: string
  metadata?: MediaMetadata
}

const FRAME_HEADER_LENGTH_BYTES = 4

function decodeCompressionFrame(raw: unknown): { header: Record<string, unknown>; bytes: Uint8Array } | null {
  if (!(raw instanceof ArrayBuffer) || raw.byteLength < FRAME_HEADER_LENGTH_BYTES) return null
  const headerLength = new DataView(raw).getUint32(0)
  const bytesOffset = FRAME_HEADER_LENGTH_BYTES + headerLength
  if (bytesOffset > raw.byteLength) return null
  const parsed: unknown = JSON.parse(new TextDecoder().decode(new Uint8Array(raw, FRAME_HEADER_LENGTH_BYTES, headerLength)))
  const header = asRecord(parsed)
  return header === undefined ? null : { header, bytes: new Uint8Array(raw, bytesOffset) }
}

function parseNativeCompressionResponse(
  raw: unknown,
  fallbackName: string,
  fallbackMimeType: string,
): ParsedNativeResponse | null {
  const frame = decodeCompressionFrame(raw)
  if (frame === null || frame.bytes.byteLength === 0) return null
  const { header, bytes } = frame
  const mimeType = typeof header.mimeType === "string" && header.mimeType.length > 0 ? header.mimeType : fallbackMimeType
  const name = typeof header.name === "string" && header.name.length > 0 ? header.name : fallbackName
  const metadata = parseMetadata(header)
  return {
    bytes,
    mimeType,
    name,
    ...(metadata !== undefined ? { metadata } : {}),
  }
}

type DecodedImage = {
  width: number
  height: number
  draw: (ctx: CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D, width: number, height: number) => void
  close: () => void
}

async function decodeImage(blob: Blob): Promise<DecodedImage | null> {
  if (typeof createImageBitmap === "function") {
    const bitmap = await createImageBitmap(blob).catch(() => null)
    if (bitmap !== null) {
      if (bitmap.width > 0 && bitmap.height > 0) {
        return {
          width: bitmap.width,
          height: bitmap.height,
          draw: (ctx, width, height) => {
            ctx.drawImage(bitmap, 0, 0, width, height)
          },
          close: () => {
            bitmap.close()
          },
        }
      }
      bitmap.close()
    }
  }

  if (typeof Image === "undefined" || typeof URL === "undefined" || typeof URL.createObjectURL !== "function") {
    return null
  }

  const objectUrl = URL.createObjectURL(blob)
  try {
    const image = await new Promise<HTMLImageElement>((resolve, reject) => {
      const element = new Image()
      element.onload = () => {
        resolve(element)
      }
      element.onerror = () => {
        reject(new Error("Image decode failed"))
      }
      element.src = objectUrl
    })
    if (image.naturalWidth <= 0 || image.naturalHeight <= 0) {
      URL.revokeObjectURL(objectUrl)
      return null
    }
    return {
      width: image.naturalWidth,
      height: image.naturalHeight,
      draw: (ctx, width, height) => {
        ctx.drawImage(image, 0, 0, width, height)
      },
      close: () => {
        URL.revokeObjectURL(objectUrl)
      },
    }
  } catch {
    URL.revokeObjectURL(objectUrl)
    return null
  }
}

function candidateImageMimes(sourceMime: string): readonly string[] {
  const normalized = sourceMime.trim().toLowerCase()
  if (normalized === "image/jpeg" || normalized === "image/jpg") {
    return ["image/jpeg", "image/webp"]
  }
  return ["image/webp", "image/jpeg"]
}

async function encodeImageSurface(
  decoded: DecodedImage,
  width: number,
  height: number,
  mimeType: string,
  quality: number,
): Promise<Uint8Array | null> {
  if (typeof OffscreenCanvas !== "undefined") {
    const canvas = new OffscreenCanvas(width, height)
    const ctx = canvas.getContext("2d")
    if (ctx !== null && typeof canvas.convertToBlob === "function") {
      if (mimeType === "image/jpeg") {
        ctx.fillStyle = "#ffffff"
        ctx.fillRect(0, 0, width, height)
      }
      decoded.draw(ctx, width, height)
      const blob = await canvas.convertToBlob({ type: mimeType, quality }).catch(() => null)
      if (blob !== null && blob.size > 0 && blob.type === mimeType) {
        return new Uint8Array(await blob.arrayBuffer())
      }
    }
  }

  if (typeof document === "undefined") return null
  const canvas = document.createElement("canvas")
  canvas.width = width
  canvas.height = height
  const ctx = canvas.getContext("2d")
  if (ctx === null) return null
  if (mimeType === "image/jpeg") {
    ctx.fillStyle = "#ffffff"
    ctx.fillRect(0, 0, width, height)
  }
  decoded.draw(ctx, width, height)

  const blob = await new Promise<Blob | null>((resolve) => {
    canvas.toBlob(resolve, mimeType, quality)
  })
  if (blob === null || blob.size === 0 || blob.type !== mimeType) return null
  return new Uint8Array(await blob.arrayBuffer())
}

async function defaultCompressImageClient(
  file: PromptInputAttachmentFile,
  originalBytes: Uint8Array,
  maxBytes: number,
): Promise<ClientImageCompressResult | null> {
  const sourceBlob = new Blob([Uint8Array.from(originalBytes)], { type: file.mediaType || "image/png" })
  const decoded = await decodeImage(sourceBlob)
  if (decoded === null) return null

  const formats = candidateImageMimes(file.mediaType)
  let best: ClientImageCompressResult | null = null

  try {
    for (const scale of IMAGE_SCALE_STEPS) {
      const targetWidth = Math.max(1, Math.round(decoded.width * scale))
      const targetHeight = Math.max(1, Math.round(decoded.height * scale))
      for (const quality of IMAGE_QUALITY_STEPS) {
        for (const candidateMime of formats) {
          const encoded = await encodeImageSurface(decoded, targetWidth, targetHeight, candidateMime, quality)
          if (encoded === null) continue
          if (best === null || encoded.byteLength < best.bytes.byteLength) {
            best = { bytes: encoded, mimeType: candidateMime, width: targetWidth, height: targetHeight }
          }
          if (encoded.byteLength <= maxBytes) {
            return { bytes: encoded, mimeType: candidateMime, width: targetWidth, height: targetHeight }
          }
        }
      }
    }
    return best
  } finally {
    decoded.close()
  }
}

async function defaultExtractVideoMetadata(file: PromptInputAttachmentFile): Promise<MediaMetadata | undefined> {
  if (typeof document === "undefined" || typeof URL === "undefined" || typeof URL.createObjectURL !== "function") {
    return undefined
  }
  const objectUrl = URL.createObjectURL(file.file)
  const video = document.createElement("video")
  video.preload = "metadata"
  video.muted = true
  video.playsInline = true

  try {
    return await new Promise<MediaMetadata | undefined>((resolve) => {
      let settled = false
      const finish = (metadata?: MediaMetadata) => {
        if (settled) return
        settled = true
        window.clearTimeout(timer)
        video.onloadedmetadata = null
        video.onerror = null
        resolve(metadata)
      }
      const timer = window.setTimeout(() => {
        finish(undefined)
      }, VIDEO_METADATA_TIMEOUT_MS)

      video.onloadedmetadata = () => {
        const durationSeconds = asPositiveNumber(video.duration)
        const width = asPositiveNumber(video.videoWidth)
        const height = asPositiveNumber(video.videoHeight)
        if (durationSeconds === undefined && width === undefined && height === undefined) {
          finish(undefined)
          return
        }
        finish({
          ...(durationSeconds !== undefined ? { durationSeconds } : {}),
          ...(width !== undefined ? { width } : {}),
          ...(height !== undefined ? { height } : {}),
        })
      }
      video.onerror = () => {
        finish(undefined)
      }
      video.src = objectUrl
    })
  } finally {
    URL.revokeObjectURL(objectUrl)
    video.removeAttribute("src")
    video.load()
  }
}

function formatImageTooLargeError(
  name: string,
  originalBytes: number,
  maxBytes: number,
  resultingBytes?: number,
): string {
  const limitLabel = formatAttachmentSize(maxBytes)
  if (resultingBytes !== undefined) {
    return `Image "${name}" is still ${formatAttachmentSize(resultingBytes)} after compression (from ${formatAttachmentSize(originalBytes)}), exceeding the ${limitLabel} limit. Resize or export a smaller image.`
  }
  return `Image "${name}" is ${formatAttachmentSize(originalBytes)}, which exceeds the ${limitLabel} limit and could not be compressed automatically. Resize or export a smaller image.`
}

function formatVideoTooLargeError(
  name: string,
  originalBytes: number,
  maxBytes: number,
  resultingBytes?: number,
  metadata?: MediaMetadata,
  nativeError?: string,
): string {
  const limitLabel = formatAttachmentSize(maxBytes)
  const metaText = formatMediaMetadata(metadata)
  const metaSuffix = metaText === null ? "" : `, ${metaText}`
  if (resultingBytes !== undefined) {
    return `Video "${name}" is still ${formatAttachmentSize(resultingBytes)} after compression (from ${formatAttachmentSize(originalBytes)}${metaSuffix}), exceeding the ${limitLabel} limit. Trim or re-export a shorter or lower-resolution clip.`
  }
  const actualDetails = metaText === null ? formatAttachmentSize(originalBytes) : `${formatAttachmentSize(originalBytes)} (${metaText})`
  if (nativeError !== undefined) {
    return `Video "${name}" is ${actualDetails}, which exceeds the ${limitLabel} limit and could not be compressed (${nativeError}). Trim or re-export a shorter or lower-resolution clip.`
  }
  return `Video "${name}" is ${actualDetails}, which exceeds the ${limitLabel} limit. Automatic video compression is unavailable on this platform; trim or re-export a shorter or lower-resolution clip.`
}

export async function compressAttachment(
  file: PromptInputAttachmentFile,
  originalBytes: Uint8Array,
  maxBytes: number,
  kind: MediaAttachmentKind,
  options?: CompressAttachmentOptions,
): Promise<CompressionOutcome> {
  if (originalBytes.byteLength <= maxBytes) {
    return {
      ok: true,
      compressed: false,
      bytes: originalBytes,
      mimeType: file.mediaType,
      name: file.name,
      originalBytes: originalBytes.byteLength,
      compressedBytes: originalBytes.byteLength,
    }
  }

  let nativeAttemptedResultBytes: number | undefined
  let nativeMetadata: MediaMetadata | undefined
  let nativeError: string | undefined

  const invokeCommand =
    options?.invokeCommand !== undefined
      ? options.invokeCommand
      : hasTauriInternals()
        ? ((command, body, invokeOptions) => invoke(command, body, invokeOptions)) satisfies NativeInvokeFn
        : null

  if (invokeCommand !== null) {
    const parsed = await invokeCommand("compress_attachment", originalBytes, {
      headers: {
        "mango-name": encodeURIComponent(file.name),
        "mango-mime-type": file.mediaType,
        "mango-max-bytes": String(maxBytes),
      },
    })
      .then((raw) => {
        const response = parseNativeCompressionResponse(raw, file.name, file.mediaType)
        if (response === null) throw new Error("the compression result was malformed")
        return response
      })
      .catch((error: unknown) => {
        nativeError = error instanceof Error ? error.message : String(error)
        return null
      })
    if (parsed !== null) {
      nativeMetadata = parsed.metadata
      if (parsed.bytes.byteLength <= maxBytes) {
        return {
          ok: true,
          compressed: true,
          bytes: parsed.bytes,
          mimeType: parsed.mimeType,
          name: parsed.name,
          originalBytes: originalBytes.byteLength,
          compressedBytes: parsed.bytes.byteLength,
          ...(parsed.metadata !== undefined ? { metadata: parsed.metadata } : {}),
          notice: formatCompressionNotice(file.name, originalBytes.byteLength, parsed.bytes.byteLength),
        }
      }
      nativeAttemptedResultBytes = parsed.bytes.byteLength
    }
  }

  if (kind === "image") {
    const clientCompress = options?.compressImageClient ?? defaultCompressImageClient
    const clientResult = await clientCompress(file, originalBytes, maxBytes)
    if (clientResult !== null && clientResult.bytes.byteLength <= maxBytes) {
      const metadata: MediaMetadata | undefined =
        clientResult.width !== undefined && clientResult.height !== undefined
          ? { width: clientResult.width, height: clientResult.height }
          : nativeMetadata
      return {
        ok: true,
        compressed: true,
        bytes: clientResult.bytes,
        mimeType: clientResult.mimeType,
        name: file.name,
        originalBytes: originalBytes.byteLength,
        compressedBytes: clientResult.bytes.byteLength,
        ...(metadata !== undefined ? { metadata } : {}),
        notice: formatCompressionNotice(file.name, originalBytes.byteLength, clientResult.bytes.byteLength),
      }
    }

    const bestResultBytes =
      clientResult !== null && (nativeAttemptedResultBytes === undefined || clientResult.bytes.byteLength < nativeAttemptedResultBytes)
        ? clientResult.bytes.byteLength
        : nativeAttemptedResultBytes
    const metadata: MediaMetadata | undefined =
      clientResult !== null && clientResult.width !== undefined && clientResult.height !== undefined
        ? { width: clientResult.width, height: clientResult.height }
        : nativeMetadata

    return {
      ok: false,
      error: formatImageTooLargeError(file.name, originalBytes.byteLength, maxBytes, bestResultBytes),
      originalBytes: originalBytes.byteLength,
      ...(bestResultBytes !== undefined ? { resultingBytes: bestResultBytes } : {}),
      ...(metadata !== undefined ? { metadata } : {}),
    }
  }

  const extractMeta = options?.extractVideoMetadata ?? defaultExtractVideoMetadata
  const clientMetadata = await extractMeta(file).catch(() => undefined)
  const mergedMetadata = mergeMetadata(nativeMetadata, clientMetadata)
  return {
    ok: false,
    error: formatVideoTooLargeError(
      file.name,
      originalBytes.byteLength,
      maxBytes,
      nativeAttemptedResultBytes,
      mergedMetadata,
      nativeError,
    ),
    originalBytes: originalBytes.byteLength,
    ...(nativeAttemptedResultBytes !== undefined ? { resultingBytes: nativeAttemptedResultBytes } : {}),
    ...(mergedMetadata !== undefined ? { metadata: mergedMetadata } : {}),
  }
}
