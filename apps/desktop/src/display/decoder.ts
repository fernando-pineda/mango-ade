import type { RefObject } from "react"

import { formatOf } from "./h264"

export type Phase =
  | { kind: "connecting" }
  | { kind: "live" }
  | { kind: "reconnecting" }
  | { kind: "closed" }
  | { kind: "failed"; message: string }
  | { kind: "unsupported" }

const MAX_DECODE_QUEUE = 75
const FRAME_US = 1_000_000 / 60

export function decoderFor(canvas: RefObject<HTMLCanvasElement | null>, onPhase: (phase: Phase) => void) {
  let decoder: VideoDecoder | null = null
  let context: CanvasRenderingContext2D | null = null
  let sps: string | null = null
  let needKey = true
  let timestamp = 0
  let shown = false
  let latest: VideoFrame | null = null
  let painting = false
  let decodedSinceReset = false

  const paint = () => {
    painting = false
    const frame = latest
    latest = null
    const element = canvas.current
    if (!frame) return
    if (element) {
      if (element.width !== frame.displayWidth) element.width = frame.displayWidth
      if (element.height !== frame.displayHeight) element.height = frame.displayHeight
      context ??= element.getContext("2d", { alpha: false, desynchronized: true })
      context?.drawImage(frame, 0, 0)
      if (context && !shown) {
        shown = true
        onPhase({ kind: "live" })
      }
    }
    frame.close()
  }

  const output = (frame: VideoFrame) => {
    decodedSinceReset = true
    latest?.close()
    latest = frame
    if (!painting) {
      painting = true
      requestAnimationFrame(paint)
    }
  }

  const fail = (error: DOMException) => {
    if (error.name === "NotSupportedError") {
      onPhase({ kind: "unsupported" })
      return
    }
    if (!decodedSinceReset) {
      onPhase({ kind: "failed", message: error.message })
      return
    }
    decoder = null
    sps = null
    needKey = true
    decodedSinceReset = false
  }

  const restart = () => {
    latest?.close()
    latest = null
    if (decoder?.state === "configured") decoder.reset()
    sps = null
    needKey = true
    shown = false
  }

  const decode = (key: boolean, data: Uint8Array) => {
    if (key) {
      const format = formatOf(data)
      if (format !== null && format.sps !== sps) {
        decoder ??= new VideoDecoder({ output, error: fail })
        decoder.configure({ codec: format.codec, optimizeForLatency: true })
        sps = format.sps
      }
      needKey = false
    } else if (needKey || !decoder) {
      return
    } else if (decoder.decodeQueueSize > MAX_DECODE_QUEUE) {
      needKey = true
      return
    }
    if (decoder?.state !== "configured") return
    timestamp += FRAME_US
    decoder.decode(new EncodedVideoChunk({ type: key ? "key" : "delta", timestamp, data }))
  }

  const close = () => {
    latest?.close()
    latest = null
    if (decoder && decoder.state !== "closed") decoder.close()
  }

  return { decode, restart, close }
}
