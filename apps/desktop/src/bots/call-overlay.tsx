import { useCallback, useEffect, useRef, useState } from "react"

import { MicIcon } from "@/components/animate-ui/icons/mic"
import { SendIcon } from "@/components/animate-ui/icons/send"
import { MicOffIcon, PhoneIcon, PhoneOffIcon, Volume2Icon } from "./call-icons"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { cn } from "@/lib/utils"

import { BotAvatar } from "./bot-avatar"
import { blobToBase64, preferredRecordingMimeType, resolveAudioContextConstructor, RingtonePlayer } from "./calls-audio"
import type { CallSnapshot } from "./calls-ipc"
import {
  acceptIncomingCall,
  callStore,
  hangupActiveCall,
  rejectIncomingCall,
  setCallAudioLevel,
  setCallAutoVad,
  setCallError,
  setCallMuted,
  setRingtoneMuted,
  stopCurrentSpeech,
  submitCallAudioTurn,
  submitCallTextTurn,
  type CallLivePhase,
} from "./calls-store"

const VAD_SPEECH_THRESHOLD = 0.055
const VAD_BARGE_IN_THRESHOLD = 0.095
const VAD_SILENCE_MS = 1250
const MIN_UTTERANCE_MS = 350

function formatDuration(seconds: number): string {
  const clamped = Math.max(0, Math.floor(seconds))
  const mins = Math.floor(clamped / 60)
  const secs = clamped % 60
  return `${String(mins).padStart(2, "0")}:${String(secs).padStart(2, "0")}`
}

function useCallTimer(active: boolean, startedAtMs: number | null): string {
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    if (!active || startedAtMs === null) return
    const interval = window.setInterval(() => {
      setNow(Date.now())
    }, 1000)
    return () => {
      window.clearInterval(interval)
    }
  }, [active, startedAtMs])
  if (!active || startedAtMs === null) return "00:00"
  return formatDuration((now - startedAtMs) / 1000)
}

function useCallMicrophone(
  active: boolean,
  muted: boolean,
  autoVad: boolean,
  phase: CallLivePhase,
  busy: boolean,
) {
  const [micReady, setMicReady] = useState(false)
  const [recording, setRecording] = useState(false)
  const [micError, setMicError] = useState<string | null>(null)
  const streamRef = useRef<MediaStream | null>(null)
  const recorderRef = useRef<MediaRecorder | null>(null)
  const chunksRef = useRef<Blob[]>([])
  const recordingStartRef = useRef<number>(0)
  const lastVoiceRef = useRef<number>(0)
  const phaseRef = useRef(phase)
  const mutedRef = useRef(muted)
  const autoVadRef = useRef(autoVad)
  const busyRef = useRef(busy)
  const busySendRef = useRef(false)

  useEffect(() => {
    phaseRef.current = phase
  }, [phase])
  useEffect(() => {
    mutedRef.current = muted
  }, [muted])
  useEffect(() => {
    autoVadRef.current = autoVad
  }, [autoVad])
  useEffect(() => {
    busyRef.current = busy
  }, [busy])

  const startRecording = useCallback(() => {
    const stream = streamRef.current
    if (!stream || mutedRef.current || recorderRef.current !== null || busySendRef.current || busyRef.current) return
    if (typeof MediaRecorder === "undefined") {
      setMicError("Audio recording is not supported in this webview. Use text input below.")
      return
    }
    const mimeType = preferredRecordingMimeType()
    try {
      const recorder = new MediaRecorder(stream, { mimeType })
      chunksRef.current = []
      recordingStartRef.current = Date.now()
      lastVoiceRef.current = Date.now()
      recorder.ondataavailable = (event) => {
        if (event.data.size > 0) chunksRef.current.push(event.data)
      }
      recorder.onstop = () => {
        const blobs = chunksRef.current
        chunksRef.current = []
        recorderRef.current = null
        setRecording(false)
        const duration = Date.now() - recordingStartRef.current
        if (blobs.length === 0 || duration < MIN_UTTERANCE_MS) return
        const recordedMime = recorder.mimeType || mimeType
        const combined = new Blob(blobs, { type: recordedMime })
        busySendRef.current = true
        void blobToBase64(combined)
          .then((base64) => submitCallAudioTurn(recordedMime, base64))
          .finally(() => {
            busySendRef.current = false
          })
      }
      recorderRef.current = recorder
      recorder.start(150)
      setRecording(true)
    } catch (err: unknown) {
      setMicError(err instanceof Error ? err.message : "Could not start microphone recording.")
    }
  }, [])

  const stopRecording = useCallback(() => {
    const recorder = recorderRef.current
    if (recorder && recorder.state !== "inactive") {
      recorder.stop()
    }
  }, [])

  useEffect(() => {
    if (!active) {
      stopRecording()
      if (streamRef.current !== null) {
        for (const track of streamRef.current.getTracks()) track.stop()
        streamRef.current = null
      }
      setCallAudioLevel(0)
      return
    }

    const mediaDevices =
      typeof navigator === "undefined"
        ? undefined
        : (navigator as unknown as { mediaDevices?: MediaDevices }).mediaDevices
    const getUserMedia = mediaDevices?.getUserMedia.bind(mediaDevices)
    if (getUserMedia === undefined) {
      void Promise.resolve().then(() => {
        setMicError("Microphone access is unavailable here. Use the text reply bar below.")
      })
      return
    }

    let cancelled = false
    let rafId = 0
    let audioCtx: AudioContext | null = null

    void getUserMedia({
      audio: {
        echoCancellation: true,
        noiseSuppression: true,
        autoGainControl: true,
      },
    })
      .then((stream) => {
        if (cancelled) {
          for (const track of stream.getTracks()) track.stop()
          return
        }
        streamRef.current = stream
        setMicReady(true)
        setMicError(null)
        setCallError(null)

        const AudioCtx = resolveAudioContextConstructor()
        if (AudioCtx === undefined) return
        audioCtx = new AudioCtx()
        const source = audioCtx.createMediaStreamSource(stream)
        const analyser = audioCtx.createAnalyser()
        analyser.fftSize = 512
        source.connect(analyser)
        const samples = new Uint8Array(analyser.fftSize)

        const tick = () => {
          if (cancelled) return
          analyser.getByteTimeDomainData(samples)
          let sum = 0
          for (let i = 0; i < samples.length; i += 1) {
            const centered = ((samples[i] ?? 128) - 128) / 128
            sum += centered * centered
          }
          const rms = Math.sqrt(sum / samples.length)
          const level = mutedRef.current ? 0 : Math.min(1, rms * 4)
          setCallAudioLevel(level)

          if (!mutedRef.current && autoVadRef.current && !busySendRef.current && !busyRef.current) {
            const now = Date.now()
            if (phaseRef.current === "speaking" && rms > VAD_BARGE_IN_THRESHOLD) {
              stopCurrentSpeech()
              startRecording()
            } else if (phaseRef.current === "listening") {
              if (rms > VAD_SPEECH_THRESHOLD) {
                lastVoiceRef.current = now
                if (recorderRef.current === null) {
                  startRecording()
                }
              } else if (recorderRef.current !== null && now - lastVoiceRef.current > VAD_SILENCE_MS) {
                stopRecording()
              }
            }
          }
          rafId = window.requestAnimationFrame(tick)
        }
        rafId = window.requestAnimationFrame(tick)
      })
      .catch((err: unknown) => {
        if (cancelled) return
        const message =
          err instanceof Error && err.name === "NotAllowedError"
            ? "Microphone permission was denied. Enable microphone access in system settings or use text reply."
            : "Could not access microphone. You can still reply with the text box below."
        setMicError(message)
      })

    return () => {
      cancelled = true
      if (rafId !== 0) window.cancelAnimationFrame(rafId)
      stopRecording()
      if (audioCtx !== null) void audioCtx.close().catch(() => undefined)
      if (streamRef.current !== null) {
        for (const track of streamRef.current.getTracks()) track.stop()
        streamRef.current = null
      }
    }
  }, [active, startRecording, stopRecording])

  useEffect(() => {
    if (muted) stopRecording()
  }, [muted, stopRecording])

  return {
    micReady: active && micReady,
    recording: active && recording,
    micError: active ? micError : null,
    startRecording,
    stopRecording,
  }
}

function phaseLabel(phase: CallLivePhase, recording: boolean): string {
  switch (phase) {
    case "ringing":
      return "Incoming voice call"
    case "thinking":
      return "Thinking…"
    case "speaking":
      return "Speaking"
    case "listening":
      return recording ? "Hearing you…" : "Listening"
    case "idle":
      return ""
  }
}

function phaseAvatarState(phase: CallLivePhase): "idle" | "working" | "thinking" {
  if (phase === "thinking") return "thinking"
  if (phase === "speaking" || phase === "ringing") return "working"
  return "idle"
}

export function IncomingCallCard({
  call,
  ringtoneMuted,
  busy,
  mobile,
}: {
  call: CallSnapshot
  ringtoneMuted: boolean
  busy: boolean
  mobile: boolean
}) {
  return (
    <div
      className={cn(
        mobile
          ? "mobile-safe-top mobile-safe-bottom fixed inset-0 z-50 flex flex-col items-center justify-between bg-[#0a0c10] px-6 py-10 text-white"
          : "fixed right-5 bottom-5 z-50 flex w-[340px] flex-col gap-5 rounded-2xl border border-white/[0.12] bg-[#14161b]/95 p-5 text-white shadow-2xl backdrop-blur-md",
      )}
      data-call-overlay="incoming"
      data-call-id={call.callId}
    >
      <div className={cn("flex flex-col items-center text-center", mobile ? "mt-10 gap-5" : "gap-3")}>
        <span className="rounded-full border border-emerald-500/30 bg-emerald-500/15 px-3 py-1 text-[11px] font-medium tracking-wide text-emerald-300 uppercase">
          Incoming bot call
        </span>
        <div className="relative flex items-center justify-center">
          <span
            aria-hidden
            className="absolute inset-0 -m-3 animate-ping rounded-full border-2 border-emerald-400/35"
          />
          <span
            aria-hidden
            className="absolute inset-0 -m-1.5 rounded-full border border-emerald-400/50"
          />
          <div className="relative overflow-hidden rounded-full bg-white/[0.08] p-2">
            <BotAvatar avatar={call.botAvatar} size={mobile ? 96 : 68} state="working" />
          </div>
        </div>
        <div className="space-y-1">
          <h2 className={cn("font-semibold tracking-tight", mobile ? "text-2xl" : "text-lg")}>
            {call.botName}
          </h2>
          <p className="max-w-xs text-[13px] leading-snug text-white/70">{call.reason}</p>
        </div>
      </div>

      <div className="flex w-full flex-col items-center gap-4">
        <Button
          className="h-8 rounded-full border-white/[0.12] bg-white/[0.06] px-3 text-[12px] text-white/80 hover:bg-white/[0.12]"
          data-call-mute-ring=""
          size="sm"
          type="button"
          variant="outline"
          onClick={() => {
            setRingtoneMuted(!ringtoneMuted)
          }}
        >
          <Volume2Icon size={14} />
          {ringtoneMuted ? "Ringtone muted" : "Mute ringtone"}
        </Button>

        <div className="flex w-full items-center justify-center gap-6">
          <div className="flex flex-col items-center gap-1.5">
            <Button
              aria-label="Decline call"
              className={cn(
                "rounded-full bg-red-600 text-white hover:bg-red-500",
                mobile ? "size-16" : "size-13",
              )}
              data-call-action="decline"
              disabled={busy}
              size="icon-lg"
              type="button"
              onClick={() => {
                void rejectIncomingCall()
              }}
            >
              <PhoneOffIcon size={mobile ? 26 : 22} />
            </Button>
            <span className="text-[11px] text-white/65">Decline</span>
          </div>

          <div className="flex flex-col items-center gap-1.5">
            <Button
              aria-label="Accept call"
              className={cn(
                "rounded-full bg-emerald-600 text-white hover:bg-emerald-500",
                mobile ? "size-16" : "size-13",
              )}
              data-call-action="accept"
              disabled={busy}
              size="icon-lg"
              type="button"
              onClick={() => {
                void acceptIncomingCall()
              }}
            >
              <PhoneIcon animate loop size={mobile ? 26 : 22} />
            </Button>
            <span className="text-[11px] text-white/65">Accept</span>
          </div>
        </div>
      </div>
    </div>
  )
}

export function ActiveCallPanel({
  call,
  phase,
  muted,
  autoVad,
  audioLevel,
  error,
  busy,
  mobile,
}: {
  call: CallSnapshot
  phase: CallLivePhase
  muted: boolean
  autoVad: boolean
  audioLevel: number
  error: string | null
  busy: boolean
  mobile: boolean
}) {
  const timer = useCallTimer(call.state === "active", call.answeredAtMs ?? call.startedAtMs)
  const { micReady, recording, micError, startRecording, stopRecording } = useCallMicrophone(
    call.state === "active",
    muted,
    autoVad,
    phase,
    busy,
  )
  const [draft, setDraft] = useState("")
  const transcriptRef = useRef<HTMLDivElement | null>(null)

  useEffect(() => {
    const el = transcriptRef.current
    if (el) el.scrollTop = el.scrollHeight
  }, [call.turns.length])

  const sendTypedTurn = () => {
    const text = draft.trim()
    if (text === "" || busy) return
    setDraft("")
    void submitCallTextTurn(text)
  }

  const displayError = error ?? micError
  const levelPercent = Math.min(100, Math.round(audioLevel * 100))

  return (
    <div
      className={cn(
        mobile
          ? "mobile-safe-top mobile-safe-bottom fixed inset-0 z-50 flex flex-col bg-[#08090c] text-white"
          : "fixed right-5 bottom-5 z-50 flex h-[540px] w-[380px] flex-col overflow-hidden rounded-2xl border border-white/[0.12] bg-[#12141a]/98 text-white shadow-2xl backdrop-blur-md",
      )}
      data-call-overlay="active"
      data-call-id={call.callId}
      data-call-phase={phase}
    >
      <div className="flex flex-col items-center gap-3 border-b border-white/[0.08] px-5 pt-5 pb-4 text-center">
        <div className="relative flex items-center justify-center">
          {phase === "speaking" || recording ? (
            <span
              aria-hidden
              className={cn(
                "absolute inset-0 -m-2.5 animate-pulse rounded-full border-2",
                phase === "speaking" ? "border-amber-400/50" : "border-emerald-400/50",
              )}
            />
          ) : null}
          <div className="relative overflow-hidden rounded-full bg-white/[0.08] p-1.5">
            <BotAvatar avatar={call.botAvatar} size={mobile ? 76 : 60} state={phaseAvatarState(phase)} />
          </div>
        </div>
        <div className="space-y-0.5">
          <h2 className="text-[17px] font-semibold tracking-tight">{call.botName}</h2>
          <div className="flex items-center justify-center gap-2 text-[12px] text-white/65">
            <span
              className={cn(
                "inline-block size-2 rounded-full",
                phase === "speaking"
                  ? "bg-amber-400"
                  : phase === "thinking"
                    ? "bg-sky-400"
                    : "bg-emerald-400",
              )}
            />
            <span data-call-status="">{phaseLabel(phase, recording)}</span>
            <span>·</span>
            <span className="font-mono tabular-nums" data-call-timer="">
              {timer}
            </span>
          </div>
        </div>

        <div className="flex w-full max-w-[220px] items-center gap-2">
          <div className="h-1.5 flex-1 overflow-hidden rounded-full bg-white/[0.1]">
            <div
              className={cn(
                "h-full rounded-full transition-all duration-100",
                muted ? "bg-white/20" : recording ? "bg-emerald-400" : "bg-amber-400/80",
              )}
              data-call-level=""
              style={{ width: `${String(Math.max(4, levelPercent))}%` }}
            />
          </div>
          <Button
            className="h-6 px-1.5 text-[11px] text-white/65 hover:bg-white/[0.08] hover:text-white"
            data-call-vad-toggle=""
            size="xs"
            type="button"
            variant="ghost"
            onClick={() => {
              setCallAutoVad(!autoVad)
            }}
          >
            {autoVad ? "Auto-VAD" : "Tap-to-talk"}
          </Button>
        </div>
      </div>

      <div
        ref={transcriptRef}
        className="min-h-0 flex-1 space-y-2.5 overflow-y-auto px-4 py-3"
        data-call-transcript=""
      >
        {call.turns.length === 0 ? (
          <p className="py-6 text-center text-[12px] text-white/45">
            Connected. Speak naturally whenever you are ready.
          </p>
        ) : (
          call.turns.map((turn, index) => (
            <div
              key={`${String(turn.atMs)}-${String(index)}`}
              className={cn("flex", turn.speaker === "user" ? "justify-end" : "justify-start")}
            >
              <div
                className={cn(
                  "max-w-[85%] rounded-2xl px-3.5 py-2 text-[13px] leading-snug",
                  turn.speaker === "user"
                    ? "bg-emerald-600/25 text-emerald-50"
                    : "bg-white/[0.08] text-white/90",
                )}
              >
                <p className="mb-0.5 text-[10px] font-medium tracking-wide text-white/45 uppercase">
                  {turn.speaker === "user" ? "You" : call.botName}
                </p>
                <p>{turn.text}</p>
              </div>
            </div>
          ))
        )}
      </div>

      {displayError ? (
        <p className="border-t border-red-500/20 bg-red-500/10 px-4 py-2 text-[11.5px] text-red-200">
          {displayError}
        </p>
      ) : null}

      <div className="border-t border-white/[0.08] px-4 py-3">
        <form
          className="mb-3 flex items-center gap-2"
          onSubmit={(event) => {
            event.preventDefault()
            sendTypedTurn()
          }}
        >
          <Input
            className="h-8 border-white/[0.12] bg-white/[0.06] text-[12.5px] text-white placeholder:text-white/40"
            disabled={busy}
            placeholder="Type a quick line if mic is unavailable…"
            value={draft}
            onChange={(event) => {
              setDraft(event.target.value)
            }}
          />
          <Button
            aria-label="Send spoken line"
            className="h-8 shrink-0"
            disabled={busy || draft.trim() === ""}
            size="icon-sm"
            type="submit"
            variant="secondary"
          >
            <SendIcon size={14} />
          </Button>
        </form>

        <div className="flex items-center justify-center gap-4">
          <div className="flex flex-col items-center gap-1">
            <Button
              aria-label={muted ? "Unmute microphone" : "Mute microphone"}
              className={cn(
                "size-12 rounded-full",
                muted
                  ? "bg-white text-black hover:bg-white/90"
                  : "border-white/[0.15] bg-white/[0.08] text-white hover:bg-white/[0.15]",
              )}
              data-call-action="mute"
              size="icon-lg"
              type="button"
              variant={muted ? "default" : "outline"}
              onClick={() => {
                setCallMuted(!muted)
              }}
            >
              {muted ? <MicOffIcon size={20} /> : <MicIcon size={20} />}
            </Button>
            <span className="text-[10.5px] text-white/60">{muted ? "Unmute" : "Mute"}</span>
          </div>

          {!autoVad && micReady ? (
            <div className="flex flex-col items-center gap-1">
              <Button
                aria-label={recording ? "Send recording" : "Hold or tap to speak"}
                className={cn(
                  "size-12 rounded-full",
                  recording
                    ? "bg-emerald-500 text-white hover:bg-emerald-400"
                    : "border-white/[0.15] bg-white/[0.08] text-white hover:bg-white/[0.15]",
                )}
                data-call-action="ptt"
                disabled={muted || busy}
                size="icon-lg"
                type="button"
                variant="outline"
                onClick={() => {
                  if (recording) stopRecording()
                  else startRecording()
                }}
              >
                <MicIcon size={20} />
              </Button>
              <span className="text-[10.5px] text-white/60">{recording ? "Send" : "Talk"}</span>
            </div>
          ) : (
            <div className="flex flex-col items-center gap-1">
              <Button
                aria-label="Interrupt bot speech"
                className="size-12 rounded-full border-white/[0.15] bg-white/[0.08] text-white hover:bg-white/[0.15]"
                data-call-action="interrupt"
                disabled={phase !== "speaking"}
                size="icon-lg"
                type="button"
                variant="outline"
                onClick={() => {
                  stopCurrentSpeech()
                }}
              >
                <Volume2Icon size={20} />
              </Button>
              <span className="text-[10.5px] text-white/60">Interrupt</span>
            </div>
          )}

          <div className="flex flex-col items-center gap-1">
            <Button
              aria-label="End call"
              className="size-12 rounded-full bg-red-600 text-white hover:bg-red-500"
              data-call-action="end"
              disabled={busy}
              size="icon-lg"
              type="button"
              onClick={() => {
                void hangupActiveCall()
              }}
            >
              <PhoneOffIcon size={20} />
            </Button>
            <span className="text-[10.5px] text-white/60">End</span>
          </div>
        </div>
      </div>
    </div>
  )
}

export function CallOverlay({ mobile = false }: { mobile?: boolean }) {
  const state = callStore.use((current) => current)
  const ringtoneRef = useRef<RingtonePlayer | null>(null)

  useEffect(() => {
    if (state.call?.state === "ringing") {
      if (ringtoneRef.current === null) {
        ringtoneRef.current = new RingtonePlayer()
      }
      ringtoneRef.current.setMuted(state.ringtoneMuted)
      ringtoneRef.current.start()
      return () => {
        ringtoneRef.current?.stop()
      }
    }
    ringtoneRef.current?.stop()
    return undefined
  }, [state.call?.state, state.ringtoneMuted])

  if (state.call === null) return null

  if (state.call.state === "ringing") {
    return (
      <IncomingCallCard
        busy={state.busy}
        call={state.call}
        mobile={mobile}
        ringtoneMuted={state.ringtoneMuted}
      />
    )
  }

  if (state.call.state === "active") {
    return (
      <ActiveCallPanel
        audioLevel={state.audioLevel}
        autoVad={state.autoVad}
        busy={state.busy}
        call={state.call}
        error={state.error}
        mobile={mobile}
        muted={state.muted}
        phase={state.phase}
      />
    )
  }

  return null
}
