import { afterEach, describe, expect, it, vi } from "vitest"

import { compressAttachment } from "./media-compress"
import type { PromptInputAttachmentFile } from "./prompt-attachments"

const MIB = 1024 * 1024

function makeAttachment(
  name: string,
  sizeBytes: number,
  mediaType: string,
  fillByte = 7,
): PromptInputAttachmentFile {
  const bytes = new Uint8Array(sizeBytes)
  bytes.fill(fillByte)
  const file = new File([bytes], name, { type: mediaType })
  return {
    id: `att-${name}`,
    name,
    mediaType,
    size: bytes.byteLength,
    url: `blob:http://localhost/${name}`,
    file,
  }
}

describe("compressAttachment", () => {
  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it("returns exact original bytes without invoking compression when already under maxBytes", async () => {
    const attachment = makeAttachment("small.png", 2 * MIB, "image/png", 42)
    const invokeCommand = vi.fn()
    const compressImageClient = vi.fn()
    const extractVideoMetadata = vi.fn()

    const outcome = await compressAttachment(attachment, 8 * MIB, "image", {
      invokeCommand,
      compressImageClient,
      extractVideoMetadata,
    })

    expect(outcome.ok).toBe(true)
    if (!outcome.ok) return
    expect(outcome.compressed).toBe(false)
    expect(outcome.bytes.byteLength).toBe(2 * MIB)
    expect(outcome.bytes[0]).toBe(42)
    expect(outcome.notice).toBeUndefined()
    expect(invokeCommand).not.toHaveBeenCalled()
    expect(compressImageClient).not.toHaveBeenCalled()
    expect(extractVideoMetadata).not.toHaveBeenCalled()
  })

  it("uses native Tauri compress_attachment first and returns metadata + notice", async () => {
    const attachment = makeAttachment("clip.mp4", 50 * MIB, "video/mp4")
    const compressedBytes = new Uint8Array(Math.round(9.4 * MIB))
    compressedBytes.fill(9)

    vi.stubGlobal("window", { __TAURI_INTERNALS__: {} })
    const invokeCommand = vi.fn((command: string, args: Record<string, unknown>) => {
      expect(command).toBe("compress_attachment")
      expect(args.name).toBe("clip.mp4")
      expect(args.mimeType).toBe("video/mp4")
      expect(args.maxBytes).toBe(12 * MIB)
      expect(args.bytes).toBeInstanceOf(Uint8Array)
      return Promise.resolve({
        bytes: compressedBytes,
        mimeType: "video/mp4",
        metadata: { durationSeconds: 45, width: 1920, height: 1080 },
      })
    })

    const outcome = await compressAttachment(attachment, 12 * MIB, "video", { invokeCommand })

    expect(invokeCommand).toHaveBeenCalledTimes(1)
    expect(outcome.ok).toBe(true)
    if (!outcome.ok) return
    expect(outcome.compressed).toBe(true)
    expect(outcome.bytes.byteLength).toBe(compressedBytes.byteLength)
    expect(outcome.metadata).toEqual({ durationSeconds: 45, width: 1920, height: 1080 })
    expect(outcome.notice).toBe("Compressed clip.mp4 from 50.0 MB to 9.4 MB to attach")
  })

  it("falls back cleanly to client-side canvas quality -> scale search when native bridge is unavailable", async () => {
    const attachment = makeAttachment("photo.png", 10 * MIB, "image/png")
    const attempts: Array<{ width: number; height: number; type: string; quality: number }> = []

    const close = vi.fn()
    vi.stubGlobal("window", { __TAURI_INTERNALS__: {} })
    vi.stubGlobal("createImageBitmap", vi.fn(() => Promise.resolve({ width: 2000, height: 1000, close })))

    class FakeOffscreenCanvas {
      width: number
      height: number
      constructor(width: number, height: number) {
        this.width = width
        this.height = height
      }
      getContext() {
        return {
          fillStyle: "",
          fillRect: () => {},
          drawImage: () => {},
        }
      }
      convertToBlob({ type, quality }: { type: string; quality: number }) {
        attempts.push({ width: this.width, height: this.height, type, quality })
        const size = this.width < 2000 && quality <= 0.85 && type === "image/jpeg" ? 5 * MIB : 9 * MIB
        return Promise.resolve(new Blob([new Uint8Array(size)], { type }))
      }
    }
    vi.stubGlobal("OffscreenCanvas", FakeOffscreenCanvas)

    const invokeCommand = vi.fn(() => Promise.reject(new Error("compress_attachment command unavailable")))

    const outcome = await compressAttachment(attachment, 8 * MIB, "image", { invokeCommand })

    expect(invokeCommand).toHaveBeenCalledTimes(1)
    expect(close).toHaveBeenCalledTimes(1)
    expect(outcome.ok).toBe(true)
    if (!outcome.ok) return
    expect(outcome.compressed).toBe(true)
    expect(outcome.mimeType).toBe("image/jpeg")
    expect(outcome.bytes.byteLength).toBe(5 * MIB)
    expect(outcome.metadata).toEqual({ width: 1700, height: 850 })
    expect(outcome.notice).toBe("Compressed photo.png from 10.0 MB to 5.0 MB to attach")

    const firstScaleAttempts = attempts.filter((entry) => entry.width === 2000 && entry.type === "image/jpeg")
    expect(firstScaleAttempts.map((entry) => entry.quality)).toEqual([0.92, 0.85, 0.75, 0.65])
    expect(attempts.some((entry) => entry.width === 1700 && entry.quality === 0.92)).toBe(true)
  })

  it("returns actionable video metadata error when native compression is unavailable or still exceeds maxBytes", async () => {
    const attachment = makeAttachment("demo.mp4", 50 * MIB, "video/mp4")

    const unavailable = await compressAttachment(attachment, 12 * MIB, "video", {
      invokeCommand: null,
      extractVideoMetadata: () => Promise.resolve({ durationSeconds: 83, width: 1920, height: 1080 }),
    })

    expect(unavailable.ok).toBe(false)
    if (unavailable.ok) return
    expect(unavailable.error).toContain("50.0 MB")
    expect(unavailable.error).toContain("1920x1080")
    expect(unavailable.error).toContain("1:23")
    expect(unavailable.error).toContain("12.0 MB")

    const stillTooLarge = await compressAttachment(attachment, 12 * MIB, "video", {
      invokeCommand: () =>
        Promise.resolve({
          bytes: new Uint8Array(15 * MIB),
          mimeType: "video/mp4",
          metadata: { durationSeconds: 83, width: 1920, height: 1080 },
        }),
    })

    expect(stillTooLarge.ok).toBe(false)
    if (stillTooLarge.ok) return
    expect(stillTooLarge.resultingBytes).toBe(15 * MIB)
    expect(stillTooLarge.error).toContain("15.0 MB")
    expect(stillTooLarge.error).toContain("50.0 MB")
    expect(stillTooLarge.error).toContain("12.0 MB")
  })
})
