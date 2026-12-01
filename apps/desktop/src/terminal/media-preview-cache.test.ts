import { describe, expect, it, vi } from "vitest"

import type { FilePreview, PlaceId } from "@/lib/ipc"

import { createMediaPreviewCache, extractMediaTargets, mediaInfoForPath } from "./media-preview-cache"

function deferred<T>() {
  let resolve: (value: T) => void = () => {}
  let reject: (reason?: unknown) => void = () => {}
  const promise = new Promise<T>((done, fail) => {
    resolve = done
    reject = fail
  })
  return { promise, resolve, reject }
}

function makeDeps(overrides: {
  previewFile?: (place: PlaceId, path: string) => Promise<FilePreview>
  readImage?: (place: PlaceId, path: string) => Promise<ArrayBuffer>
  maxBytes?: number
  maxEntries?: number
  maxFileBytes?: number
  maxConcurrency?: number
  failureCooldownMs?: number
} = {}) {
  let nextUrl = 1
  const createdUrls = new Map<string, Blob>()
  const revokedUrls: string[] = []
  let now = 1000

  const previewFile = vi.fn(
    overrides.previewFile ??
      (() => Promise.resolve({ kind: "image", size: 100 } satisfies FilePreview)),
  )
  const readImage = vi.fn(
    overrides.readImage ?? (() => Promise.resolve(new Uint8Array(100).buffer)),
  )

  const cache = createMediaPreviewCache({
    previewFile,
    readImage,
    createObjectUrl: (blob) => {
      const url = `blob:test/${String(nextUrl++)}`
      createdUrls.set(url, blob)
      return url
    },
    revokeObjectUrl: (url) => {
      revokedUrls.push(url)
    },
    now: () => now,
    maxBytes: overrides.maxBytes,
    maxEntries: overrides.maxEntries,
    maxFileBytes: overrides.maxFileBytes,
    maxConcurrency: overrides.maxConcurrency,
    failureCooldownMs: overrides.failureCooldownMs,
  })

  return {
    cache,
    previewFile,
    readImage,
    createdUrls,
    revokedUrls,
    advanceTime: (ms: number) => {
      now += ms
    },
  }
}

describe("mediaInfoForPath and extractMediaTargets", () => {
  it("recognizes image and video extensions case-insensitively and strips :line:col", () => {
    expect(mediaInfoForPath("/tmp/shot.PNG:12:4")).toEqual({ kind: "image", mimeType: "image/png" })
    expect(mediaInfoForPath("/tmp/photo.jpeg")).toEqual({ kind: "image", mimeType: "image/jpeg" })
    expect(mediaInfoForPath("/tmp/anim.webp:5")).toEqual({ kind: "image", mimeType: "image/webp" })
    expect(mediaInfoForPath("/tmp/icon.SVG")).toEqual({ kind: "image", mimeType: "image/svg+xml" })
    expect(mediaInfoForPath("/tmp/clip.mp4:1:1")).toEqual({ kind: "video", mimeType: "video/mp4" })
    expect(mediaInfoForPath("/tmp/clip.WebM")).toEqual({ kind: "video", mimeType: "video/webm" })
    expect(mediaInfoForPath("/tmp/clip.mov")).toEqual({ kind: "video", mimeType: "video/quicktime" })
    expect(mediaInfoForPath("/tmp/clip.m4v")).toEqual({ kind: "video", mimeType: "video/mp4" })
    expect(mediaInfoForPath("/tmp/clip.ogv")).toEqual({ kind: "video", mimeType: "video/ogg" })
  })

  it("rejects non-media files and URLs", () => {
    expect(mediaInfoForPath("/tmp/app.ts")).toBeNull()
    expect(mediaInfoForPath("/tmp/Cargo.toml")).toBeNull()
    expect(mediaInfoForPath("/tmp/folder")).toBeNull()
    expect(mediaInfoForPath("https://example.com/a.png")).toBeNull()
  })

  it("extracts plain media paths and file:// URIs from terminal lines", () => {
    expect(
      extractMediaTargets("Saved ./out/shot.png:10:2 and file:///tmp/demo.mp4 (ignore src/app.ts and https://a.io/b.png)"),
    ).toEqual(["./out/shot.png", "/tmp/demo.mp4"])
  })
})

describe("createMediaPreviewCache", () => {
  it("never calls IPC for non-media paths", async () => {
    const { cache, previewFile, readImage } = makeDeps()
    expect(await cache.preload("local", "/tmp/readme.md")).toBeNull()
    expect(await cache.load("local", "/tmp/main.rs")).toBeNull()
    expect(previewFile).not.toHaveBeenCalled()
    expect(readImage).not.toHaveBeenCalled()
  })

  it("skips files exceeding maxFileBytes or reporting incompatible non-media kinds", async () => {
    const { cache, readImage } = makeDeps({
      maxFileBytes: 1024,
      previewFile: (_place, path) => {
        if (path.endsWith("huge.mp4")) return Promise.resolve({ kind: "video", size: 2048 })
        if (path.endsWith("fake.png")) return Promise.resolve({ kind: "text", text: "not a png", size: 20, truncated: false })
        if (path.endsWith("empty.png")) return Promise.resolve({ kind: "image", size: 0 })
        return Promise.resolve({ kind: "other", size: 100 })
      },
    })

    expect(await cache.preload("local", "/tmp/huge.mp4")).toBeNull()
    expect(await cache.preload("local", "/tmp/fake.png")).toBeNull()
    expect(await cache.preload("local", "/tmp/empty.png")).toBeNull()
    expect(await cache.preload("local", "/tmp/other.mp4")).toBeNull()
    expect(readImage).not.toHaveBeenCalled()
  })

  it("accepts valid SVG files even when previewFile classifies UTF-8 XML as text", async () => {
    const svg = '<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"></svg>'
    const { cache, createdUrls } = makeDeps({
      previewFile: () => Promise.resolve({ kind: "text", text: svg, size: svg.length, truncated: false }),
      readImage: () => Promise.resolve(new TextEncoder().encode(svg).buffer),
    })

    const entry = await cache.preload("local", "/tmp/diagram.svg")
    expect(entry).toMatchObject({ kind: "image", bytes: svg.length })
    expect(entry?.url).toBeDefined()
    expect(createdUrls.get(entry?.url ?? "")?.type).toBe("image/svg+xml")
  })

  it("evicts LRU entries by count and byte budget and revokes Blob URLs", async () => {
    const { cache, revokedUrls } = makeDeps({
      maxEntries: 2,
      maxBytes: 150,
      previewFile: () => Promise.resolve({ kind: "image", size: 60 }),
      readImage: () => Promise.resolve(new Uint8Array(60).buffer),
    })

    const first = await cache.preload("local", "/tmp/1.png")
    const second = await cache.preload("local", "/tmp/2.png")
    expect(first).not.toBeNull()
    expect(second).not.toBeNull()

    expect(cache.getCached("local", "/tmp/1.png")?.url).toBe(first?.url)

    const third = await cache.preload("local", "/tmp/3.png")
    expect(third).not.toBeNull()

    expect(cache.getCached("local", "/tmp/2.png")).toBeNull()
    expect(cache.getCached("local", "/tmp/1.png")?.url).toBe(first?.url)
    expect(cache.getCached("local", "/tmp/3.png")?.url).toBe(third?.url)
    expect(revokedUrls).toEqual([second?.url])

    cache.clear()
    expect(revokedUrls).toEqual([second?.url, first?.url, third?.url])
    expect(cache.getCached("local", "/tmp/1.png")).toBeNull()
  })

  it("deduplicates concurrent requests and caps background preload concurrency", async () => {
    let active = 0
    let maxActive = 0
    const gates = new Map<string, ReturnType<typeof deferred<ArrayBuffer>>>()

    const { cache, previewFile } = makeDeps({
      maxConcurrency: 2,
      previewFile: () => Promise.resolve({ kind: "image", size: 32 }),
      readImage: (_place, path) => {
        active += 1
        maxActive = Math.max(maxActive, active)
        const gate = deferred<ArrayBuffer>()
        gates.set(path, gate)
        return gate.promise.finally(() => {
          active -= 1
        })
      },
    })

    const p1a = cache.preload("host", "/a.png")
    const p1b = cache.preload("host", "/a.png")
    const p2 = cache.preload("host", "/b.png")
    const p3 = cache.preload("host", "/c.png")
    const p4 = cache.load("host", "/d.png")

    await vi.waitFor(() => {
      expect(gates.size).toBe(2)
    })
    expect(previewFile).toHaveBeenCalledTimes(2)
    expect(maxActive).toBe(2)
    expect(gates.has("/a.png")).toBe(true)
    expect(gates.has("/b.png")).toBe(true)

    gates.get("/a.png")?.resolve(new Uint8Array(32).buffer)
    await vi.waitFor(() => {
      expect(gates.has("/d.png")).toBe(true)
    })
    expect(gates.has("/c.png")).toBe(false)

    gates.get("/b.png")?.resolve(new Uint8Array(32).buffer)
    gates.get("/d.png")?.resolve(new Uint8Array(32).buffer)
    await vi.waitFor(() => {
      expect(gates.has("/c.png")).toBe(true)
    })
    gates.get("/c.png")?.resolve(new Uint8Array(32).buffer)

    const [r1a, r1b, r2, r3, r4] = await Promise.all([p1a, p1b, p2, p3, p4])
    expect(r1a).toBe(r1b)
    expect(r2).not.toBeNull()
    expect(r3).not.toBeNull()
    expect(r4).not.toBeNull()
    expect(maxActive).toBe(2)
  })

  it("cools down background preloads after failure while allowing explicit hover loads to retry", async () => {
    let shouldFail = true
    const { cache, previewFile, advanceTime } = makeDeps({
      failureCooldownMs: 3000,
      previewFile: () =>
        shouldFail
          ? Promise.reject(new Error("missing"))
          : Promise.resolve({ kind: "image", size: 40 }),
    })

    expect(await cache.preload("local", "/tmp/late.png")).toBeNull()
    expect(previewFile).toHaveBeenCalledTimes(1)

    expect(await cache.preload("local", "/tmp/late.png")).toBeNull()
    expect(previewFile).toHaveBeenCalledTimes(1)

    shouldFail = false
    const loaded = await cache.load("local", "/tmp/late.png")
    expect(loaded).not.toBeNull()
    expect(previewFile).toHaveBeenCalledTimes(2)

    advanceTime(4000)
    expect(cache.getCached("local", "/tmp/late.png")).toBe(loaded)
  })

  it("revokes Blob URLs created after dispose()", async () => {
    const gate = deferred<ArrayBuffer>()
    const { cache, revokedUrls } = makeDeps({
      previewFile: () => Promise.resolve({ kind: "image", size: 16 }),
      readImage: () => gate.promise,
    })

    const pending = cache.preload("local", "/tmp/in-flight.png")
    await vi.waitFor(() => {
      expect(pending).toBeInstanceOf(Promise)
    })
    cache.clear()
    gate.resolve(new Uint8Array(16).buffer)

    expect(await pending).toBeNull()
    expect(revokedUrls).toEqual(["blob:test/1"])
  })
})
