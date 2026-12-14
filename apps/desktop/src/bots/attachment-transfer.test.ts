import { beforeEach, describe, expect, it, vi } from "vitest"

const mocks = vi.hoisted(() => ({ botBeginUpload: vi.fn(), botUploadChunk: vi.fn(), botAttachmentRange: vi.fn(), botDiscardUploads: vi.fn() }))

vi.mock("./ipc", () => mocks)

import { downloadAttachment, TRANSFER_CHUNK_BYTES, uploadAttachments, uploadingNotice } from "./attachment-transfer"

function frame(header: Record<string, unknown>, bytes: Uint8Array): ArrayBuffer {
  const encoded = new TextEncoder().encode(JSON.stringify(header))
  const buffer = new ArrayBuffer(4 + encoded.byteLength + bytes.byteLength)
  new DataView(buffer).setUint32(0, encoded.byteLength)
  new Uint8Array(buffer, 4).set(encoded)
  new Uint8Array(buffer, 4 + encoded.byteLength).set(bytes)
  return buffer
}

function pattern(length: number): Uint8Array<ArrayBuffer> {
  const bytes = new Uint8Array(length)
  for (let index = 0; index < length; index += 1) bytes[index] = index % 251
  return bytes
}

function same(left: Uint8Array, right: Uint8Array): boolean {
  if (left.byteLength !== right.byteLength) return false
  for (let index = 0; index < left.byteLength; index += 1) if (left[index] !== right[index]) return false
  return true
}

describe("chunked attachment transfer", () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  it("uploads a video larger than a frame budget in 4 MB raw chunks and returns staged inputs by kind", async () => {
    const video = pattern(2 * TRANSFER_CHUNK_BYTES + 3)
    const sent: Array<[number, Uint8Array]> = []
    mocks.botBeginUpload.mockImplementation((_place: string, _bot: number, kind: string) => Promise.resolve(`up-${kind}`))
    mocks.botUploadChunk.mockImplementation((_place: string, _bot: number, _upload: string, offset: number, chunk: Uint8Array) => {
      sent.push([offset, chunk])
      return Promise.resolve()
    })

    const staged = await uploadAttachments("host", 7, [
      { kind: "video", mimeType: "video/quicktime", name: "Screen Recording.mov", body: new Blob([video]) },
      { kind: "file", mimeType: "text/plain", name: "notes.txt", body: new Blob(["hi"]) },
    ])

    expect(mocks.botBeginUpload.mock.calls).toEqual([
      ["host", 7, "video", video.byteLength],
      ["host", 7, "file", 2],
    ])
    expect(sent.map(([offset, chunk]) => [offset, chunk.byteLength])).toEqual([
      [0, TRANSFER_CHUNK_BYTES],
      [TRANSFER_CHUNK_BYTES, TRANSFER_CHUNK_BYTES],
      [2 * TRANSFER_CHUNK_BYTES, 3],
      [0, 2],
    ])
    const joined = new Uint8Array(video.byteLength)
    for (const [offset, chunk] of sent.slice(0, 3)) joined.set(chunk, offset)
    expect(same(joined, video)).toBe(true)
    expect(staged).toEqual([
      { kind: "video", input: { mimeType: "video/quicktime", name: "Screen Recording.mov", upload: "up-video", size: video.byteLength } },
      { kind: "file", input: { mimeType: "text/plain", name: "notes.txt", upload: "up-file", size: 2 } },
    ])
  })

  it("discards what was already staged when a later upload fails", async () => {
    mocks.botBeginUpload.mockResolvedValueOnce("up-1").mockRejectedValueOnce(new Error("too many attachments are uploading"))
    mocks.botUploadChunk.mockResolvedValue(undefined)
    mocks.botDiscardUploads.mockResolvedValue(undefined)
    await expect(
      uploadAttachments("host", 7, [
        { kind: "image", mimeType: "image/png", name: "a.png", body: new Blob(["a"]) },
        { kind: "file", mimeType: "text/plain", name: "b.txt", body: new Blob(["b"]) },
      ]),
    ).rejects.toThrow("too many attachments are uploading")
    expect(mocks.botDiscardUploads).toHaveBeenCalledWith("host", 7, ["up-1"])
  })

  it("stops downloading once aborted", async () => {
    const controller = new AbortController()
    mocks.botAttachmentRange.mockImplementation(() => {
      controller.abort()
      return Promise.resolve(frame({ mimeType: "video/mp4", size: 2 * TRANSFER_CHUNK_BYTES }, new Uint8Array(TRANSFER_CHUNK_BYTES)))
    })
    await expect(downloadAttachment("host", 7, "1-0-clip.mp4", controller.signal)).rejects.toBeInstanceOf(DOMException)
    expect(mocks.botAttachmentRange).toHaveBeenCalledTimes(1)
  })

  it("downloads an attachment larger than one frame by ranges and rebuilds the original bytes", async () => {
    const video = pattern(9 * 1024 * 1024)
    mocks.botAttachmentRange.mockImplementation((_place: string, _bot: number, _id: string, offset: number, length: number) =>
      Promise.resolve(frame({ mimeType: "video/mp4", size: video.byteLength }, video.subarray(offset, offset + length))),
    )

    const blob = await downloadAttachment("host", 7, "1-0-clip.mp4")

    expect(mocks.botAttachmentRange.mock.calls.map((call: unknown[]) => call[3])).toEqual([0, TRANSFER_CHUNK_BYTES, 2 * TRANSFER_CHUNK_BYTES])
    expect(blob.type).toBe("video/mp4")
    expect(same(new Uint8Array(await blob.arrayBuffer()), video)).toBe(true)
  })

  it("names what is uploading and its total size", () => {
    const video = { kind: "video" as const, mimeType: "video/quicktime", name: "Screen Recording.mov", body: new Blob([new Uint8Array(3 * 1024 * 1024)]) }
    const notes = { kind: "file" as const, mimeType: "text/plain", name: "notes.txt", body: new Blob([new Uint8Array(1024 * 1024)]) }
    expect(uploadingNotice([])).toBeNull()
    expect(uploadingNotice([video])).toBe("Uploading Screen Recording.mov (3.0 MB)")
    expect(uploadingNotice([video, notes])).toBe("Uploading 2 attachments (4.0 MB)")
  })

  it("refuses a malformed or truncated range reply", async () => {
    mocks.botAttachmentRange.mockResolvedValueOnce(new ArrayBuffer(2))
    await expect(downloadAttachment("host", 7, "a.png")).rejects.toThrow("the attachment download was malformed")

    mocks.botAttachmentRange.mockResolvedValueOnce(frame({ mimeType: "image/png", size: 10 }, new Uint8Array()))
    await expect(downloadAttachment("host", 7, "a.png")).rejects.toThrow("the attachment download stopped early")
  })
})
