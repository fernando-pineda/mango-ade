import workletUrl from "./voice-capture.worklet.ts?worker&url"

export const INPUT_RATE = 16_000
export const OUTPUT_RATE = 24_000
export const CHUNK_SAMPLES = INPUT_RATE / 10

export class Resampler {
  readonly #step: number
  #carry = new Float32Array(0)
  #position = 0

  constructor(from: number, to: number) {
    this.#step = from / to
  }

  push(block: Float32Array): Float32Array {
    const input = new Float32Array(this.#carry.length + block.length)
    input.set(this.#carry)
    input.set(block, this.#carry.length)
    const out: number[] = []
    let position = this.#position
    if (this.#step >= 1) {
      while (position + this.#step <= input.length) {
        const start = Math.floor(position)
        const end = Math.floor(position + this.#step)
        let sum = 0
        for (let index = start; index < end; index += 1) sum += input[index] ?? 0
        out.push(sum / Math.max(1, end - start))
        position += this.#step
      }
    } else {
      while (position + 1 < input.length) {
        const index = Math.floor(position)
        const fraction = position - index
        const a = input[index] ?? 0
        const b = input[index + 1] ?? 0
        out.push(a + (b - a) * fraction)
        position += this.#step
      }
    }
    const kept = Math.min(Math.floor(position), input.length)
    this.#carry = input.slice(kept)
    this.#position = position - kept
    return Float32Array.from(out)
  }
}

export function floatToPcm16(samples: Float32Array): Uint8Array {
  const bytes = new Uint8Array(samples.length * 2)
  const view = new DataView(bytes.buffer)
  samples.forEach((sample, index) => {
    const clamped = Math.max(-1, Math.min(1, sample))
    view.setInt16(index * 2, clamped < 0 ? clamped * 0x8000 : clamped * 0x7fff, true)
  })
  return bytes
}

export function pcm16ToFloat(bytes: Uint8Array): Float32Array<ArrayBuffer> {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  const samples = new Float32Array(Math.floor(bytes.byteLength / 2))
  for (let index = 0; index < samples.length; index += 1) {
    samples[index] = view.getInt16(index * 2, true) / 0x8000
  }
  return samples
}

export function level(samples: Float32Array): number {
  if (samples.length === 0) return 0
  let sum = 0
  for (const sample of samples) sum += sample * sample
  return Math.min(1, Math.sqrt(sum / samples.length) * 4)
}

export function bytesToBase64(bytes: Uint8Array): string {
  let binary = ""
  for (let index = 0; index < bytes.length; index += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(index, index + 0x8000))
  }
  return btoa(binary)
}

export function base64ToBytes(text: string): Uint8Array {
  const binary = atob(text)
  const bytes = new Uint8Array(binary.length)
  for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index)
  return bytes
}

export class Chunker {
  #pending = new Float32Array(0)

  constructor(readonly size: number) {}

  push(samples: Float32Array): Float32Array[] {
    const joined = new Float32Array(this.#pending.length + samples.length)
    joined.set(this.#pending)
    joined.set(samples, this.#pending.length)
    const chunks: Float32Array[] = []
    let start = 0
    while (joined.length - start >= this.size) {
      chunks.push(joined.slice(start, start + this.size))
      start += this.size
    }
    this.#pending = joined.slice(start)
    return chunks
  }
}

export type Capture = { stop: () => void }

export type CaptureOptions = {
  muted: () => boolean
  onChunk: (pcm: Uint8Array) => void
  onLevel: (value: number) => void
}

export async function startCapture({ muted, onChunk, onLevel }: CaptureOptions): Promise<Capture> {
  const stream = await navigator.mediaDevices.getUserMedia({
    audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true, autoGainControl: true },
  })
  const context = new AudioContext()
  const release = () => {
    for (const track of stream.getTracks()) track.stop()
    void context.close()
  }
  try {
    const source = context.createMediaStreamSource(stream)
    const resampler = new Resampler(context.sampleRate, INPUT_RATE)
    const chunker = new Chunker(CHUNK_SAMPLES)
    const take = (block: Float32Array) => {
      for (const chunk of chunker.push(resampler.push(block))) {
        const silent = muted()
        onLevel(silent ? 0 : level(chunk))
        onChunk(floatToPcm16(silent ? new Float32Array(chunk.length) : chunk))
      }
    }
    const node = await captureNode(context, take)
    const sink = context.createGain()
    sink.gain.value = 0
    source.connect(node)
    node.connect(sink)
    sink.connect(context.destination)
    if (context.state === "suspended") await context.resume()
    return {
      stop: () => {
        source.disconnect()
        node.disconnect()
        release()
      },
    }
  } catch (error: unknown) {
    release()
    throw error
  }
}

async function captureNode(context: AudioContext, take: (block: Float32Array) => void): Promise<AudioNode> {
  if (typeof AudioWorkletNode !== "undefined" && "audioWorklet" in context) {
    try {
      await context.audioWorklet.addModule(workletUrl)
      const worklet = new AudioWorkletNode(context, "mango-voice-capture")
      worklet.port.onmessage = (event: MessageEvent<Float32Array>) => {
        take(event.data)
      }
      return worklet
    } catch {
      return scriptNode(context, take)
    }
  }
  return scriptNode(context, take)
}

function scriptNode(context: AudioContext, take: (block: Float32Array) => void): AudioNode {
  // eslint-disable-next-line @typescript-eslint/no-deprecated
  const processor = context.createScriptProcessor(4096, 1, 1)
  // eslint-disable-next-line @typescript-eslint/no-deprecated
  processor.onaudioprocess = (event) => {
    // eslint-disable-next-line @typescript-eslint/no-deprecated
    take(event.inputBuffer.getChannelData(0).slice())
  }
  return processor
}

export class Playback {
  readonly #context: AudioContext
  readonly #gain: GainNode
  readonly #sources = new Set<AudioBufferSourceNode>()
  readonly #onIdle: () => void
  #next = 0

  constructor(onIdle: () => void) {
    this.#context = new AudioContext()
    this.#gain = this.#context.createGain()
    this.#gain.connect(this.#context.destination)
    this.#onIdle = onIdle
    if (this.#context.state === "suspended") void this.#context.resume()
  }

  get speaking(): boolean {
    return this.#sources.size > 0
  }

  play(pcm: Uint8Array): number {
    const samples = pcm16ToFloat(pcm)
    if (samples.length === 0) return 0
    const buffer = this.#context.createBuffer(1, samples.length, OUTPUT_RATE)
    buffer.copyToChannel(samples, 0)
    const source = this.#context.createBufferSource()
    source.buffer = buffer
    source.connect(this.#gain)
    const start = Math.max(this.#context.currentTime + 0.05, this.#next)
    this.#next = start + buffer.duration
    this.#sources.add(source)
    source.onended = () => {
      this.#sources.delete(source)
      if (this.#sources.size === 0) this.#onIdle()
    }
    source.start(start)
    return level(samples)
  }

  interrupt() {
    for (const source of this.#sources) {
      source.onended = null
      source.stop()
    }
    this.#sources.clear()
    this.#next = 0
    this.#onIdle()
  }

  setMuted(muted: boolean) {
    this.#gain.gain.value = muted ? 0 : 1
  }

  close() {
    this.interrupt()
    void this.#context.close()
  }
}
