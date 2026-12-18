// @vitest-environment jsdom
import { act, StrictMode } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest"

vi.mock("./voice-ipc", () => ({
  voiceStatus: vi.fn(),
  setVoiceSettings: vi.fn(),
  startVoice: vi.fn(),
  sendVoiceAudio: vi.fn(() => Promise.resolve()),
  hangupVoice: vi.fn(() => Promise.resolve()),
}))

vi.mock("./voice-audio", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./voice-audio")>()),
  startCapture: vi.fn(),
  Playback: vi.fn(function Playback(this: Record<string, unknown>) {
    this.play = vi.fn(() => 0.5)
    this.interrupt = vi.fn()
    this.setMuted = vi.fn()
    this.close = vi.fn()
  }),
}))

import { settingsSectionStore, viewStore } from "@/state/view"

import { startCapture } from "./voice-audio"
import { hangupVoice, sendVoiceAudio, startVoice, voiceStatus, type VoiceEventDto, type VoiceStatus } from "./voice-ipc"
import { VoiceControls, VoiceHalo, VoiceLiveStatus, VoiceModeButton } from "./voice-mode"
import { endVoiceMode, voiceCallStore, voiceLine, voiceStatusStore, type VoiceCall } from "./voice-store"

const STATUS: VoiceStatus = {
  supported: true,
  configured: false,
  keyEntry: "gemini-api-key",
  voice: "Fola",
  model: "gemini-live-1",
  voices: ["Fola", "Kore"],
  models: ["gemini-live-1", "gemini-4-live"],
}

let host: HTMLDivElement
let root: Root

function pointer(type: string, pointerType: string): Event {
  const event = new MouseEvent(type, { bubbles: true })
  Object.defineProperty(event, "pointerType", { value: pointerType })
  return event
}

function Composer() {
  return (
    <VoiceHalo bot={7} place="host" radius={28}>
      <div data-composer="">
        <VoiceLiveStatus agent="Pip" bot={7} place="host" />
        <VoiceControls agent="Pip" bot={7} place="host" />
        <VoiceModeButton agent="Pip" bot={7} place="host" />
      </div>
    </VoiceHalo>
  )
}

async function render() {
  await act(async () => {
    root.render(<Composer />)
    await Promise.resolve()
  })
}

function status(): HTMLElement | null {
  return host.querySelector<HTMLElement>("[data-voice-status]")
}

function halo(): HTMLElement {
  const element = host.querySelector<HTMLElement>("[data-voice-halo]")
  if (element === null) throw new Error("no halo")
  return element
}

function animations(): string[] {
  return [...host.querySelectorAll<SVGElement>(".bui-composer-loader-rect")].map((rect) => rect.style.animation)
}

let frames: FrameRequestCallback[] = []

function runFrames(count: number) {
  for (let index = 0; index < count; index += 1) {
    const pending = frames
    frames = []
    for (const frame of pending) frame(index * 16)
  }
}

function voiceButton(): HTMLButtonElement {
  const button = host.querySelector<HTMLButtonElement>("[data-voice-mode]")
  if (button === null) throw new Error("no Voice Mode button")
  return button
}

beforeAll(() => {
  globalThis.ResizeObserver = class {
    observe() {}
    disconnect() {}
    unobserve() {}
  }
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
})

beforeEach(() => {
  vi.clearAllMocks()
  frames = []
  vi.stubGlobal("requestAnimationFrame", (frame: FrameRequestCallback) => frames.push(frame))
  vi.stubGlobal("cancelAnimationFrame", vi.fn())
  voiceStatusStore.set(new Map())
  voiceCallStore.set(null)
  viewStore.set("bots")
  settingsSectionStore.set("appearance")
  host = document.createElement("div")
  document.body.append(host)
  root = createRoot(host)
})

afterEach(() => {
  act(() => {
    endVoiceMode()
    root.unmount()
  })
  host.remove()
  document.body.innerHTML = ""
  vi.unstubAllGlobals()
})

describe("Voice Mode button", () => {
  it("stays visible but disabled without a Gemini key and explains how to add one on hover", async () => {
    vi.mocked(voiceStatus).mockResolvedValue(STATUS)
    await render()
    const button = voiceButton()
    expect(button.dataset.voiceMode).toBe("unavailable")
    expect(button.getAttribute("aria-disabled")).toBe("true")
    expect(document.querySelector("[data-voice-mode-hint]")).toBeNull()

    await act(async () => {
      button.dispatchEvent(pointer("pointerover", "mouse"))
      button.dispatchEvent(new MouseEvent("mouseenter"))
      await Promise.resolve()
    })
    await act(() => vi.waitFor(() => {
      expect(document.querySelector("[data-voice-mode-hint]")).not.toBeNull()
    }))
    expect(document.activeElement).not.toBe(document.querySelector("[data-voice-mode-hint]"))
    expect(document.querySelector("[data-voice-mode-hint]")?.contains(document.activeElement)).toBe(false)
    const hint = document.querySelector("[data-voice-mode-hint]")
    expect(hint?.textContent).toContain("Voice Mode needs a Gemini API key")
    expect(hint?.textContent).toContain("Settings")
    expect(startVoice).not.toHaveBeenCalled()

    await act(async () => {
      document.querySelector<HTMLButtonElement>("[data-voice-open-settings]")?.click()
      await Promise.resolve()
    })
    expect(settingsSectionStore.get()).toBe("voice")
    expect(viewStore.get()).toBe("settings")
  })

  it("shows the hint when the disabled button is tapped on a touch screen", async () => {
    vi.mocked(voiceStatus).mockResolvedValue(STATUS)
    await render()
    await act(async () => {
      voiceButton().dispatchEvent(pointer("pointerover", "touch"))
      voiceButton().dispatchEvent(new MouseEvent("mouseenter"))
      await new Promise((resolve) => setTimeout(resolve, 0))
    })
    expect(document.querySelector("[data-voice-mode-hint]")).toBeNull()
    await act(async () => {
      voiceButton().click()
      await Promise.resolve()
    })
    expect(document.querySelector("[data-voice-mode-hint]")?.textContent).toContain("Gemini API key")
    expect(startVoice).not.toHaveBeenCalled()
  })

  it("runs the whole call inside the composer: status, heard words, mute, speaker and end", async () => {
    vi.mocked(voiceStatus).mockResolvedValue({ ...STATUS, configured: true })
    let emit: (event: VoiceEventDto) => void = () => undefined
    vi.mocked(startVoice).mockImplementation((_place, _bot, onEvent) => {
      emit = onEvent
      return Promise.resolve(41)
    })
    let chunk: (pcm: Uint8Array) => void = () => undefined
    const stop = vi.fn()
    vi.mocked(startCapture).mockImplementation(({ onChunk }) => {
      chunk = onChunk
      return Promise.resolve({ stop })
    })
    await render()
    const button = voiceButton()
    expect(button.dataset.voiceMode).toBe("ready")
    expect(button.hasAttribute("aria-disabled")).toBe(false)
    expect(status()).toBeNull()
    expect(halo().dataset.voiceHalo).toBe("idle")
    expect(host.querySelector("[data-voice-mic]")).toBeNull()

    await act(async () => {
      button.click()
      for (let i = 0; i < 4; i += 1) await Promise.resolve()
    })
    expect(startVoice).toHaveBeenCalledWith("host", 7, expect.any(Function))
    expect(status()?.dataset.voiceStatus).toBe("connecting")
    expect(status()?.textContent).toContain("Connecting to Gemini Live")
    expect(halo().dataset.voiceHalo).toBe("active")
    expect(host.querySelector("[data-voice-bar]")).toBeNull()

    act(() => {
      chunk(Uint8Array.from([1, 2, 3]))
      emit({ type: "live" })
      emit({ type: "transcript", speaker: "owner", text: " run the" })
      emit({ type: "transcript", speaker: "owner", text: " tests" })
    })
    expect(sendVoiceAudio).toHaveBeenCalledWith(41, "AQID")
    expect(status()?.dataset.voiceStatus).toBe("live")
    expect(status()?.textContent).toContain("Listening")
    expect(host.querySelector("[data-voice-heard]")?.textContent).toBe("run the tests")

    act(() => {
      emit({ type: "tool", name: "send_to_agent", running: true })
    })
    expect(status()?.textContent).toContain("Passing it to Pip")
    expect(host.querySelector("[data-voice-heard]")?.textContent).toBe("Talk to Pip…")
    act(() => {
      emit({ type: "tool", name: "send_to_agent", running: false })
      emit({ type: "audio", pcm: "AAAA" })
      emit({ type: "transcript", speaker: "agent", text: "On it." })
    })
    expect(status()?.textContent).toContain("Speaking")
    expect(voiceCallStore.get()?.said).toBe("On it.")
    act(() => {
      emit({ type: "turnComplete" })
    })
    expect(voiceCallStore.get()?.said).toBe("On it.")

    act(() => {
      emit({ type: "transcript", speaker: "agent", text: "Pip says the logs are clean." })
      emit({ type: "transcript", speaker: "owner", text: "great, and" })
    })
    expect(voiceCallStore.get()?.said).toBe("Pip says the logs are clean.")
    act(() => {
      emit({ type: "turnComplete" })
    })
    expect(voiceCallStore.get()?.said).toBe("")
    expect(host.querySelector("[data-voice-heard]")?.textContent).toBe("great, and")
    act(() => {
      emit({ type: "transcript", speaker: "agent", text: "Sure." })
      emit({ type: "turnComplete" })
    })
    expect(host.querySelector("[data-voice-heard]")?.textContent).toBe("Talk to Pip…")

    const mic = host.querySelector<HTMLButtonElement>("[data-voice-mic]")
    act(() => {
      mic?.click()
    })
    expect(mic?.getAttribute("aria-pressed")).toBe("true")
    const speaker = host.querySelector<HTMLButtonElement>("[data-voice-speaker]")
    act(() => {
      speaker?.click()
    })
    expect(speaker?.getAttribute("aria-pressed")).toBe("true")

    await act(async () => {
      host.querySelector<HTMLButtonElement>("[data-voice-end]")?.click()
      await Promise.resolve()
    })
    expect(hangupVoice).toHaveBeenCalledWith(41)
    expect(stop).toHaveBeenCalled()
    expect(status()).toBeNull()
    expect(host.querySelector("[data-voice-end]")).toBeNull()
    expect(halo().dataset.voiceHalo).toBe("idle")
  })

  it("grows the halo with the voice level without touching the orbit animation", async () => {
    vi.mocked(voiceStatus).mockResolvedValue({ ...STATUS, configured: true })
    let emit: (event: VoiceEventDto) => void = () => undefined
    vi.mocked(startVoice).mockImplementation((_place, _bot, onEvent) => {
      emit = onEvent
      return Promise.resolve(3)
    })
    vi.mocked(startCapture).mockResolvedValue({ stop: vi.fn() })
    await render()
    await act(async () => {
      voiceButton().click()
      for (let i = 0; i < 4; i += 1) await Promise.resolve()
    })
    act(() => {
      emit({ type: "live" })
    })
    const orbit = animations()
    expect(orbit.length).toBeGreaterThan(0)
    expect(orbit.every((animation) => animation.includes("bui-composer-loader-dash"))).toBe(true)
    const level = () => Number(halo().style.getPropertyValue("--voice-level"))
    runFrames(5)
    expect(level()).toBe(0)
    expect(halo().style.getPropertyValue("--voice-level")).toBe("0.000")

    act(() => {
      emit({ type: "audio", pcm: "AAAA" })
    })
    runFrames(3)
    const loud = level()
    expect(loud).toBeGreaterThan(0.3)
    runFrames(10)
    expect(level()).toBeGreaterThan(loud)
    expect(animations()).toEqual(orbit)

    act(() => {
      voiceCallStore.set({ ...(voiceCallStore.get() as VoiceCall), speaking: false, micLevel: 0 })
    })
    const peak = level()
    runFrames(1)
    expect(level()).toBeLessThan(peak)
    expect(level()).toBeGreaterThan(peak * 0.8)
    expect(animations()).toEqual(orbit)
    const aura = host.querySelector<HTMLElement>("[data-voice-aura]")
    expect(aura?.style.inset).toContain("var(--voice-level, 0)")
  })

  it("keeps the halo still when the system asks for reduced motion", async () => {
    vi.stubGlobal("matchMedia", (query: string) => ({ matches: query.includes("reduce") }))
    vi.mocked(voiceStatus).mockResolvedValue({ ...STATUS, configured: true })
    let emit: (event: VoiceEventDto) => void = () => undefined
    vi.mocked(startVoice).mockImplementation((_place, _bot, onEvent) => {
      emit = onEvent
      return Promise.resolve(4)
    })
    vi.mocked(startCapture).mockResolvedValue({ stop: vi.fn() })
    await render()
    await act(async () => {
      voiceButton().click()
      for (let i = 0; i < 4; i += 1) await Promise.resolve()
    })
    act(() => {
      emit({ type: "live" })
      emit({ type: "audio", pcm: "AAAA" })
    })
    runFrames(5)
    expect(frames).toHaveLength(0)
    expect(halo().style.getPropertyValue("--voice-level")).toBe("")
  })

  it("ends the call when its chat closes but not on a StrictMode remount", async () => {
    vi.mocked(voiceStatus).mockResolvedValue({ ...STATUS, configured: true })
    vi.mocked(startVoice).mockResolvedValue(12)
    vi.mocked(startCapture).mockResolvedValue({ stop: vi.fn() })
    await act(async () => {
      root.render(
        <StrictMode>
          <Composer />
        </StrictMode>,
      )
      await Promise.resolve()
    })
    await act(async () => {
      voiceButton().click()
      for (let i = 0; i < 6; i += 1) await Promise.resolve()
      await new Promise((resolve) => setTimeout(resolve, 0))
    })
    expect(voiceCallStore.get()?.phase).toBe("connecting")
    expect(hangupVoice).not.toHaveBeenCalled()

    act(() => {
      root.render(<VoiceModeButton agent="Pip" bot={7} place="host" />)
    })
    await act(() => new Promise((resolve) => setTimeout(resolve, 0)))
    expect(voiceCallStore.get()).toBeNull()
    expect(hangupVoice).toHaveBeenCalledWith(12)
  })

  it("keeps the reason inside the composer when the call fails", async () => {
    vi.mocked(voiceStatus).mockResolvedValue({ ...STATUS, configured: true })
    vi.mocked(startVoice).mockImplementation((_place, _bot, onEvent) => {
      queueMicrotask(() => {
        onEvent({ type: "ended", reason: "Gemini Live refused the setup: API key not valid." })
      })
      return Promise.resolve(5)
    })
    vi.mocked(startCapture).mockResolvedValue({ stop: vi.fn() })
    await render()
    await act(async () => {
      voiceButton().click()
      for (let i = 0; i < 6; i += 1) await Promise.resolve()
    })
    expect(status()?.dataset.voiceStatus).toBe("ended")
    expect(status()?.textContent).toContain("API key not valid")
    expect(host.querySelector("[data-voice-end]")).toBeNull()
    expect(halo().dataset.voiceHalo).toBe("idle")
    act(() => {
      host.querySelector<HTMLButtonElement>("[data-voice-dismiss]")?.click()
    })
    expect(status()).toBeNull()
  })

  it("says the microphone is blocked in plain words", async () => {
    vi.mocked(voiceStatus).mockResolvedValue({ ...STATUS, configured: true })
    vi.mocked(startVoice).mockResolvedValue(9)
    vi.mocked(startCapture).mockRejectedValue(new DOMException("denied", "NotAllowedError"))
    await render()
    await act(async () => {
      voiceButton().click()
      for (let i = 0; i < 6; i += 1) await Promise.resolve()
    })
    expect(status()?.textContent).toContain("Allow microphone access")
    expect(hangupVoice).toHaveBeenCalledWith(9)
  })
})

describe("spoken reply in the chat", () => {
  const call: VoiceCall = {
    place: "host",
    bot: 7,
    phase: "live",
    micMuted: false,
    agentMuted: false,
    speaking: true,
    micLevel: 0,
    agentLevel: 0,
    heard: "",
    said: "On it, checking the logs.",
    saidAfter: 10,
    fresh: false,
    sent: false,
    ownerLast: false,
    tool: null,
    error: null,
  }
  const owner = { id: 11, role: "user" as const, parts: [{ type: "text" as const, text: "check the logs" }], sentAtMs: 1 }
  const reply = { id: 12, role: "assistant" as const, parts: [{ type: "text" as const, text: "Logs are clean." }], sentAtMs: 2 }

  it("shows what Gemini says until the agent's own reply lands after it", () => {
    expect(voiceLine(call, [])).toBe("On it, checking the logs.")
    expect(voiceLine(call, [owner])).toBe("On it, checking the logs.")
    expect(voiceLine(call, [{ ...reply, id: 9 }])).toBe("On it, checking the logs.")
    expect(voiceLine(call, [owner, reply])).toBeNull()
    expect(voiceLine({ ...call, said: "  " }, [])).toBeNull()
    expect(voiceLine({ ...call, phase: "ended" }, [])).toBeNull()
    expect(voiceLine(null, [])).toBeNull()
  })
})
