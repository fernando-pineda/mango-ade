import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

const mocks = vi.hoisted(() => ({
  playAudioClip: vi.fn(),
  unlockCallAudio: vi.fn(),
  sendCallTextTurn: vi.fn(),
  sendCallAudioTurn: vi.fn(),
  endCall: vi.fn(),
  onCallEvent: vi.fn(),
}))

vi.mock("./calls-audio", () => ({
  playAudioClip: mocks.playAudioClip,
  unlockCallAudio: mocks.unlockCallAudio,
}))

vi.mock("./calls-ipc", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./calls-ipc")>()
  return {
    ...actual,
    sendCallTextTurn: mocks.sendCallTextTurn,
    sendCallAudioTurn: mocks.sendCallAudioTurn,
    endCall: mocks.endCall,
    onCallEvent: mocks.onCallEvent,
  }
})

import type { AudioClip, CallSnapshot, CallTurnReply } from "./calls-ipc"
import {
  applyCallSnapshot,
  applySpokenUpdate,
  callStore,
  hangupActiveCall,
  stopCurrentSpeech,
  submitCallTextTurn,
} from "./calls-store"

const ACTIVE_CALL: CallSnapshot = {
  place: "host",
  callId: "call-ack-1",
  bot: 7,
  botName: "OpsBot",
  botAvatar: { shape: "circle", color: "#38bdf8" },
  direction: "inbound-user",
  state: "active",
  endReason: null,
  reason: "Voice call",
  openingLine: "Hey!",
  startedAtMs: 1_700_000_000_000,
  answeredAtMs: 1_700_000_001_000,
  endedAtMs: null,
  turns: [],
}

const ACK_CLIP: AudioClip = { mimeType: "audio/mpeg", base64: btoa("ack-audio") }
const FINAL_CLIP: AudioClip = { mimeType: "audio/mpeg", base64: btoa("final-audio") }

type PlaybackCall = {
  clip: AudioClip
  onStart?: () => void
  onEnd?: () => void
  onError?: (err: string) => void
  stop: ReturnType<typeof vi.fn>
}

describe("calls-store immediate spoken ack playback queue", () => {
  let playbacks: PlaybackCall[]

  beforeEach(() => {
    playbacks = []
    mocks.playAudioClip.mockReset()
    mocks.sendCallTextTurn.mockReset()
    mocks.sendCallAudioTurn.mockReset()
    mocks.endCall.mockReset()
    mocks.playAudioClip.mockImplementation(
      (
        clip: AudioClip,
        options?: { onStart?: () => void; onEnd?: () => void; onError?: (err: string) => void },
      ) => {
        const stop = vi.fn()
        playbacks.push({
          clip,
          onStart: options?.onStart,
          onEnd: options?.onEnd,
          onError: options?.onError,
          stop,
        })
        options?.onStart?.()
        return stop
      },
    )
    stopCurrentSpeech()
    callStore.set({
      call: ACTIVE_CALL,
      phase: "listening",
      muted: false,
      ringtoneMuted: false,
      autoVad: true,
      audioLevel: 0,
      error: null,
      busy: false,
    })
  })

  afterEach(() => {
    stopCurrentSpeech()
  })

  it("plays immediate ack while turn is in flight and returns to thinking until final reply arrives", async () => {
    let resolveTurn!: (reply: CallTurnReply) => void
    mocks.sendCallTextTurn.mockImplementation(
      () =>
        new Promise<CallTurnReply>((resolve) => {
          resolveTurn = resolve
        }),
    )

    const turnPromise = submitCallTextTurn("Check Downloads for a text file")
    expect(callStore.get().phase).toBe("thinking")
    expect(callStore.get().busy).toBe(true)

    applySpokenUpdate({
      callId: ACTIVE_CALL.callId,
      text: "Sure, let me check your Downloads folder right now.",
      audio: ACK_CLIP,
    })
    expect(playbacks).toHaveLength(1)
    expect(playbacks[0]?.clip).toEqual(ACK_CLIP)
    expect(callStore.get().phase).toBe("speaking")
    expect(callStore.get().busy).toBe(true)

    playbacks[0]?.onEnd?.()
    expect(callStore.get().phase).toBe("thinking")
    expect(callStore.get().busy).toBe(true)

    resolveTurn({
      callId: ACTIVE_CALL.callId,
      userTranscript: "Check Downloads for a text file",
      botText: "Yes, I found notes.txt in your Downloads folder.",
      audio: FINAL_CLIP,
    })
    await turnPromise

    expect(playbacks).toHaveLength(2)
    expect(playbacks[1]?.clip).toEqual(FINAL_CLIP)
    expect(callStore.get().phase).toBe("speaking")
    expect(callStore.get().busy).toBe(false)

    playbacks[1]?.onEnd?.()
    expect(callStore.get().phase).toBe("listening")
  })

  it("queues final reply clip behind an in-progress ack clip without overlap or cutoff", async () => {
    let resolveTurn!: (reply: CallTurnReply) => void
    mocks.sendCallTextTurn.mockImplementation(
      () =>
        new Promise<CallTurnReply>((resolve) => {
          resolveTurn = resolve
        }),
    )

    const turnPromise = submitCallTextTurn("Check Downloads")
    applySpokenUpdate({
      callId: ACTIVE_CALL.callId,
      text: "Sure, checking now.",
      audio: ACK_CLIP,
    })
    expect(playbacks).toHaveLength(1)
    expect(callStore.get().phase).toBe("speaking")

    resolveTurn({
      callId: ACTIVE_CALL.callId,
      userTranscript: "Check Downloads",
      botText: "Found notes.txt.",
      audio: FINAL_CLIP,
    })
    await turnPromise

    expect(playbacks).toHaveLength(1)
    expect(playbacks[0]?.stop).not.toHaveBeenCalled()
    expect(callStore.get().phase).toBe("speaking")
    expect(callStore.get().busy).toBe(false)

    playbacks[0]?.onEnd?.()
    expect(playbacks).toHaveLength(2)
    expect(playbacks[1]?.clip).toEqual(FINAL_CLIP)
    expect(callStore.get().phase).toBe("speaking")

    playbacks[1]?.onEnd?.()
    expect(callStore.get().phase).toBe("listening")
  })

  it("clears queued clips immediately on stopCurrentSpeech and hangupActiveCall", async () => {
    let resolveTurn!: (reply: CallTurnReply) => void
    mocks.sendCallTextTurn.mockImplementation(
      () =>
        new Promise<CallTurnReply>((resolve) => {
          resolveTurn = resolve
        }),
    )

    const turnPromise = submitCallTextTurn("Check Downloads")
    applySpokenUpdate({
      callId: ACTIVE_CALL.callId,
      text: "Checking now.",
      audio: ACK_CLIP,
    })
    resolveTurn({
      callId: ACTIVE_CALL.callId,
      userTranscript: "Check Downloads",
      botText: "Found notes.txt.",
      audio: FINAL_CLIP,
    })
    await turnPromise

    stopCurrentSpeech()
    expect(playbacks[0]?.stop).toHaveBeenCalledTimes(1)
    expect(playbacks).toHaveLength(1)
    expect(callStore.get().phase).toBe("listening")

    let resolveSecondTurn!: (reply: CallTurnReply) => void
    mocks.sendCallTextTurn.mockImplementation(
      () =>
        new Promise<CallTurnReply>((resolve) => {
          resolveSecondTurn = resolve
        }),
    )
    const secondTurnPromise = submitCallTextTurn("Check again")
    applySpokenUpdate({
      callId: ACTIVE_CALL.callId,
      text: "One more thing.",
      audio: ACK_CLIP,
    })
    resolveSecondTurn({
      callId: ACTIVE_CALL.callId,
      userTranscript: "Check again",
      botText: "Queued item.",
      audio: FINAL_CLIP,
    })
    await secondTurnPromise
    expect(playbacks).toHaveLength(2)

    mocks.endCall.mockResolvedValue({ ...ACTIVE_CALL, state: "ended", endReason: "ended-by-user" })
    await hangupActiveCall()
    expect(playbacks[1]?.stop).toHaveBeenCalledTimes(1)
    expect(playbacks).toHaveLength(2)
    expect(callStore.get().phase).toBe("idle")
    expect(callStore.get().call).toBeNull()
  })

  it("stops in-flight ack playback when turn submission fails", async () => {
    let rejectTurn!: (reason: Error) => void
    mocks.sendCallTextTurn.mockImplementation(
      () =>
        new Promise<CallTurnReply>((_resolve, reject) => {
          rejectTurn = reject
        }),
    )

    const turnPromise = submitCallTextTurn("Check Downloads")
    applySpokenUpdate({
      callId: ACTIVE_CALL.callId,
      text: "Checking now.",
      audio: ACK_CLIP,
    })
    expect(playbacks).toHaveLength(1)
    expect(callStore.get().phase).toBe("speaking")

    rejectTurn(new Error("turn failed"))
    await turnPromise

    expect(playbacks[0]?.stop).toHaveBeenCalledTimes(1)
    expect(callStore.get().phase).toBe("listening")
    expect(callStore.get().busy).toBe(false)
    expect(callStore.get().error).toContain("turn failed")
  })

  it("ignores spoken updates when idle, for a different call, or after call ended", () => {
    applySpokenUpdate({
      callId: ACTIVE_CALL.callId,
      text: "Late ack after turn finished.",
      audio: ACK_CLIP,
    })
    expect(playbacks).toHaveLength(0)

    callStore.set({ ...callStore.get(), busy: true })
    applySpokenUpdate({
      callId: "other-call-id",
      text: "Wrong call.",
      audio: ACK_CLIP,
    })
    expect(playbacks).toHaveLength(0)

    applyCallSnapshot({ ...ACTIVE_CALL, state: "ended", endReason: "ended-by-user" })
    applySpokenUpdate({
      callId: ACTIVE_CALL.callId,
      text: "Too late.",
      audio: ACK_CLIP,
    })
    expect(playbacks).toHaveLength(0)
  })
})
