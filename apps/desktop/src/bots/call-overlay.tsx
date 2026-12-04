import { useCallback, useEffect, useRef, useState, type ComponentProps } from "react"
import {
  Alert,
  Badge,
  Button,
  ChatMessage,
  Heading,
  IconButton,
  Input,
  Meter,
  Panel,
  StatusDot,
  Stack,
  Text,
} from "rift-ds"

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

function CallControl({
  label,
  caption,
  ...props
}: Omit<ComponentProps<typeof IconButton>, "label" | "tooltip"> & { label: string; caption: string }) {
  return (
    <Stack align="center" gap="100">
      <IconButton label={label} tooltip={false} {...props} />
      <Text as="span" tier="caption" tone="neutral">
        {caption}
      </Text>
    </Stack>
  )
}

function overlayClass(mobile: boolean, desktopSize: string): string {
  return mobile
    ? "mobile-safe-top mobile-safe-bottom fixed inset-0 z-50"
    : cn("fixed right-5 bottom-5 z-50 shadow-2xl", desktopSize)
}

function phaseDot(phase: CallLivePhase): "warning" | "info" | "positive" {
  if (phase === "speaking") return "warning"
  if (phase === "thinking") return "info"
  return "positive"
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
    <Panel
      bordered={!mobile}
      className={overlayClass(mobile, "w-[340px]")}
      data-call-id={call.callId}
      data-call-overlay="incoming"
    >
      <Stack align="center" className={mobile ? "flex-1 py-10" : undefined} gap="400" justify={mobile ? "between" : undefined}>
        <Stack align="center" gap="300">
          <Badge label="Incoming bot call" variant="positive" />
          <BotAvatar avatar={call.botAvatar} size={mobile ? 96 : 68} state="working" />
          <Heading align="center" level={2} tier={mobile ? "heading-2" : "heading-3"}>
            {call.botName}
          </Heading>
          <Text align="center" tier="caption" tone="neutral">
            {call.reason}
          </Text>
        </Stack>
        <Stack align="center" gap="400">
          <Button
            data-call-mute-ring=""
            iconLeft={ringtoneMuted ? "volume_off" : "volume_up"}
            label={ringtoneMuted ? "Ringtone muted" : "Mute ringtone"}
            size="compact"
            variant="tertiary"
            onClick={() => {
              setRingtoneMuted(!ringtoneMuted)
            }}
          />
          <Stack direction="row" gap="500">
            <CallControl
              caption="Decline"
              data-call-action="decline"
              disabled={busy}
              icon="call_end"
              label="Decline call"
              tone="destructive"
              variant="primary"
              onClick={() => {
                void rejectIncomingCall()
              }}
            />
            <CallControl
              caption="Accept"
              data-call-action="accept"
              disabled={busy}
              icon="call"
              label="Accept call"
              variant="primary"
              onClick={() => {
                void acceptIncomingCall()
              }}
            />
          </Stack>
        </Stack>
      </Stack>
    </Panel>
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
    <Panel
      bordered={!mobile}
      className={cn(overlayClass(mobile, "h-[540px] w-[380px]"), "overflow-hidden")}
      data-call-id={call.callId}
      data-call-overlay="active"
      data-call-phase={phase}
      padding="none"
    >
      <Stack align="center" className="px-5 pt-5" gap="200">
        <BotAvatar avatar={call.botAvatar} size={mobile ? 76 : 60} state={phaseAvatarState(phase)} />
        <Heading align="center" level={2} tier="heading-3">
          {call.botName}
        </Heading>
        <Stack align="center" direction="row" gap="200">
          <StatusDot decorative pulse={phase === "speaking" || recording} variant={phaseDot(phase)} />
          <Text as="span" data-call-status="" tier="caption" tone="neutral">
            {phaseLabel(phase, recording)}
          </Text>
          <Text numeric as="span" data-call-timer="" tier="caption" tone="neutral">
            {timer}
          </Text>
        </Stack>
        <Stack align="center" className="w-full max-w-[260px]" direction="row" gap="200">
          <Meter
            className="flex-1"
            data-call-level=""
            label="Microphone level"
            size="compact"
            value={muted ? 0 : levelPercent}
            variant={muted ? "neutral" : recording ? "positive" : "warning"}
          />
          <Button
            data-call-vad-toggle=""
            label={autoVad ? "Auto-VAD" : "Tap-to-talk"}
            size="compact"
            variant="tertiary"
            onClick={() => {
              setCallAutoVad(!autoVad)
            }}
          />
        </Stack>
      </Stack>

      <div ref={transcriptRef} className="min-h-0 flex-1 overflow-y-auto px-4" data-call-transcript="">
        {call.turns.length === 0 ? (
          <Text align="center" className="py-6" tier="caption" tone="neutral">
            Connected. Speak naturally whenever you are ready.
          </Text>
        ) : (
          <Stack gap="200">
            {call.turns.map((turn, index) => (
              <ChatMessage
                key={`${String(turn.atMs)}-${String(index)}`}
                bubble
                author={turn.speaker === "user" ? "You" : call.botName}
                role={turn.speaker === "user" ? "user" : "assistant"}
                size="compact"
              >
                {turn.text}
              </ChatMessage>
            ))}
          </Stack>
        )}
      </div>

      {displayError ? <Alert description={displayError} size="compact" variant="error" /> : null}

      <Stack className="px-4 pb-4" gap="300">
        <form
          onSubmit={(event) => {
            event.preventDefault()
            sendTypedTurn()
          }}
        >
          <Input
            action={
              <IconButton
                disabled={busy || draft.trim() === ""}
                icon="send"
                label="Send spoken line"
                size="compact"
                type="submit"
                variant="tertiary"
              />
            }
            aria-label="Type a line"
            disabled={busy}
            placeholder="Type a quick line if mic is unavailable…"
            size="compact"
            value={draft}
            onValueChange={setDraft}
          />
        </form>

        <Stack direction="row" gap="400" justify="center">
          <CallControl
            caption={muted ? "Unmute" : "Mute"}
            data-call-action="mute"
            icon={muted ? "mic_off" : "mic"}
            label={muted ? "Unmute microphone" : "Mute microphone"}
            tone="neutral"
            variant={muted ? "primary" : "secondary"}
            onClick={() => {
              setCallMuted(!muted)
            }}
          />
          {!autoVad && micReady ? (
            <CallControl
              caption={recording ? "Send" : "Talk"}
              data-call-action="ptt"
              disabled={muted || busy}
              icon="mic"
              label={recording ? "Send recording" : "Hold or tap to speak"}
              variant={recording ? "primary" : "secondary"}
              onClick={() => {
                if (recording) stopRecording()
                else startRecording()
              }}
            />
          ) : (
            <CallControl
              caption="Interrupt"
              data-call-action="interrupt"
              disabled={phase !== "speaking"}
              icon="volume_up"
              label="Interrupt bot speech"
              tone="neutral"
              variant="secondary"
              onClick={() => {
                stopCurrentSpeech()
              }}
            />
          )}
          <CallControl
            caption="End"
            data-call-action="end"
            disabled={busy}
            icon="call_end"
            label="End call"
            tone="destructive"
            variant="primary"
            onClick={() => {
              void hangupActiveCall()
            }}
          />
        </Stack>
      </Stack>
    </Panel>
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
