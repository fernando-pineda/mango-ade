import { afterEach, describe, expect, it, vi } from "vitest"

import { compressAttachment, type NativeInvokeFn } from "./media-compress"
import type { PromptInputAttachmentFile } from "./prompt-attachments"

const KIB = 1024
const MIB = 1024 * KIB

function nativeFrame(header: Record<string, unknown>, bytes: Uint8Array): ArrayBuffer {
  const json = new TextEncoder().encode(JSON.stringify(header))
  const frame = new Uint8Array(4 + json.byteLength + bytes.byteLength)
  new DataView(frame.buffer).setUint32(0, json.byteLength)
  frame.set(json, 4)
  frame.set(bytes, 4 + json.byteLength)
  return frame.buffer
}

async function bytesOf(attachment: PromptInputAttachmentFile): Promise<Uint8Array> {
  return new Uint8Array(await attachment.file.arrayBuffer())
}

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

    const outcome = await compressAttachment(attachment, await bytesOf(attachment), 8 * MIB, "image", {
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

  it("sends the source bytes as a raw IPC body with metadata headers and decodes the framed reply", async () => {
    const attachment = makeAttachment("Screen Recording 2026-12-10 at 9.41.mov", 50 * KIB, "video/quicktime")
    const source = await bytesOf(attachment)
    const readFile = vi.spyOn(attachment.file, "arrayBuffer")
    const compressedBytes = new Uint8Array(9 * KIB)
    compressedBytes.fill(9)

    const invokeCommand = vi.fn<NativeInvokeFn>((command, body, options) => {
      expect(command).toBe("compress_attachment")
      expect(body).toBe(source)
      expect(options.headers).toEqual({
        "mango-name": "Screen%20Recording%202026-12-10%20at%209.41.mov",
        "mango-mime-type": "video/quicktime",
        "mango-max-bytes": String(12 * KIB),
      })
      return Promise.resolve(
        nativeFrame(
          {
            name: "Screen Recording 2026-12-10 at 9.41.mp4",
            mimeType: "video/mp4",
            originalBytes: 50 * KIB,
            compressedBytes: compressedBytes.byteLength,
            compressed: true,
            metadata: {
              summary: "Video: 590x1280, 45.0s, compressed 0.0 MB -> 0.0 MB",
              video: {
                durationSecs: 45,
                width: 590,
                height: 1280,
                codec: "h264",
                fps: 30,
                hasAudio: true,
                sizeBytes: compressedBytes.byteLength,
              },
            },
          },
          compressedBytes,
        ),
      )
    })

    const outcome = await compressAttachment(attachment, source, 12 * KIB, "video", { invokeCommand })

    expect(invokeCommand).toHaveBeenCalledTimes(1)
    expect(readFile).not.toHaveBeenCalled()
    expect(outcome.ok).toBe(true)
    if (!outcome.ok) return
    expect(outcome.compressed).toBe(true)
    expect(outcome.name).toBe("Screen Recording 2026-12-10 at 9.41.mp4")
    expect(outcome.mimeType).toBe("video/mp4")
    expect(outcome.bytes).toEqual(compressedBytes)
    expect(outcome.metadata).toEqual({ durationSeconds: 45, width: 590, height: 1280 })
    expect(outcome.notice).toBe("Compressed Screen Recording 2026-12-10 at 9.41.mov from 50.0 KB to 9.0 KB to attach")
  })

  it("routes through the Tauri bridge by default when it is present", async () => {
    const attachment = makeAttachment("clip.mp4", 20 * KIB, "video/mp4")
    const source = await bytesOf(attachment)
    const bridgeInvoke = vi.fn<NativeInvokeFn>(() =>
      Promise.resolve(nativeFrame({ name: "clip.mp4", mimeType: "video/mp4" }, new Uint8Array(KIB))),
    )
    vi.stubGlobal("window", { __TAURI_INTERNALS__: { invoke: bridgeInvoke } })

    const outcome = await compressAttachment(attachment, source, 12 * KIB, "video")

    expect(outcome.ok).toBe(true)
    expect(bridgeInvoke).toHaveBeenCalledTimes(1)
    const [command, body, options] = bridgeInvoke.mock.calls[0] ?? []
    expect(command).toBe("compress_attachment")
    expect(body).toBe(source)
    expect(options).toEqual({
      headers: { "mango-name": "clip.mp4", "mango-mime-type": "video/mp4", "mango-max-bytes": String(12 * KIB) },
    })
  })

  it.each([
    ["a reply shorter than its length prefix", new ArrayBuffer(2)],
    ["a header length past the end", nativeFrame({ name: "x" }, new Uint8Array(0)).slice(0, 6)],
    ["an empty payload", nativeFrame({ name: "clip.mp4", mimeType: "video/mp4" }, new Uint8Array(0))],
    ["a JSON reply instead of a frame", { bytes: [1, 2, 3] }],
  ])("reports %s as a malformed compression result", async (_label, reply) => {
    const attachment = makeAttachment("clip.mp4", 20 * KIB, "video/mp4")

    const outcome = await compressAttachment(attachment, await bytesOf(attachment), 12 * KIB, "video", {
      invokeCommand: () => Promise.resolve(reply),
      extractVideoMetadata: () => Promise.resolve(undefined),
    })

    expect(outcome.ok).toBe(false)
    if (outcome.ok) return
    expect(outcome.error).toContain("could not be compressed (the compression result was malformed)")
  })

  it("explains why on-device compression failed instead of claiming it is unavailable", async () => {
    const attachment = makeAttachment("long.mov", 30 * KIB, "video/quicktime")

    const outcome = await compressAttachment(attachment, await bytesOf(attachment), 12 * KIB, "video", {
      // eslint-disable-next-line @typescript-eslint/prefer-promise-reject-errors -- Tauri rejects commands with the error string
      invokeCommand: () => Promise.reject("the video is still 14000 bytes after compression (limit 12288 bytes)"),
      extractVideoMetadata: () => Promise.resolve({ durationSeconds: 900, width: 1178, height: 2556 }),
    })

    expect(outcome.ok).toBe(false)
    if (outcome.ok) return
    expect(outcome.error).toBe(
      'Video "long.mov" is 30.0 KB (1178x2556, 15:00), which exceeds the 12.0 KB limit and could not be compressed (the video is still 14000 bytes after compression (limit 12288 bytes)). Trim or re-export a shorter or lower-resolution clip.',
    )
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

    const outcome = await compressAttachment(attachment, await bytesOf(attachment), 8 * MIB, "image", { invokeCommand })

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

    const source = await bytesOf(attachment)
    const unavailable = await compressAttachment(attachment, source, 12 * MIB, "video", {
      invokeCommand: null,
      extractVideoMetadata: () => Promise.resolve({ durationSeconds: 83, width: 1920, height: 1080 }),
    })

    expect(unavailable.ok).toBe(false)
    if (unavailable.ok) return
    expect(unavailable.error).toContain("50.0 MB")
    expect(unavailable.error).toContain("1920x1080")
    expect(unavailable.error).toContain("1:23")
    expect(unavailable.error).toContain("12.0 MB")
    expect(unavailable.error).toContain("unavailable on this platform")

    const stillTooLarge = await compressAttachment(attachment, source, 12 * MIB, "video", {
      invokeCommand: () =>
        Promise.resolve(
          nativeFrame(
            { mimeType: "video/mp4", metadata: { video: { durationSecs: 83, width: 1920, height: 1080 } } },
            new Uint8Array(15 * MIB),
          ),
        ),
    })

    expect(stillTooLarge.ok).toBe(false)
    if (stillTooLarge.ok) return
    expect(stillTooLarge.resultingBytes).toBe(15 * MIB)
    expect(stillTooLarge.error).toContain("15.0 MB")
    expect(stillTooLarge.error).toContain("50.0 MB")
    expect(stillTooLarge.error).toContain("12.0 MB")
    expect(stillTooLarge.error).toContain("1920x1080")
  })
})
