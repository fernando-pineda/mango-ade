import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

vi.mock("@/lib/ipc", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/ipc")>()),
  isDisplayActive: vi.fn(),
  watchDisplay: vi.fn(),
  unwatchDisplay: vi.fn(),
  resizeDisplay: vi.fn(),
  controlDisplay: vi.fn(),
  sendDisplayInputs: vi.fn(),
}))

import {
  DISPLAY_DELTA,
  DISPLAY_ENDED,
  DISPLAY_FAILED,
  DISPLAY_KEY,
  DISPLAY_LIVE,
  DISPLAY_LOST,
  DISPLAY_PAGE,
  controlDisplay,
  isDisplayActive,
  resizeDisplay,
  sendDisplayInputs,
  unwatchDisplay,
  watchDisplay,
  type DisplayTarget,
} from "@/lib/ipc"

import { PREVIEW_POLL_MS, previewDisplay } from "./browser-preview"

const target: DisplayTarget = { kind: "bot", place: "local", bot: 3 }

type OnFrame = (tag: number, bytes: Uint8Array) => void

function frames(): OnFrame {
  const call = vi.mocked(watchDisplay).mock.calls.at(-1)
  if (!call) throw new Error("watchDisplay was not called")
  return call[3]
}

function pageBytes(title: string, url: string): Uint8Array {
  const encoder = new TextEncoder()
  const name = encoder.encode(title)
  const address = encoder.encode(url)
  const bytes = new Uint8Array(4 + name.length + 1 + address.length)
  new DataView(bytes.buffer).setUint32(0, name.length, false)
  bytes.set(name, 4)
  bytes[4 + name.length] = 1
  bytes.set(address, 5 + name.length)
  return bytes
}

async function settle() {
  await vi.advanceTimersByTimeAsync(0)
}

function setup() {
  const decoder = { decode: vi.fn(), restart: vi.fn() }
  const handlers = { onPage: vi.fn(), onEnd: vi.fn() }
  const stop = previewDisplay(target, decoder, handlers)
  return { decoder, handlers, stop }
}

describe("previewDisplay", () => {
  beforeEach(() => {
    vi.useFakeTimers()
    vi.mocked(watchDisplay).mockResolvedValue(11)
    vi.mocked(unwatchDisplay).mockResolvedValue()
  })

  afterEach(() => {
    vi.useRealTimers()
    vi.resetAllMocks()
  })

  it("stays static and never watches while the agent browser is off", async () => {
    vi.mocked(isDisplayActive).mockResolvedValue(false)

    const { stop } = setup()
    await settle()
    await vi.advanceTimersByTimeAsync(PREVIEW_POLL_MS * 3)

    expect(isDisplayActive).toHaveBeenCalledTimes(4)
    expect(isDisplayActive).toHaveBeenCalledWith(target)
    expect(watchDisplay).not.toHaveBeenCalled()
    stop()
  })

  it("starts a read-only watch as soon as the agent browser turns on", async () => {
    vi.mocked(isDisplayActive).mockResolvedValue(false)
    const { decoder, handlers, stop } = setup()
    await settle()
    expect(watchDisplay).not.toHaveBeenCalled()

    vi.mocked(isDisplayActive).mockResolvedValue(true)
    await vi.advanceTimersByTimeAsync(PREVIEW_POLL_MS)

    expect(watchDisplay).toHaveBeenCalledTimes(1)
    expect(vi.mocked(watchDisplay).mock.calls[0]?.slice(0, 3)).toEqual([target, false, null])
    const onFrame = frames()
    onFrame(DISPLAY_LIVE, new Uint8Array())
    onFrame(DISPLAY_KEY, new Uint8Array([1]))
    onFrame(DISPLAY_DELTA, new Uint8Array([2]))
    onFrame(DISPLAY_PAGE, pageBytes("Example", "https://example.com/"))
    expect(decoder.restart).toHaveBeenCalledTimes(1)
    expect(decoder.decode).toHaveBeenNthCalledWith(1, true, new Uint8Array([1]))
    expect(decoder.decode).toHaveBeenNthCalledWith(2, false, new Uint8Array([2]))
    expect(handlers.onPage).toHaveBeenCalledWith({ title: "Example", url: "https://example.com/" })
    expect(resizeDisplay).not.toHaveBeenCalled()
    expect(controlDisplay).not.toHaveBeenCalled()
    expect(sendDisplayInputs).not.toHaveBeenCalled()
    stop()
  })

  it.each([
    ["ended", DISPLAY_ENDED],
    ["failed", DISPLAY_FAILED],
    ["lost", DISPLAY_LOST],
  ])("unwatches and resumes polling when the display is %s", async (_name, tag) => {
    vi.mocked(isDisplayActive).mockResolvedValue(true)
    const { handlers, stop } = setup()
    await settle()

    frames()(tag, new Uint8Array())

    expect(unwatchDisplay).toHaveBeenCalledWith(11)
    expect(handlers.onEnd).toHaveBeenCalledTimes(1)
    vi.mocked(isDisplayActive).mockResolvedValue(false)
    await vi.advanceTimersByTimeAsync(PREVIEW_POLL_MS)
    expect(isDisplayActive).toHaveBeenCalledTimes(2)
    expect(watchDisplay).toHaveBeenCalledTimes(1)
    stop()
  })

  it("unwatches when stopped and stops polling", async () => {
    vi.mocked(isDisplayActive).mockResolvedValue(true)
    const { handlers, stop } = setup()
    await settle()

    stop()

    expect(unwatchDisplay).toHaveBeenCalledWith(11)
    expect(handlers.onEnd).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(PREVIEW_POLL_MS * 3)
    expect(isDisplayActive).toHaveBeenCalledTimes(1)
  })

  it("does not watch when stopped while the check is still pending", async () => {
    let answer: (active: boolean) => void = () => {}
    vi.mocked(isDisplayActive).mockReturnValue(new Promise((resolve) => (answer = resolve)))
    const { stop } = setup()

    stop()
    answer(true)
    await settle()

    expect(watchDisplay).not.toHaveBeenCalled()
  })

  it("unwatches a viewer that arrives after the display already ended", async () => {
    let started: (viewer: number) => void = () => {}
    vi.mocked(isDisplayActive).mockResolvedValue(true)
    vi.mocked(watchDisplay).mockReturnValue(new Promise((resolve) => (started = resolve)))
    setup()
    await settle()

    frames()(DISPLAY_ENDED, new Uint8Array())
    started(21)
    await settle()

    expect(unwatchDisplay).toHaveBeenCalledWith(21)
  })

  it("returns to the static miniature when the check fails and tries again later", async () => {
    vi.mocked(isDisplayActive).mockRejectedValueOnce(new Error("offline")).mockResolvedValue(false)
    vi.spyOn(console, "error").mockImplementation(() => {})
    const { handlers, stop } = setup()
    await settle()

    expect(handlers.onEnd).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(PREVIEW_POLL_MS)
    expect(isDisplayActive).toHaveBeenCalledTimes(2)
    stop()
  })
})
