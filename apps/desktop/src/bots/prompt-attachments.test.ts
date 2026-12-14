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
  type PreparedAttachment,
  type PromptInputAttachmentFile,
} from "@/components/ai-elements/prompt-attachments"
import { PromptInput } from "@/components/ai-elements/prompt-input"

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

function sized(attachment: PromptInputAttachmentFile, size: number): PromptInputAttachmentFile {
  Object.defineProperty(attachment.file, "size", { value: size })
  return { ...attachment, size }
}

function bodyAt(attachments: readonly PreparedAttachment[], index: number): Blob {
  const found = attachments[index]
  if (found === undefined) throw new Error(`no attachment at ${String(index)}`)
  return found.body
}

function kinds(attachments: readonly PreparedAttachment[]) {
  return attachments.map(({ kind, mimeType, name }) => ({ kind, mimeType, name }))
}

function compressedTo(bytes: Uint8Array<ArrayBuffer>, mimeType: string): AttachmentCompressor {
  return (file) =>
    Promise.resolve({
      ok: true,
      compressed: true,
      bytes,
      mimeType,
      name: file.name,
      originalBytes: file.size,
      compressedBytes: bytes.byteLength,
    })
}

describe("prompt-attachments video & compression support", () => {
  beforeEach(() => {
    clearAttachmentCompressionNotices()
  })

  afterEach(() => {
    clearAttachmentCompressionNotices()
    vi.useRealTimers()
  })

  it("hands supported videos over as their original files and supports extension fallback", async () => {
    const mp4 = makeAttachment("demo.mp4", new Uint8Array([0, 0, 0, 24, 102, 116, 121, 112]), "video/mp4", "v1")
    const mov = makeAttachment("capture.mov", new Uint8Array([1, 2, 3, 4]), "application/octet-stream", "v2")

    expect(normalizedVideoMime({ mediaType: "", name: "clip.mkv" })).toBe("video/x-matroska")
    expect(normalizedVideoMime({ mediaType: "application/octet-stream", name: "clip.mov" })).toBe("video/quicktime")
    expect(isVideoAttachment({ mediaType: "video/webm", name: "screen.webm" })).toBe(true)

    const compressor = vi.fn<AttachmentCompressor>()
    const result = await prepareBotMessagePayload("", [mp4, mov], { compressor })

    expect(compressor).not.toHaveBeenCalled()
    if ("error" in result) throw new Error(result.error)
    expect(result.text).toBe("")
    expect(result.notices).toEqual([])
    expect(kinds(result.attachments)).toEqual([
      { kind: "video", mimeType: "video/mp4", name: "demo.mp4" },
      { kind: "video", mimeType: "video/quicktime", name: "capture.mov" },
    ])
    expect(result.attachments[0]?.body).toBe(mp4.file)
    expect(result.attachments[1]?.body).toBe(mov.file)
  })

  it("keeps a 255 MB screen recording and a 24 MB image at full quality without reading or compressing them", async () => {
    const img = sized(makeAttachment("ok.png", new Uint8Array([1]), "image/png", "i1"), 24 * MIB)
    const vid = sized(makeAttachment("Screen Recording.mov", new Uint8Array([1]), "video/quicktime", "v1"), 255 * MIB)
    const reads = [vi.spyOn(img.file, "arrayBuffer"), vi.spyOn(vid.file, "arrayBuffer")]
    const compressor = vi.fn<AttachmentCompressor>()

    const result = await prepareBotMessagePayload("Ready", [img, vid], { compressor })

    expect(compressor).not.toHaveBeenCalled()
    for (const read of reads) expect(read).not.toHaveBeenCalled()
    if ("error" in result) throw new Error(result.error)
    expect(result.notices).toEqual([])
    expect(result.text).toBe("Ready")
    expect(result.attachments.map((attachment) => attachment.body.size)).toEqual([24 * MIB, 255 * MIB])
  })

  it("compresses a 300 MB video under 256 MB, returns notice, and appends concise video metadata context", async () => {
    const oversizedVideo = sized(makeAttachment("clip.mp4", new Uint8Array([1, 2]), "video/mp4", "v1"), 300 * MIB)
    const compressedBytes = new Uint8Array(Math.round(9.4 * MIB))
    compressedBytes.fill(5)

    const compressor = vi.fn<AttachmentCompressor>((file, _bytes, maxBytes, kind) => {
      expect(kind).toBe("video")
      expect(maxBytes).toBe(256 * MIB)
      return Promise.resolve({
        ok: true,
        compressed: true,
        bytes: compressedBytes,
        mimeType: "video/mp4",
        name: file.name,
        originalBytes: file.size,
        compressedBytes: compressedBytes.byteLength,
        metadata: { durationSeconds: 42, width: 1920, height: 1080 },
      })
    })

    const result = await prepareBotMessagePayload("Analyze this bug", [oversizedVideo], { compressor })

    expect(compressor).toHaveBeenCalledTimes(1)
    if ("error" in result) throw new Error(result.error)
    expect(result.notices).toEqual(["Compressed clip.mp4 from 300 MB to 9.4 MB to attach"])
    expect(kinds(result.attachments)).toEqual([{ kind: "video", mimeType: "video/mp4", name: "clip.mp4" }])
    expect(result.attachments[0]?.body.size).toBe(compressedBytes.byteLength)
    expect(result.text).toContain("Analyze this bug")
    expect(result.text).toContain("[Video metadata: clip.mp4 (1920x1080, 0:42, original 300 MB, attached 9.4 MB)]")
  })

  it("reads an oversized video once and hands those same bytes to every compression pass", async () => {
    const source = new Uint8Array(MIB)
    source.fill(4)
    const video = sized(makeAttachment("ScreenRecording.mov", source, "video/quicktime", "v1"), 300 * MIB)
    const image = makeAttachment("shot.png", new Uint8Array(6 * MIB), "image/png", "i1")
    const documents = Array.from({ length: 5 }, (_, index) =>
      sized(makeAttachment(`spec-${String(index)}.pdf`, new Uint8Array([37]), "application/pdf", `d${String(index)}`), 100 * MIB),
    )
    const readVideo = vi.spyOn(video.file, "arrayBuffer")
    const compressor = vi.fn<AttachmentCompressor>((file, bytes, maxBytes) => {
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

    const result = await prepareBotMessagePayload("", [video, image, ...documents], { compressor })

    if ("error" in result) throw new Error(result.error)
    expect(readVideo).toHaveBeenCalledTimes(1)
    const videoCalls = compressor.mock.calls.filter(([file]) => file.name === "ScreenRecording.mov")
    expect(videoCalls.length).toBeGreaterThanOrEqual(2)
    for (const [, bytes] of videoCalls) {
      expect(bytes).toBe(videoCalls[0]?.[1])
      expect(bytes.byteLength).toBe(MIB)
    }
    const total = result.attachments.reduce((sum, attachment) => sum + attachment.body.size, 0)
    expect(total).toBeLessThanOrEqual(512 * MIB)
  })

  it("refuses a video source too large to compress before reading it", async () => {
    const video = sized(makeAttachment("long.mov", new Uint8Array([1]), "video/quicktime", "v1"), 1100 * MIB)
    const readVideo = vi.spyOn(video.file, "arrayBuffer")
    const compressor = vi.fn<AttachmentCompressor>()

    const result = await prepareBotMessagePayload("", [video], { compressor })

    expect(result).toEqual({
      error: 'Video "long.mov" is 1100 MB, too large to compress (limit 1024 MB). Trim or re-export a shorter clip.',
    })
    expect(readVideo).not.toHaveBeenCalled()
    expect(compressor).not.toHaveBeenCalled()
  })

  it("compresses a 30 MB image under 25 MB and returns a transparent notice", async () => {
    const oversizedImage = sized(makeAttachment("shot.png", new Uint8Array([1]), "image/png", "i1"), 30 * MIB)
    const compressedBytes = new Uint8Array(Math.round(3.5 * MIB))
    compressedBytes.fill(3)

    const compressor = vi.fn<AttachmentCompressor>((file, _bytes, maxBytes, kind) => {
      expect(kind).toBe("image")
      expect(maxBytes).toBe(25 * MIB)
      return compressedTo(compressedBytes, "image/jpeg")(file, _bytes, maxBytes, kind)
    })

    const result = await prepareBotMessagePayload("Review screenshot", [oversizedImage], { compressor })

    expect(compressor).toHaveBeenCalledTimes(1)
    if ("error" in result) throw new Error(result.error)
    expect(result.notices).toEqual(["Compressed shot.png from 30.0 MB to 3.5 MB to attach"])
    expect(kinds(result.attachments)).toEqual([{ kind: "image", mimeType: "image/jpeg", name: "shot.png" }])
  })

  it("compresses the largest media item(s) when attachments exceed 512 MB combined", async () => {
    const clips = Array.from({ length: 4 }, (_, index) =>
      sized(makeAttachment(`clip-${String(index)}.mp4`, new Uint8Array([1]), "video/mp4", `v${String(index)}`), 200 * MIB),
    )
    const compressor = vi.fn<AttachmentCompressor>(compressedTo(new Uint8Array(1), "video/mp4"))

    const result = await prepareBotMessagePayload("Compare", clips, { compressor })

    if ("error" in result) throw new Error(result.error)
    expect(compressor).toHaveBeenCalledTimes(2)
    expect(result.notices).toHaveLength(2)
    expect(result.attachments.map((attachment) => attachment.body.size)).toEqual([1, 1, 200 * MIB, 200 * MIB])
  })

  it("rejects empty videos, excess counts, and videos still too large after compression; unsupported media falls through to files", async () => {
    const unsupported = await prepareBotMessagePayload("hi", [
      makeAttachment("old.avi", new Uint8Array([1, 2, 3]), "video/x-msvideo"),
    ])
    if ("error" in unsupported) throw new Error(unsupported.error)
    expect(kinds(unsupported.attachments)).toEqual([{ kind: "file", mimeType: "video/x-msvideo", name: "old.avi" }])
    expect(new Uint8Array(await bodyAt(unsupported.attachments, 0).arrayBuffer())).toEqual(new Uint8Array([1, 2, 3]))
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
      [sized(makeAttachment("big.mp4", new Uint8Array([1]), "video/mp4"), 500 * MIB)],
      {
        compressor: () =>
          Promise.resolve({
            ok: false,
            error: 'Video "big.mp4" is still 300 MB after compression (from 500 MB, 1920x1080, 2:00), exceeding the 256 MB limit.',
            originalBytes: 500 * MIB,
            resultingBytes: 300 * MIB,
          }),
      },
    )
    expect(stillOversized).toEqual({
      error: 'Video "big.mp4" is still 300 MB after compression (from 500 MB, 1920x1080, 2:00), exceeding the 256 MB limit.',
    })
  })

  it("keeps images and videos as media and sends every other file as a file without inline text", async () => {
    const png = makeAttachment("frame.png", new Uint8Array([137, 80, 78, 71]), "image/png", "i1")
    const mp4 = makeAttachment("repro.mp4", new Uint8Array([0, 0, 0, 24]), "video/mp4", "v1")
    const log = makeAttachment("trace.txt", new TextEncoder().encode("error line 1"), "text/plain", "t1")
    const pdf = makeAttachment("doc.pdf", new Uint8Array([37, 80, 68, 70]), "", "f1")

    const result = await prepareBotMessagePayload("Compare these", [png, mp4, log, pdf])
    if ("error" in result) throw new Error(result.error)
    expect(kinds(result.attachments)).toEqual([
      { kind: "image", mimeType: "image/png", name: "frame.png" },
      { kind: "video", mimeType: "video/mp4", name: "repro.mp4" },
      { kind: "file", mimeType: "text/plain", name: "trace.txt" },
      { kind: "file", mimeType: "application/pdf", name: "doc.pdf" },
    ])
    expect(await bodyAt(result.attachments, 2).text()).toBe("error line 1")
    expect(result.text).toBe("Compare these")
    expect(result.text).not.toContain("[Attached file:")
    expect(result.text).not.toContain("error line 1")
    expect(result.text).not.toContain("repro.mp4")
  })

  it("keeps svg and unsupported image or video types out of the vision and video channels", async () => {
    const names = ["a.png", "b.jpg", "c.webp", "d.gif", "e.png", "f.mp4", "g.webm", "h.svg", "i.heic", "j.tiff", "k.avif", "l.avi"]
    const mimes = ["image/png", "image/jpeg", "image/webp", "image/gif", "IMAGE/PNG ", "video/mp4", "video/webm", "image/svg+xml", "image/heic", "image/tiff", "image/avif", "video/x-msvideo"]
    const result = await prepareBotMessagePayload(
      "hi",
      names.map((name, index) => makeAttachment(name, new Uint8Array([1]), mimes[index] ?? "", name)),
    )
    if ("error" in result) throw new Error(result.error)
    const named = (kind: string) => result.attachments.filter((attachment) => attachment.kind === kind).map((attachment) => attachment.name)
    expect(named("image")).toEqual(["a.png", "b.jpg", "c.webp", "d.gif", "e.png"])
    expect(named("video")).toEqual(["f.mp4", "g.webm"])
    expect(named("file")).toEqual(["h.svg", "i.heic", "j.tiff", "k.avif", "l.avi"])
  })

  it.each([
    ["image/svg+xml", "logo.svg"],
    ["", "logo.svg"],
    ["application/octet-stream", "LOGO.SVG"],
  ])("sends an svg with type %j named %s as a file, never as an image", async (mediaType, name) => {
    const markup = "<svg xmlns='http://www.w3.org/2000/svg'/>"
    const svg = makeAttachment(name, new TextEncoder().encode(markup), mediaType, "s1")
    const png = makeAttachment("frame.png", new Uint8Array([137, 80, 78, 71]), "image/png", "i1")

    const result = await prepareBotMessagePayload("look", [png, svg])
    if ("error" in result) throw new Error(result.error)
    expect(kinds(result.attachments)).toEqual([
      { kind: "image", mimeType: "image/png", name: "frame.png" },
      { kind: "file", mimeType: "image/svg+xml", name },
    ])
    expect(await bodyAt(result.attachments, 1).text()).toBe(markup)
  })

  it("enforces per-file, per-message count, and total limits for non-media files", async () => {
    const empty = await prepareBotMessagePayload("hi", [
      makeAttachment("empty.pdf", new Uint8Array([]), "application/pdf"),
    ])
    expect(empty).toEqual({ error: 'Attached file "empty.pdf" is empty.' })

    const oversized = await prepareBotMessagePayload("hi", [
      sized(makeAttachment("big.zip", new Uint8Array([1]), "application/zip"), 100 * MIB + 1),
    ])
    expect(oversized).toEqual({ error: 'File "big.zip" is 100 MB, exceeding the 100 MB per-file limit.' })

    const tooMany = await prepareBotMessagePayload(
      "hi",
      Array.from({ length: 9 }, (_, idx) =>
        makeAttachment(`f-${String(idx)}.txt`, new Uint8Array([65]), "text/plain", `f-${String(idx)}`),
      ),
    )
    expect(tooMany).toEqual({ error: "Attach at most 8 files per message." })

    const overTotal = await prepareBotMessagePayload(
      "hi",
      Array.from({ length: 6 }, (_, idx) =>
        sized(makeAttachment(`${String(idx)}.pdf`, new Uint8Array([1]), "application/pdf", String(idx)), 100 * MIB),
      ),
    )
    expect(overTotal).toEqual({ error: "Attached files exceed the 512 MB message limit (600 MB)." })

    const docPlusMedia = await prepareBotMessagePayload(
      "hi",
      [
        ...Array.from({ length: 5 }, (_, idx) =>
          sized(makeAttachment(`${String(idx)}.pdf`, new Uint8Array([1]), "application/pdf", String(idx)), 100 * MIB),
        ),
        sized(makeAttachment("big.png", new Uint8Array([1]), "image/png", "i1"), 20 * MIB),
      ],
      { compressor: compressedTo(new Uint8Array(4 * MIB), "image/webp") },
    )
    if ("error" in docPlusMedia) throw new Error(docPlusMedia.error)
    expect(docPlusMedia.attachments.map((attachment) => attachment.kind)).toEqual(["image", "file", "file", "file", "file", "file"])
    expect(docPlusMedia.attachments[0]?.mimeType).toBe("image/webp")
    expect(docPlusMedia.notices).toHaveLength(1)
  })

  it("surfaces compression notice inside desktop and mobile PromptInput and auto-dismisses after 5 seconds", async () => {
    vi.useFakeTimers()

    const oversizedImage = sized(makeAttachment("hero.png", new Uint8Array([1]), "image/png", "i1"), 30 * MIB)
    await prepareBotMessagePayload("Look", [oversizedImage], {
      compressor: compressedTo(new Uint8Array(Math.round(3.2 * MIB)), "image/jpeg"),
    })

    const desktopHtml = renderToStaticMarkup(
      createElement(PromptInput, { commands: [], value: "", variant: "pill", onSubmit: () => {}, onValueChange: () => {} }),
    )
    expect(desktopHtml).toContain('data-slot="prompt-input-compression-notice"')
    expect(desktopHtml).toContain("Compressed hero.png from 30.0 MB to 3.2 MB to attach")

    const mobileHtml = renderToStaticMarkup(
      createElement(PromptInput, { commands: [], value: "", variant: "mobile", onSubmit: () => {}, onValueChange: () => {} }),
    )
    expect(mobileHtml).toContain('data-slot="prompt-input-compression-notice"')
    expect(mobileHtml).toContain("Compressed hero.png from 30.0 MB to 3.2 MB to attach")

    vi.advanceTimersByTime(5000)

    const dismissedHtml = renderToStaticMarkup(
      createElement(PromptInput, { commands: [], value: "", variant: "pill", onSubmit: () => {}, onValueChange: () => {} }),
    )
    expect(dismissedHtml).not.toContain('data-slot="prompt-input-compression-notice"')

    dismissAttachmentCompressionNotice()
  })
})
