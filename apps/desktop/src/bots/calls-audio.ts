import type { AudioClip } from "./calls-ipc"

export function resolveAudioContextConstructor(): (new () => AudioContext) | undefined {
  if (typeof window === "undefined") return undefined
  const record = window as unknown as {
    AudioContext?: new () => AudioContext
    webkitAudioContext?: new () => AudioContext
  }
  return record.AudioContext ?? record.webkitAudioContext
}

const SILENT_WAV_DATA_URI =
  "data:audio/wav;base64,UklGRigAAABXQVZFZm10IBIAAAABAAEARKwAAIhYAQACABAAAABkYXRhAgAAAAEA"

let sharedAudioContext: AudioContext | null = null
let sharedPlayer: HTMLAudioElement | null = null
let activeStop: (() => void) | null = null

function getSharedAudioContext(): AudioContext | null {
  const AudioCtx = resolveAudioContextConstructor()
  if (AudioCtx === undefined) {
    sharedAudioContext = null
    return null
  }
  if (sharedAudioContext !== null && sharedAudioContext.state !== "closed") {
    if (sharedAudioContext instanceof AudioCtx) {
      return sharedAudioContext
    }
    sharedAudioContext = null
  }
  try {
    sharedAudioContext = new AudioCtx()
    return sharedAudioContext
  } catch {
    return null
  }
}

function getSharedPlayer(): HTMLAudioElement | null {
  if (typeof window === "undefined" || typeof Audio === "undefined") return null
  if (sharedPlayer === null || !(sharedPlayer instanceof Audio)) {
    sharedPlayer = new Audio()
    sharedPlayer.setAttribute("playsinline", "true")
  }
  return sharedPlayer
}

function stopActivePlayback() {
  if (activeStop !== null) {
    const fn = activeStop
    activeStop = null
    fn()
  }
}

export function unlockCallAudio() {
  const ctx = getSharedAudioContext()
  if (ctx !== null && ctx.state === "suspended") {
    void ctx.resume().catch(() => undefined)
  }
  const player = getSharedPlayer()
  if (player === null) return
  if (player.src === "") {
    player.src = SILENT_WAV_DATA_URI
  }
  player.muted = true
  void player
    .play()
    .then(() => {
      player.pause()
      player.muted = false
    })
    .catch(() => {
      player.muted = false
    })
}

export class RingtonePlayer {
  private ctx: AudioContext | null = null
  private timer: number | null = null
  private muted = false

  start() {
    if (this.timer !== null || typeof window === "undefined") return
    const AudioCtx = resolveAudioContextConstructor()
    if (AudioCtx === undefined) return
    try {
      this.ctx = new AudioCtx()
      if (this.ctx.state === "suspended") {
        void this.ctx.resume().catch(() => undefined)
      }
    } catch {
      return
    }
    const pulse = () => {
      if (this.muted || this.ctx === null) return
      if (this.ctx.state === "suspended") {
        void this.ctx.resume().catch(() => undefined)
      }
      const now = this.ctx.currentTime
      const notes = [440, 554.37, 659.25]
      for (let i = 0; i < notes.length; i += 1) {
        const osc = this.ctx.createOscillator()
        const gain = this.ctx.createGain()
        osc.type = "sine"
        osc.frequency.value = notes[i] ?? 440
        const start = now + i * 0.14
        gain.gain.setValueAtTime(0.0001, start)
        gain.gain.exponentialRampToValueAtTime(0.08, start + 0.03)
        gain.gain.exponentialRampToValueAtTime(0.0001, start + 0.28)
        osc.connect(gain)
        gain.connect(this.ctx.destination)
        osc.start(start)
        osc.stop(start + 0.3)
      }
    }
    pulse()
    this.timer = window.setInterval(pulse, 2200)
  }

  setMuted(muted: boolean) {
    this.muted = muted
  }

  stop() {
    if (this.timer !== null && typeof window !== "undefined") {
      window.clearInterval(this.timer)
      this.timer = null
    }
    if (this.ctx !== null) {
      void this.ctx.close().catch(() => undefined)
      this.ctx = null
    }
  }
}

function decodeBase64Buffer(base64: string): ArrayBuffer {
  const binary = atob(base64)
  const buffer = new ArrayBuffer(binary.length)
  const bytes = new Uint8Array(buffer)
  for (let i = 0; i < binary.length; i += 1) {
    bytes[i] = binary.charCodeAt(i)
  }
  return buffer
}

function decodeAudioBuffer(ctx: AudioContext, data: ArrayBuffer): Promise<AudioBuffer> {
  return new Promise<AudioBuffer>((resolve, reject) => {
    let settled = false
    const onResolve = (decoded: AudioBuffer) => {
      if (settled) return
      settled = true
      resolve(decoded)
    }
    const onReject = (reason: unknown) => {
      if (settled) return
      settled = true
      reject(reason instanceof Error ? reason : new Error("Could not decode synthesized voice audio."))
    }
    const result: unknown = ctx.decodeAudioData(data, onResolve, onReject)
    if (
      typeof result === "object" &&
      result !== null &&
      "then" in result &&
      typeof (result as PromiseLike<AudioBuffer>).then === "function"
    ) {
      void (result as PromiseLike<AudioBuffer>).then(onResolve, onReject)
    }
  })
}

export function playAudioClip(
  clip: AudioClip,
  options?: { onStart?: () => void; onEnd?: () => void; onError?: (err: string) => void },
): () => void {
  stopActivePlayback()

  const ctx = getSharedAudioContext()
  if (ctx !== null && typeof ctx.decodeAudioData === "function") {
    let audioBuffer: ArrayBuffer
    try {
      audioBuffer = decodeBase64Buffer(clip.base64)
    } catch {
      options?.onError?.("Invalid synthesized voice audio.")
      return () => undefined
    }

    const state: { stopped: boolean; source: AudioBufferSourceNode | null } = {
      stopped: false,
      source: null,
    }
    const isStopped = (): boolean => state.stopped

    const stop = () => {
      if (state.stopped) return
      state.stopped = true
      if (activeStop === stop) {
        activeStop = null
      }
      if (state.source !== null) {
        const currentSource = state.source
        state.source = null
        currentSource.onended = null
        try {
          currentSource.stop()
        } catch {
          // Ignore already-stopped source errors.
        }
        try {
          currentSource.disconnect()
        } catch {
          // Ignore already-disconnected source errors.
        }
      }
    }

    activeStop = stop

    void (async () => {
      try {
        if (ctx.state === "suspended") {
          await ctx.resume()
        }
        if (isStopped()) return
        const decoded = await decodeAudioBuffer(ctx, audioBuffer.slice(0))
        if (isStopped()) return
        const nextSource = ctx.createBufferSource()
        nextSource.buffer = decoded
        nextSource.connect(ctx.destination)
        state.source = nextSource
        nextSource.onended = () => {
          if (state.stopped) return
          state.stopped = true
          if (activeStop === stop) {
            activeStop = null
          }
          state.source = null
          options?.onEnd?.()
        }
        options?.onStart?.()
        nextSource.start(0)
      } catch (err: unknown) {
        if (isStopped()) return
        stop()
        options?.onError?.(err instanceof Error ? err.message : "Could not play synthesized voice audio.")
      }
    })()

    return stop
  }

  const audio = getSharedPlayer()
  if (audio === null) {
    options?.onError?.("Audio playback is unavailable in this environment.")
    return () => undefined
  }

  let cleaned = false
  const cleanup = () => {
    if (cleaned) return
    cleaned = true
    if (activeStop === cleanup) {
      activeStop = null
    }
    audio.onended = null
    audio.onerror = null
    audio.pause()
  }

  activeStop = cleanup
  const mimeType = clip.mimeType || "audio/mpeg"
  audio.pause()
  audio.muted = false
  audio.src = `data:${mimeType};base64,${clip.base64}`
  audio.onended = () => {
    cleanup()
    options?.onEnd?.()
  }
  audio.onerror = () => {
    cleanup()
    options?.onError?.("Could not play synthesized voice audio.")
  }
  options?.onStart?.()
  void audio.play().catch((err: unknown) => {
    if (cleaned) return
    cleanup()
    options?.onError?.(err instanceof Error ? err.message : "Audio playback was blocked.")
  })

  return cleanup
}

export async function blobToBase64(blob: Blob): Promise<string> {
  const buffer = await blob.arrayBuffer()
  const bytes = new Uint8Array(buffer)
  let binary = ""
  const chunk = 0x8000
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk))
  }
  return btoa(binary)
}

export function preferredRecordingMimeType(): string {
  if (typeof MediaRecorder === "undefined") return "audio/webm"
  const candidates = ["audio/webm;codecs=opus", "audio/webm", "audio/mp4", "audio/ogg;codecs=opus"]
  for (const candidate of candidates) {
    if (MediaRecorder.isTypeSupported(candidate)) return candidate
  }
  return "audio/webm"
}
