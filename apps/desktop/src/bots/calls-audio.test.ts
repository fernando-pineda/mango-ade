import { afterEach, describe, expect, it, vi } from "vitest"

import { playAudioClip } from "./calls-audio"

const SAMPLE_CLIP = {
  mimeType: "audio/mpeg",
  base64: btoa("fake-mp3-bytes"),
}

type MockSource = {
  buffer: AudioBuffer | null
  onended: (() => void) | null
  connect: ReturnType<typeof vi.fn>
  start: ReturnType<typeof vi.fn>
  stop: ReturnType<typeof vi.fn>
  disconnect: ReturnType<typeof vi.fn>
}

describe("playAudioClip", () => {
  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it("decodes and plays clips through Web Audio without firing onEnd on error or stop", async () => {
    const sources: MockSource[] = []
    const decodedBuffer = { duration: 1.2 } as AudioBuffer
    const decodeAudioData = vi.fn(() => Promise.resolve(decodedBuffer))
    const resume = vi.fn(() => Promise.resolve())

    class FakeAudioContext {
      state: AudioContextState = "suspended"
      destination = {} as AudioDestinationNode
      resume = resume
      decodeAudioData = decodeAudioData
      createBufferSource() {
        const source: MockSource = {
          buffer: null,
          onended: null,
          connect: vi.fn(),
          start: vi.fn(),
          stop: vi.fn(),
          disconnect: vi.fn(),
        }
        sources.push(source)
        return source as unknown as AudioBufferSourceNode
      }
    }

    vi.stubGlobal("window", { AudioContext: FakeAudioContext })

    const onStart = vi.fn()
    const onEnd = vi.fn()
    const onError = vi.fn()

    playAudioClip(SAMPLE_CLIP, { onStart, onEnd, onError })
    await vi.waitFor(() => {
      expect(onStart).toHaveBeenCalledTimes(1)
    })

    expect(resume).toHaveBeenCalledTimes(1)
    expect(decodeAudioData).toHaveBeenCalledTimes(1)
    const firstSource = sources[0]
    expect(firstSource).toBeDefined()
    expect(firstSource?.buffer).toBe(decodedBuffer)
    expect(firstSource?.start).toHaveBeenCalledWith(0)

    firstSource?.onended?.()
    expect(onEnd).toHaveBeenCalledTimes(1)
    expect(onError).not.toHaveBeenCalled()

    const onEndStopped = vi.fn()
    const stop = playAudioClip(SAMPLE_CLIP, { onEnd: onEndStopped })
    await vi.waitFor(() => {
      expect(sources.length).toBe(2)
      expect(sources[1]?.start).toHaveBeenCalledTimes(1)
    })
    stop()
    expect(sources[1]?.stop).toHaveBeenCalledTimes(1)
    expect(onEndStopped).not.toHaveBeenCalled()
  })

  it("calls only onError (never onEnd) when Web Audio decoding fails", async () => {
    class FailingAudioContext {
      state: AudioContextState = "running"
      destination = {} as AudioDestinationNode
      resume = vi.fn(() => Promise.resolve())
      decodeAudioData = vi.fn(() => Promise.reject(new Error("The operation is not supported.")))
      createBufferSource = vi.fn()
    }

    vi.stubGlobal("window", { AudioContext: FailingAudioContext })

    const onEnd = vi.fn()
    const onError = vi.fn()

    playAudioClip(SAMPLE_CLIP, { onEnd, onError })
    await vi.waitFor(() => {
      expect(onError).toHaveBeenCalledWith("The operation is not supported.")
    })
    expect(onEnd).not.toHaveBeenCalled()
  })

  it("falls back to HTMLAudioElement with a data URI (never blob:) and never calls onEnd on error", async () => {
    const audios: FakeAudio[] = []
    let playResult: Promise<void> = Promise.resolve()

    class FakeAudio {
      src = ""
      muted = false
      onended: (() => void) | null = null
      onerror: (() => void) | null = null
      setAttribute = vi.fn()
      pause = vi.fn()
      play = vi.fn(() => playResult)
      constructor() {
        audios.push(this)
      }
    }

    const createObjectURL = vi.fn()
    vi.stubGlobal("window", {})
    vi.stubGlobal("Audio", FakeAudio)
    vi.stubGlobal("URL", { createObjectURL, revokeObjectURL: vi.fn() })

    const onStart = vi.fn()
    const onEnd = vi.fn()
    const onError = vi.fn()

    playAudioClip(SAMPLE_CLIP, { onStart, onEnd, onError })
    const audio = audios[0]
    expect(audio).toBeDefined()
    expect(audio?.src).toBe(`data:audio/mpeg;base64,${SAMPLE_CLIP.base64}`)
    expect(createObjectURL).not.toHaveBeenCalled()
    expect(onStart).toHaveBeenCalledTimes(1)

    audio?.onended?.()
    expect(onEnd).toHaveBeenCalledTimes(1)
    expect(onError).not.toHaveBeenCalled()

    const onEndErr = vi.fn()
    const onErrorErr = vi.fn()
    playAudioClip(SAMPLE_CLIP, { onEnd: onEndErr, onError: onErrorErr })
    audio?.onerror?.()
    expect(onErrorErr).toHaveBeenCalledTimes(1)
    expect(onEndErr).not.toHaveBeenCalled()

    const onEndReject = vi.fn()
    const onErrorReject = vi.fn()
    playResult = Promise.reject(new Error("The operation is not supported."))
    playAudioClip(SAMPLE_CLIP, { onEnd: onEndReject, onError: onErrorReject })
    await vi.waitFor(() => {
      expect(onErrorReject).toHaveBeenCalledWith("The operation is not supported.")
    })
    expect(onEndReject).not.toHaveBeenCalled()
  })
})
