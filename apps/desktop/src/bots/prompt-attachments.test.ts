import { createElement } from "react"
import { renderToStaticMarkup } from "react-dom/server"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

import {
  clearAttachmentCompressionNotices,
  dismissAttachmentCompressionNotice,
  isVideoAttachment,
  normalizedVideoMime,
  prepareBotMessagePayload,
  type AttachmentCompressor,
  type PromptInputAttachmentFile,
} from "@/components/ai-elements/prompt-attachments"
import { PromptInput } from "@/components/ai-elements/prompt-input"

import { outgoingFrom } from "./chat-model"

const MIB = 1024 * 1024

function makeAttachment(
  name: string,
  bytes: Uint8Array<ArrayBuffer>,
  mediaType: string,
  id = "att-1",
): PromptInputAttachmentFile {
  const file = new File([bytes], name, { type: mediaType })
  return {
    id,
    name,
    mediaType,
    size: bytes.byteLength,
    url: `blob:http://localhost/${id}`,
    file,
  }
}

describe("prompt-attachments video & compression support", () => {
  beforeEach(() => {
    clearAttachmentCompressionNotices()
  })

  afterEach(() => {
    clearAttachmentCompressionNotices()
    vi.useRealTimers()
  })

  it("converts supported video files to FileUIPart without text stubs and supports extension fallback", async () => {
    const mp4Bytes = new Uint8Array([0, 0, 0, 24, 102, 116, 121, 112])
    const movBytes = new Uint8Array([1, 2, 3, 4])

    expect(normalizedVideoMime({ mediaType: "", name: "clip.mkv" })).toBe("video/x-matroska")
    expect(normalizedVideoMime({ mediaType: "application/octet-stream", name: "clip.mov" })).toBe("video/quicktime")
    expect(isVideoAttachment({ mediaType: "video/webm", name: "screen.webm" })).toBe(true)

    const compressor = vi.fn<AttachmentCompressor>()
    const result = await prepareBotMessagePayload(
      "",
      [
        makeAttachment("demo.mp4", mp4Bytes, "video/mp4", "v1"),
        makeAttachment("capture.mov", movBytes, "application/octet-stream", "v2"),
      ],
      { compressor },
    )

    expect(compressor).not.toHaveBeenCalled()
    expect("error" in result).toBe(false)
    if ("error" in result) return
    expect(result.text).toBe("")
    expect(result.notices).toEqual([])
    expect(result.files).toEqual([
      {
        type: "file",
        mediaType: "video/mp4",
        filename: "demo.mp4",
        url: "data:video/mp4;base64,AAAAGGZ0eXA=",
      },
      {
        type: "file",
        mediaType: "video/quicktime",
        filename: "capture.mov",
        url: "data:video/quicktime;base64,AQIDBA==",
      },
    ])
  })

  it("keeps files already under 8 MB / 12 MB untouched without invoking compressor", async () => {
    const img = makeAttachment("ok.png", new Uint8Array(7 * MIB), "image/png", "i1")
    const vid = makeAttachment("ok.mp4", new Uint8Array(4 * MIB), "video/mp4", "v1")
    const compressor = vi.fn<AttachmentCompressor>()

    const result = await prepareBotMessagePayload("Ready", [img, vid], { compressor })

    expect(compressor).not.toHaveBeenCalled()
    expect("error" in result).toBe(false)
    if ("error" in result) return
    expect(result.notices).toEqual([])
    expect(result.text).toBe("Ready")
    expect(result.files).toHaveLength(2)
  })

  it("compresses a 50 MB video under 12 MB, returns notice, and appends concise video metadata context", async () => {
    const oversizedVideo = makeAttachment("clip.mp4", new Uint8Array(50 * MIB), "video/mp4", "v1")
    const compressedBytes = new Uint8Array(Math.round(9.4 * MIB))
    compressedBytes.fill(5)

    const compressor = vi.fn<AttachmentCompressor>((file, _bytes, maxBytes, kind) => {
      expect(kind).toBe("video")
      expect(maxBytes).toBe(12 * MIB)
      return Promise.resolve({
        ok: true,
        compressed: true,
        bytes: compressedBytes,
        mimeType: "video/mp4",
        name: file.name,
        originalBytes: file.size,
        compressedBytes: compressedBytes.byteLength,
        metadata: { durationSeconds: 42, width: 1920, height: 1080 },
        notice: "Compressed clip.mp4 from 50.0 MB to 9.4 MB to attach",
      })
    })

    const result = await prepareBotMessagePayload("Analyze this bug", [oversizedVideo], { compressor })

    expect(compressor).toHaveBeenCalledTimes(1)
    expect("error" in result).toBe(false)
    if ("error" in result) return
    expect(result.notices).toEqual(["Compressed clip.mp4 from 50.0 MB to 9.4 MB to attach"])
    expect(result.files).toHaveLength(1)
    expect(result.files[0]?.mediaType).toBe("video/mp4")
    expect(result.text).toContain("Analyze this bug")
    expect(result.text).toContain("[Video metadata: clip.mp4 (1920x1080, 0:42, original 50.0 MB, attached 9.4 MB)]")
  })

  it("reads an oversized video once and hands those same bytes to every compression pass", async () => {
    const source = new Uint8Array(13 * MIB)
    source.fill(4)
    const video = makeAttachment("ScreenRecording.mov", source, "video/quicktime", "v1")
    const image = makeAttachment("shot.png", new Uint8Array(6 * MIB), "image/png", "i1")
    const readVideo = vi.spyOn(video.file, "arrayBuffer")
    const received: Uint8Array[] = []
    const compressor = vi.fn<AttachmentCompressor>((file, bytes, maxBytes) => {
      received.push(bytes)
      const output = new Uint8Array(file.name === "ScreenRecording.mov" ? Math.min(maxBytes, 10 * MIB) : maxBytes)
      return Promise.resolve({
        ok: true,
        compressed: true,
        bytes: output,
        mimeType: file.name === "ScreenRecording.mov" ? "video/mp4" : "image/webp",
        name: file.name,
        originalBytes: bytes.byteLength,
        compressedBytes: output.byteLength,
      })
    })

    const result = await prepareBotMessagePayload("", [video, image], { compressor })

    expect("error" in result).toBe(false)
    expect(readVideo).toHaveBeenCalledTimes(1)
    const videoCalls = compressor.mock.calls.filter(([file]) => file.name === "ScreenRecording.mov")
    expect(videoCalls.length).toBeGreaterThanOrEqual(2)
    for (const [, bytes] of videoCalls) {
      expect(bytes).toBe(videoCalls[0]?.[1])
      expect(bytes.byteLength).toBe(13 * MIB)
    }
    expect(received.every((bytes) => bytes.byteLength > 0)).toBe(true)
  })

  it("refuses a video source too large to compress before reading it", async () => {
    const video = makeAttachment("long.mov", new Uint8Array([1]), "video/quicktime", "v1")
    Object.defineProperty(video.file, "size", { value: 600 * MIB })
    const readVideo = vi.spyOn(video.file, "arrayBuffer")
    const compressor = vi.fn<AttachmentCompressor>()

    const result = await prepareBotMessagePayload("", [video], { compressor })

    expect(result).toEqual({
      error: 'Video "long.mov" is 600 MB, too large to compress (limit 512 MB). Trim or re-export a shorter clip.',
    })
    expect(readVideo).not.toHaveBeenCalled()
    expect(compressor).not.toHaveBeenCalled()
  })

  it("compresses a 10 MB image under 8 MB and returns a transparent notice", async () => {
    const oversizedImage = makeAttachment("shot.png", new Uint8Array(10 * MIB), "image/png", "i1")
    const compressedBytes = new Uint8Array(Math.round(3.5 * MIB))
    compressedBytes.fill(3)

    const compressor = vi.fn<AttachmentCompressor>((file, _bytes, maxBytes, kind) => {
      expect(kind).toBe("image")
      expect(maxBytes).toBe(8 * MIB)
      return Promise.resolve({
        ok: true,
        compressed: true,
        bytes: compressedBytes,
        mimeType: "image/jpeg",
        name: file.name,
        originalBytes: file.size,
        compressedBytes: compressedBytes.byteLength,
        metadata: { width: 2560, height: 1440 },
        notice: "Compressed shot.png from 10.0 MB to 3.5 MB to attach",
      })
    })

    const result = await prepareBotMessagePayload("Review screenshot", [oversizedImage], { compressor })

    expect(compressor).toHaveBeenCalledTimes(1)
    expect("error" in result).toBe(false)
    if ("error" in result) return
    expect(result.notices).toEqual(["Compressed shot.png from 10.0 MB to 3.5 MB to attach"])
    expect(result.files[0]?.mediaType).toBe("image/jpeg")
  })

  it("compresses the largest media item(s) proportionally when multiple attachments exceed 12 MB combined", async () => {
    const img1 = makeAttachment("a.png", new Uint8Array(6 * MIB), "image/png", "i1")
    const img2 = makeAttachment("b.png", new Uint8Array(6 * MIB), "image/png", "i2")
    const img3 = makeAttachment("c.png", new Uint8Array(6 * MIB), "image/png", "i3")

    const compressor = vi.fn<AttachmentCompressor>((file, _bytes, maxBytes) => {
      const target = Math.min(file.size, maxBytes)
      const bytes = new Uint8Array(target)
      return Promise.resolve({
        ok: true,
        compressed: true,
        bytes,
        mimeType: "image/webp",
        name: file.name,
        originalBytes: file.size,
        compressedBytes: bytes.byteLength,
      })
    })

    const result = await prepareBotMessagePayload("Compare", [img1, img2, img3], { compressor })

    expect("error" in result).toBe(false)
    if ("error" in result) return
    expect(compressor).toHaveBeenCalledTimes(3)
    expect(result.notices).toHaveLength(3)
  })

  it("rejects empty videos, excess counts, and files still exceeding 12 MB after compression; unsupported media falls through to files", async () => {
    const unsupported = await prepareBotMessagePayload("hi", [
      makeAttachment("old.avi", new Uint8Array([1, 2, 3]), "video/x-msvideo"),
    ])
    expect("error" in unsupported).toBe(false)
    if ("error" in unsupported) return
    expect(unsupported.files).toEqual([
      {
        type: "file",
        mediaType: "video/x-msvideo",
        filename: "old.avi",
        url: "data:video/x-msvideo;base64,AQID",
      },
    ])
    expect(unsupported.text).toBe("hi")

    const empty = await prepareBotMessagePayload("hi", [
      makeAttachment("empty.mp4", new Uint8Array([]), "video/mp4"),
    ])
    expect(empty).toEqual({ error: 'Attached video "empty.mp4" is empty.' })

    const tooMany = await prepareBotMessagePayload(
      "hi",
      Array.from({ length: 5 }, (_, idx) =>
        makeAttachment(`clip-${String(idx)}.mp4`, new Uint8Array([1, 2]), "video/mp4", `v-${String(idx)}`),
      ),
    )
    expect(tooMany).toEqual({ error: "Attach at most 4 videos per message." })

    const stillOversized = await prepareBotMessagePayload(
      "hi",
      [makeAttachment("big.mp4", new Uint8Array(50 * MIB), "video/mp4")],
      {
        compressor: () =>
          Promise.resolve({
            ok: false,
            error:
              'Video "big.mp4" is still 14.5 MB after compression (from 50.0 MB, 1920x1080, 2:00), exceeding the 12.0 MB limit.',
            originalBytes: 50 * MIB,
            resultingBytes: Math.round(14.5 * MIB),
          }),
      },
    )
    expect("error" in stillOversized).toBe(true)
    if ("error" in stillOversized) {
      expect(stillOversized.error).toContain("14.5 MB")
      expect(stillOversized.error).toContain("12.0 MB")
    }
  })

  it("keeps images and videos as FileUIParts and sends every other file as a FileUIPart without inline text", async () => {
    const png = makeAttachment("frame.png", new Uint8Array([137, 80, 78, 71]), "image/png", "i1")
    const mp4 = makeAttachment("repro.mp4", new Uint8Array([0, 0, 0, 24]), "video/mp4", "v1")
    const log = makeAttachment("trace.txt", new TextEncoder().encode("error line 1"), "text/plain", "t1")
    const pdf = makeAttachment("doc.pdf", new Uint8Array([37, 80, 68, 70]), "", "f1")

    const result = await prepareBotMessagePayload("Compare these", [png, mp4, log, pdf])
    expect("error" in result).toBe(false)
    if ("error" in result) return
    expect(result.files.map((part) => part.mediaType)).toEqual([
      "image/png",
      "video/mp4",
      "text/plain",
      "application/pdf",
    ])
    expect(result.files[2]?.url).toBe(`data:text/plain;base64,${btoa("error line 1")}`)
    expect(result.files[3]?.filename).toBe("doc.pdf")
    expect(result.text).toBe("Compare these")
    expect(result.text).not.toContain("[Attached file:")
    expect(result.text).not.toContain("error line 1")
    expect(result.text).not.toContain("repro.mp4")
  })

  it.each([
    ["image/svg+xml", "logo.svg"],
    ["", "logo.svg"],
    ["application/octet-stream", "LOGO.SVG"],
  ])("sends an svg with type %j named %s as a file, never as an image", async (mediaType, name) => {
    const svg = makeAttachment(name, new TextEncoder().encode("<svg xmlns='http://www.w3.org/2000/svg'/>"), mediaType, "s1")
    const png = makeAttachment("frame.png", new Uint8Array([137, 80, 78, 71]), "image/png", "i1")

    const result = await prepareBotMessagePayload("look", [png, svg])
    if ("error" in result) throw new Error(result.error)
    expect(result.files.map((part) => part.mediaType)).toEqual(["image/png", "image/svg+xml"])

    const outgoing = outgoingFrom(result.text, result.files)
    expect(outgoing.images.map((input) => input.name)).toEqual(["frame.png"])
    expect(outgoing.videos).toEqual([])
    expect(outgoing.files).toEqual([
      { mimeType: "image/svg+xml", name, dataBase64: btoa("<svg xmlns='http://www.w3.org/2000/svg'/>") },
    ])
  })

  it("enforces per-file, per-message count, and total limits for non-media files", async () => {
    const empty = await prepareBotMessagePayload("hi", [
      makeAttachment("empty.pdf", new Uint8Array([]), "application/pdf"),
    ])
    expect(empty).toEqual({ error: 'Attached file "empty.pdf" is empty.' })

    const oversized = await prepareBotMessagePayload("hi", [
      makeAttachment("big.zip", new Uint8Array(12 * MIB + 1), "application/zip"),
    ])
    expect("error" in oversized).toBe(true)
    if ("error" in oversized) {
      expect(oversized.error).toContain('File "big.zip"')
      expect(oversized.error).toContain("12.0 MB per-file limit")
    }

    const tooMany = await prepareBotMessagePayload(
      "hi",
      Array.from({ length: 9 }, (_, idx) =>
        makeAttachment(`f-${String(idx)}.txt`, new Uint8Array([65]), "text/plain", `f-${String(idx)}`),
      ),
    )
    expect(tooMany).toEqual({ error: "Attach at most 8 files per message." })

    const overTotal = await prepareBotMessagePayload("hi", [
      makeAttachment("a.pdf", new Uint8Array(7 * MIB), "application/pdf", "a"),
      makeAttachment("b.pdf", new Uint8Array(6 * MIB), "application/pdf", "b"),
    ])
    expect("error" in overTotal).toBe(true)
    if ("error" in overTotal) {
      expect(overTotal.error).toContain("exceed the 12.0 MB message limit")
    }

    const docPlusMedia = await prepareBotMessagePayload(
      "hi",
      [
        makeAttachment("a.pdf", new Uint8Array(7 * MIB), "application/pdf", "a"),
        makeAttachment("big.png", new Uint8Array(8 * MIB), "image/png", "i1"),
      ],
      {
        compressor: () =>
          Promise.resolve({
            ok: true,
            compressed: true,
            bytes: new Uint8Array(4 * MIB),
            mimeType: "image/webp",
            name: "big.png",
            originalBytes: 8 * MIB,
            compressedBytes: 4 * MIB,
          }),
      },
    )
    expect("error" in docPlusMedia).toBe(false)
    if ("error" in docPlusMedia) return
    expect(docPlusMedia.files.map((part) => part.mediaType)).toEqual(["image/webp", "application/pdf"])
    expect(docPlusMedia.notices).toHaveLength(1)
  })

  it("surfaces compression notice inside desktop and mobile PromptInput and auto-dismisses after 5 seconds", async () => {
    vi.useFakeTimers()

    const oversizedImage = makeAttachment("hero.png", new Uint8Array(10 * MIB), "image/png", "i1")
    await prepareBotMessagePayload("Look", [oversizedImage], {
      compressor: (file) =>
        Promise.resolve({
          ok: true,
          compressed: true,
          bytes: new Uint8Array(Math.round(3.2 * MIB)),
          mimeType: "image/jpeg",
          name: file.name,
          originalBytes: file.size,
          compressedBytes: Math.round(3.2 * MIB),
        }),
    })

    const desktopHtml = renderToStaticMarkup(
      createElement(PromptInput, { commands: [], value: "", variant: "pill", onSubmit: () => {}, onValueChange: () => {} }),
    )
    expect(desktopHtml).toContain('data-slot="prompt-input-compression-notice"')
    expect(desktopHtml).toContain("Compressed hero.png from 10.0 MB to 3.2 MB to attach")

    const mobileHtml = renderToStaticMarkup(
      createElement(PromptInput, { commands: [], value: "", variant: "mobile", onSubmit: () => {}, onValueChange: () => {} }),
    )
    expect(mobileHtml).toContain('data-slot="prompt-input-compression-notice"')
    expect(mobileHtml).toContain("Compressed hero.png from 10.0 MB to 3.2 MB to attach")

    vi.advanceTimersByTime(5000)

    const dismissedHtml = renderToStaticMarkup(
      createElement(PromptInput, { commands: [], value: "", variant: "pill", onSubmit: () => {}, onValueChange: () => {} }),
    )
    expect(dismissedHtml).not.toContain('data-slot="prompt-input-compression-notice"')

    dismissAttachmentCompressionNotice()
  })
})
