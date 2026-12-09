import type { RefObject } from "react"

import { formatOf } from "./h264"

export type Phase =
  | { kind: "connecting" }
  | { kind: "live" }
  | { kind: "reconnecting" }
  | { kind: "closed" }
  | { kind: "failed"; message: string }
  | { kind: "unsupported" }

const MAX_DECODE_QUEUE = 2
const FRAME_US = 1_000_000 / 30

export function decoderFor(canvas: RefObject<HTMLCanvasElement | null>, onPhase: (phase: Phase) => void) {
  let decoder: VideoDecoder | null = null
  let sps: string | null = null
  let needKey = true
  let timestamp = 0
  let shown = false

  const draw = (frame: VideoFrame) => {
    const element = canvas.current
    const context = element?.getContext("2d")
    if (element && context) {
      if (element.width !== frame.displayWidth) element.width = frame.displayWidth
      if (element.height !== frame.displayHeight) element.height = frame.displayHeight
      context.drawImage(frame, 0, 0)
      if (!shown) {
        shown = true
        onPhase({ kind: "live" })
      }
    }
    frame.close()
  }

  const fail = (error: DOMException) => {
    onPhase(error.name === "NotSupportedError" ? { kind: "unsupported" } : { kind: "failed", message: error.message })
  }

  const restart = () => {
    if (decoder?.state === "configured") decoder.reset()
    sps = null
    needKey = true
    shown = false
  }

  const decode = (key: boolean, data: Uint8Array) => {
    if (key) {
      const format = formatOf(data)
      if (format !== null && format.sps !== sps) {
        decoder ??= new VideoDecoder({ output: draw, error: fail })
        decoder.configure({ codec: format.codec, optimizeForLatency: true })
        sps = format.sps
      }
      needKey = false
    } else if (needKey || !decoder || decoder.decodeQueueSize > MAX_DECODE_QUEUE) {
      needKey = true
      return
    }
    if (decoder?.state !== "configured") return
    timestamp += FRAME_US
    decoder.decode(new EncodedVideoChunk({ type: key ? "key" : "delta", timestamp, data }))
  }

  const close = () => {
    if (decoder && decoder.state !== "closed") decoder.close()
  }

  return { decode, restart, close }
}
