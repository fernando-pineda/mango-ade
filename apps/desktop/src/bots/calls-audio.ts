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

let sharedPlayer: HTMLAudioElement | null = null
let activeObjectUrl: string | null = null

function getSharedPlayer(): HTMLAudioElement | null {
  if (typeof window === "undefined" || typeof Audio === "undefined") return null
  if (sharedPlayer === null) {
    sharedPlayer = new Audio()
    sharedPlayer.setAttribute("playsinline", "true")
  }
  return sharedPlayer
}

export function unlockCallAudio() {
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

export function playAudioClip(
  clip: AudioClip,
  options?: { onStart?: () => void; onEnd?: () => void; onError?: (err: string) => void },
): () => void {
  const audio = getSharedPlayer()
  if (audio === null) {
    options?.onEnd?.()
    return () => undefined
  }
  const binary = atob(clip.base64)
  const bytes = new Uint8Array(binary.length)
  for (let i = 0; i < binary.length; i += 1) {
    bytes[i] = binary.charCodeAt(i)
  }
  const blob = new Blob([bytes], { type: clip.mimeType || "audio/mpeg" })
  const url = URL.createObjectURL(blob)
  if (activeObjectUrl !== null) {
    URL.revokeObjectURL(activeObjectUrl)
  }
  activeObjectUrl = url

  let cleaned = false
  const cleanup = () => {
    if (cleaned) return
    cleaned = true
    audio.onended = null
    audio.onerror = null
    audio.pause()
    if (activeObjectUrl === url) {
      URL.revokeObjectURL(url)
      activeObjectUrl = null
    }
  }

  audio.pause()
  audio.muted = false
  audio.src = url
  audio.onended = () => {
    cleanup()
    options?.onEnd?.()
  }
  audio.onerror = () => {
    cleanup()
    options?.onError?.("Could not play synthesized voice audio.")
    options?.onEnd?.()
  }
  options?.onStart?.()
  void audio.play().catch((err: unknown) => {
    cleanup()
    options?.onError?.(err instanceof Error ? err.message : "Audio playback was blocked.")
    options?.onEnd?.()
  })

  return () => {
    cleanup()
  }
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
