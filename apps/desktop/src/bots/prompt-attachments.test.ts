import { describe, expect, it } from "vitest"

import {
  isVideoAttachment,
  normalizedVideoMime,
  prepareBotMessagePayload,
  type PromptInputAttachmentFile,
} from "@/components/ai-elements/prompt-attachments"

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

describe("prompt-attachments video support", () => {
  it("converts supported video files to FileUIPart without text stubs and supports extension fallback", async () => {
    const mp4Bytes = new Uint8Array([0, 0, 0, 24, 102, 116, 121, 112])
    const movBytes = new Uint8Array([1, 2, 3, 4])

    expect(normalizedVideoMime({ mediaType: "", name: "clip.mkv" })).toBe("video/x-matroska")
    expect(normalizedVideoMime({ mediaType: "application/octet-stream", name: "clip.mov" })).toBe("video/quicktime")
    expect(isVideoAttachment({ mediaType: "video/webm", name: "screen.webm" })).toBe(true)

    const result = await prepareBotMessagePayload("", [
      makeAttachment("demo.mp4", mp4Bytes, "video/mp4", "v1"),
      makeAttachment("capture.mov", movBytes, "application/octet-stream", "v2"),
    ])

    expect("error" in result).toBe(false)
    if ("error" in result) return
    expect(result.text).toBe("")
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

  it("rejects unsupported video formats, empty videos, excess counts, and size limit violations", async () => {
    const unsupported = await prepareBotMessagePayload("hi", [
      makeAttachment("old.avi", new Uint8Array([1, 2, 3]), "video/x-msvideo"),
    ])
    expect(unsupported).toEqual({
      error: "Unsupported video format (video/x-msvideo). Use MP4, WebM, MOV, MKV, or OGG.",
    })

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

    const oversized = await prepareBotMessagePayload("hi", [
      makeAttachment("big.mp4", new Uint8Array(12 * 1024 * 1024 + 1), "video/mp4"),
    ])
    expect(oversized).toEqual({ error: 'Video "big.mp4" exceeds the 12 MB limit.' })

    const combinedOverflow = await prepareBotMessagePayload("hi", [
      makeAttachment("shot.png", new Uint8Array(7 * 1024 * 1024), "image/png", "i1"),
      makeAttachment("clip.mp4", new Uint8Array(6 * 1024 * 1024), "video/mp4", "v1"),
    ])
    expect(combinedOverflow).toEqual({ error: "Attached files exceed the 12 MB message limit." })
  })

  it("keeps images and videos as FileUIParts while formatting readable text files inline", async () => {
    const png = makeAttachment("frame.png", new Uint8Array([137, 80, 78, 71]), "image/png", "i1")
    const mp4 = makeAttachment("repro.mp4", new Uint8Array([0, 0, 0, 24]), "video/mp4", "v1")
    const log = makeAttachment("trace.txt", new TextEncoder().encode("error line 1"), "text/plain", "t1")

    const result = await prepareBotMessagePayload("Compare these", [png, mp4, log])
    expect("error" in result).toBe(false)
    if ("error" in result) return
    expect(result.files.map((part) => part.mediaType)).toEqual(["image/png", "video/mp4"])
    expect(result.text).toContain("Compare these")
    expect(result.text).toContain("[Attached file: trace.txt")
    expect(result.text).toContain("error line 1")
    expect(result.text).not.toContain("repro.mp4")
  })
})