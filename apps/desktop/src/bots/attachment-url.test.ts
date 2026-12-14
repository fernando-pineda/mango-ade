import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

const mocks = vi.hoisted(() => ({ downloadAttachment: vi.fn() }))

vi.mock("./attachment-transfer", () => ({ downloadAttachment: mocks.downloadAttachment }))

import { acquireAttachmentUrl, heldAttachmentUrls, releaseAttachmentUrl, webUrl } from "./attachment-url"

describe("attachment object URLs", () => {
  const created: Blob[] = []
  const revoked: string[] = []

  beforeEach(() => {
    vi.clearAllMocks()
    created.length = 0
    revoked.length = 0
    vi.spyOn(URL, "createObjectURL").mockImplementation((blob) => {
      if (blob instanceof Blob) created.push(blob)
      return `blob:mango/${String(created.length)}`
    })
    vi.spyOn(URL, "revokeObjectURL").mockImplementation((url) => {
      revoked.push(url)
    })
    mocks.downloadAttachment.mockImplementation(() => Promise.resolve(new Blob(["<svg/>"], { type: "image/svg+xml" })))
  })

  afterEach(() => {
    vi.restoreAllMocks()
  })

  it("fetches each attachment once per place, bot and id and revokes it after the last user lets go", async () => {
    const first = await acquireAttachmentUrl("host", 1, "shot.svg")
    const second = await acquireAttachmentUrl("host", 1, "shot.svg")
    expect(first).toBe("blob:mango/1")
    expect(second).toBe(first)
    expect(mocks.downloadAttachment).toHaveBeenCalledTimes(1)
    expect(mocks.downloadAttachment).toHaveBeenCalledWith("host", 1, "shot.svg", expect.any(AbortSignal))
    expect(created[0]?.type).toBe("image/svg+xml")
    expect(await created[0]?.text()).toBe("<svg/>")

    await acquireAttachmentUrl("host", 2, "shot.svg")
    expect(mocks.downloadAttachment).toHaveBeenCalledTimes(2)

    releaseAttachmentUrl("host", 1, "shot.svg")
    await Promise.resolve()
    expect(revoked).toEqual([])
    releaseAttachmentUrl("host", 1, "shot.svg")
    releaseAttachmentUrl("host", 2, "shot.svg")
    await vi.waitFor(() => {
      expect(revoked.sort()).toEqual(["blob:mango/1", "blob:mango/2"])
    })
    expect(heldAttachmentUrls()).toBe(0)
  })

  it("stops a download nobody is waiting for anymore", async () => {
    mocks.downloadAttachment.mockImplementationOnce(
      (_place: string, _bot: number, _id: string, signal: AbortSignal) =>
        new Promise((_resolve, reject) => {
          signal.addEventListener("abort", () => {
            reject(new DOMException("aborted", "AbortError"))
          })
        }),
    )
    const pending = acquireAttachmentUrl("host", 1, "big.mov")
    releaseAttachmentUrl("host", 1, "big.mov")
    await expect(pending).rejects.toBeInstanceOf(DOMException)
    expect(heldAttachmentUrls()).toBe(0)
  })

  it("forgets a failed fetch so the next view retries", async () => {
    mocks.downloadAttachment.mockRejectedValueOnce("gone")
    await expect(acquireAttachmentUrl("host", 1, "lost.png")).rejects.toBe("gone")
    await Promise.resolve()
    expect(heldAttachmentUrls()).toBe(0)
  })

  it("loads only http and https URLs directly", () => {
    expect(webUrl("https://example.com/a.png")).toBe("https://example.com/a.png")
    expect(webUrl("http://example.com/a.svg")).toBe("http://example.com/a.svg")
    expect(webUrl("file:///etc/passwd")).toBeNull()
    expect(webUrl("javascript:alert(1)")).toBeNull()
  })
})
