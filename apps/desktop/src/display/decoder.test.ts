import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

import { decoderFor, type Phase } from "./decoder"

const KEY = new Uint8Array([0, 0, 0, 1, 0x67, 0x42, 0x00, 0x1f, 0, 0, 0, 1, 0x65])
const DELTA = new Uint8Array([0, 0, 0, 1, 0x41])

type Frame = { displayWidth: number; displayHeight: number; close: () => void; closed: boolean }

class FakeDecoder {
  static made: FakeDecoder[] = []
  state: "unconfigured" | "configured" | "closed" = "unconfigured"
  decodeQueueSize = 0
  chunks: { type: string }[] = []
  output: (frame: Frame) => void
  error: (error: DOMException) => void

  constructor(init: { output: (frame: Frame) => void; error: (error: DOMException) => void }) {
    this.output = init.output
    this.error = init.error
    FakeDecoder.made.push(this)
  }

  configure() {
    this.state = "configured"
  }

  decode(chunk: { type: string }) {
    this.chunks.push(chunk)
  }

  reset() {
    this.state = "unconfigured"
  }

  close() {
    this.state = "closed"
  }

  fail(name: string) {
    this.state = "closed"
    this.error(new DOMException("decode failed", name))
  }
}

function frame(): Frame {
  const made: Frame = {
    displayWidth: 1280,
    displayHeight: 800,
    closed: false,
    close() {
      made.closed = true
    },
  }
  return made
}

let animationFrames: FrameRequestCallback[] = []

function runAnimationFrames() {
  const pending = animationFrames
  animationFrames = []
  for (const callback of pending) callback(0)
}

function setup() {
  const drawn: Frame[] = []
  const context = { drawImage: (image: Frame) => drawn.push(image) }
  const canvas = { width: 0, height: 0, getContext: vi.fn(() => context) }
  const phases: Phase[] = []
  const decoder = decoderFor({ current: canvas as unknown as HTMLCanvasElement }, (phase) => phases.push(phase))
  const latest = () => {
    const made = FakeDecoder.made.at(-1)
    if (!made) throw new Error("no decoder made")
    return made
  }
  return { decoder, drawn, canvas, phases, latest }
}

describe("decoderFor", () => {
  beforeEach(() => {
    FakeDecoder.made = []
    animationFrames = []
    vi.stubGlobal("VideoDecoder", FakeDecoder)
    vi.stubGlobal(
      "EncodedVideoChunk",
      class {
        type: string
        constructor(init: { type: string }) {
          this.type = init.type
        }
      },
    )
    vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) => animationFrames.push(callback))
  })

  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it("keeps decoding delta frames through a burst instead of freezing until the next key frame", () => {
    const { decoder, latest } = setup()
    decoder.decode(true, KEY)
    latest().decodeQueueSize = 60

    for (let index = 0; index < 59; index++) decoder.decode(false, DELTA)

    expect(latest().chunks).toHaveLength(60)
    expect(latest().chunks.slice(1).every((chunk) => chunk.type === "delta")).toBe(true)
  })

  it("skips to the next key frame only when the decoder falls far behind", () => {
    const { decoder, latest } = setup()
    decoder.decode(true, KEY)
    latest().decodeQueueSize = 76

    decoder.decode(false, DELTA)
    latest().decodeQueueSize = 0
    decoder.decode(false, DELTA)
    decoder.decode(true, KEY)
    decoder.decode(false, DELTA)

    expect(latest().chunks.map((chunk) => chunk.type)).toEqual(["key", "key", "delta"])
  })

  it("paints only the newest decoded frame once per animation frame with a low latency context", () => {
    const { decoder, drawn, canvas, phases, latest } = setup()
    decoder.decode(true, KEY)
    const frames = [frame(), frame(), frame()]

    for (const decoded of frames) latest().output(decoded)
    runAnimationFrames()

    expect(drawn).toEqual([frames[2]])
    expect(frames.every((decoded) => decoded.closed)).toBe(true)
    expect(animationFrames).toHaveLength(0)
    expect(canvas.getContext).toHaveBeenCalledWith("2d", { alpha: false, desynchronized: true })
    expect([canvas.width, canvas.height]).toEqual([1280, 800])
    expect(phases).toEqual([{ kind: "live" }])
  })

  it("drops a frame still waiting to be painted when the stream restarts", () => {
    const { decoder, drawn, phases, latest } = setup()
    decoder.decode(true, KEY)
    const stale = frame()

    latest().output(stale)
    decoder.restart()
    runAnimationFrames()

    expect(drawn).toEqual([])
    expect(stale.closed).toBe(true)
    expect(phases).toEqual([])
  })

  it("recovers from a decode error on the next key frame", () => {
    const { decoder, drawn, phases, latest } = setup()
    decoder.decode(true, KEY)
    latest().output(frame())
    runAnimationFrames()

    latest().fail("EncodingError")
    decoder.decode(false, DELTA)
    decoder.decode(true, KEY)
    decoder.decode(false, DELTA)
    latest().output(frame())
    runAnimationFrames()

    expect(FakeDecoder.made).toHaveLength(2)
    expect(latest().chunks.map((chunk) => chunk.type)).toEqual(["key", "delta"])
    expect(drawn).toHaveLength(2)
    expect(phases).toEqual([{ kind: "live" }])
  })

  it("reports a failure when the decoder errors before showing any frame", () => {
    const { decoder, phases, latest } = setup()
    decoder.decode(true, KEY)

    latest().fail("EncodingError")

    expect(phases).toEqual([{ kind: "failed", message: "decode failed" }])
  })

  it("reports an unsupported codec", () => {
    const { decoder, phases, latest } = setup()
    decoder.decode(true, KEY)

    latest().fail("NotSupportedError")

    expect(phases).toEqual([{ kind: "unsupported" }])
  })
})
