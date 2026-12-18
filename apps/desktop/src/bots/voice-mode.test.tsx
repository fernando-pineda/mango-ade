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
import { VoiceModeBar, VoiceModeButton } from "./voice-mode"
import { endVoiceMode, voiceCallStore, voiceStatusStore } from "./voice-store"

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

async function render() {
  await act(async () => {
    root.render(
      <>
        <VoiceModeBar agent="Pip" bot={7} place="host" />
        <VoiceModeButton agent="Pip" bot={7} place="host" />
      </>,
    )
    await Promise.resolve()
  })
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

  it("starts Voice Mode with a key and drives the voice bar through a live call", async () => {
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

    await act(async () => {
      button.click()
      for (let i = 0; i < 4; i += 1) await Promise.resolve()
    })
    expect(startVoice).toHaveBeenCalledWith("host", 7, expect.any(Function))
    const bar = () => host.querySelector<HTMLElement>("[data-voice-bar]")
    expect(bar()?.dataset.voicePhase).toBe("connecting")
    expect(bar()?.textContent).toContain("Connecting to Gemini Live")

    act(() => {
      chunk(Uint8Array.from([1, 2, 3]))
      emit({ type: "live" })
      emit({ type: "transcript", speaker: "owner", text: "run the" })
      emit({ type: "transcript", speaker: "owner", text: " tests" })
    })
    expect(sendVoiceAudio).toHaveBeenCalledWith(41, "AQID")
    expect(bar()?.dataset.voicePhase).toBe("live")
    expect(bar()?.textContent).toContain("Listening")
    expect(bar()?.querySelector("[data-voice-transcript]")?.textContent).toBe("run the tests")

    act(() => {
      emit({ type: "tool", name: "send_to_agent", running: true })
    })
    expect(bar()?.textContent).toContain("Passing it to Pip")
    act(() => {
      emit({ type: "tool", name: "send_to_agent", running: false })
      emit({ type: "audio", pcm: "AAAA" })
      emit({ type: "transcript", speaker: "agent", text: "Sent it over." })
    })
    expect(bar()?.textContent).toContain("Speaking")
    expect(bar()?.querySelector("[data-voice-transcript]")?.textContent).toBe("Sent it over.")

    const mic = bar()?.querySelector<HTMLButtonElement>("[data-voice-mic]")
    act(() => {
      mic?.click()
    })
    expect(mic?.getAttribute("aria-pressed")).toBe("true")
    expect(voiceButton().getAttribute("aria-pressed")).toBe("true")

    await act(async () => {
      bar()?.querySelector<HTMLButtonElement>("[data-voice-end]")?.click()
      await Promise.resolve()
    })
    expect(hangupVoice).toHaveBeenCalledWith(41)
    expect(stop).toHaveBeenCalled()
    expect(bar()).toBeNull()
  })

  it("ends the call when its chat closes but not on a StrictMode remount", async () => {
    vi.mocked(voiceStatus).mockResolvedValue({ ...STATUS, configured: true })
    vi.mocked(startVoice).mockResolvedValue(12)
    vi.mocked(startCapture).mockResolvedValue({ stop: vi.fn() })
    await act(async () => {
      root.render(
        <StrictMode>
          <VoiceModeBar agent="Pip" bot={7} place="host" />
          <VoiceModeButton agent="Pip" bot={7} place="host" />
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

  it("keeps the reason on screen when the call fails", async () => {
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
    const bar = host.querySelector<HTMLElement>("[data-voice-bar]")
    expect(bar?.dataset.voicePhase).toBe("ended")
    expect(bar?.textContent).toContain("API key not valid")
    act(() => {
      bar?.querySelector<HTMLButtonElement>('[aria-label="Dismiss"]')?.click()
    })
    expect(host.querySelector("[data-voice-bar]")).toBeNull()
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
    expect(host.querySelector("[data-voice-bar]")?.textContent).toContain("Allow microphone access")
    expect(hangupVoice).toHaveBeenCalledWith(9)
  })
})
