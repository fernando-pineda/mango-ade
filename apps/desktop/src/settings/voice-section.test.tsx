// @vitest-environment jsdom
import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest"

vi.mock("@/bots/voice-ipc", () => ({
  voiceStatus: vi.fn(),
  setVoiceSettings: vi.fn(),
}))

vi.mock("@/lib/ipc", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/ipc")>()),
  vaultEntries: vi.fn(),
  addVaultEntry: vi.fn(() => Promise.resolve()),
  updateVaultEntry: vi.fn(() => Promise.resolve()),
  deleteVaultEntry: vi.fn(() => Promise.resolve()),
}))

import { voiceStatus, type VoiceStatus } from "@/bots/voice-ipc"
import { voiceStatusStore } from "@/bots/voice-store"
import { addVaultEntry, deleteVaultEntry, updateVaultEntry, vaultEntries } from "@/lib/ipc"
import { placesStore } from "@/state/places"

import { VoiceSection } from "./voice-section"

const KEY = "AIza-secret-test-key"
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

async function settle() {
  for (let i = 0; i < 8; i += 1) await Promise.resolve()
}

function keyInput(): HTMLInputElement {
  const input = host.querySelector<HTMLInputElement>('input[type="password"]')
  if (input === null) throw new Error("no key input")
  return input
}

async function type(value: string) {
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(keyInput(), value)
    keyInput().dispatchEvent(new Event("input", { bubbles: true }))
    await settle()
  })
}

async function press(selector: string) {
  await act(async () => {
    host.querySelector<HTMLButtonElement>(selector)?.click()
    await settle()
  })
}

beforeAll(() => {
  globalThis.ResizeObserver = class {
    observe() {}
    disconnect() {}
    unobserve() {}
  }
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
})

beforeEach(async () => {
  vi.clearAllMocks()
  voiceStatusStore.set(new Map())
  placesStore.set({
    places: [{ place: "host", label: "vps", status: { kind: "connected", daemonVersion: "2.9.0", display: false }, sessions: [] }],
    sessions: new Map(),
    displays: new Set(),
  })
  host = document.createElement("div")
  document.body.append(host)
  root = createRoot(host)
  vi.mocked(voiceStatus).mockResolvedValue(STATUS)
  vi.mocked(vaultEntries).mockResolvedValue([])
  await act(async () => {
    root.render(<VoiceSection />)
    await settle()
  })
})

afterEach(() => {
  act(() => {
    root.unmount()
  })
  host.remove()
})

describe("Voice Mode settings", () => {
  it("saves a new key to the vault entry, then shows it as configured without echoing it", async () => {
    const group = () => host.querySelector<HTMLElement>("[data-voice-place=host]")
    expect(group()?.dataset.voiceConfigured).toBe("false")
    expect(host.textContent).toContain("not configured")
    await type(`  ${KEY} `)
    vi.mocked(voiceStatus).mockResolvedValue({ ...STATUS, configured: true })
    await press("[data-voice-save-key]")
    expect(addVaultEntry).toHaveBeenCalledWith("host", expect.objectContaining({ name: "gemini-api-key", password: KEY }))
    expect(updateVaultEntry).not.toHaveBeenCalled()
    expect(group()?.dataset.voiceConfigured).toBe("true")
    expect(keyInput().value).toBe("")
    expect(host.innerHTML).not.toContain(KEY)
  })

  it("replaces an existing key in place and removes it on request", async () => {
    vi.mocked(voiceStatus).mockResolvedValue({ ...STATUS, configured: true })
    await act(async () => {
      root.render(<VoiceSection key="again" />)
      await settle()
    })
    vi.mocked(vaultEntries).mockResolvedValue([{ name: "gemini-api-key", user: "", note: "" }])
    await type("AIza-replacement")
    await press("[data-voice-save-key]")
    expect(updateVaultEntry).toHaveBeenCalledWith("host", "gemini-api-key", expect.objectContaining({ password: "AIza-replacement" }))
    expect(addVaultEntry).not.toHaveBeenCalled()

    vi.mocked(voiceStatus).mockResolvedValue(STATUS)
    await press("[data-voice-remove-key]")
    expect(deleteVaultEntry).toHaveBeenCalledWith("host", "gemini-api-key")
    expect(host.querySelector<HTMLElement>("[data-voice-place=host]")?.dataset.voiceConfigured).toBe("false")
  })

  it("keeps Save off until a key is typed", async () => {
    expect(host.querySelector<HTMLButtonElement>("[data-voice-save-key]")?.disabled).toBe(true)
    await type("   ")
    expect(host.querySelector<HTMLButtonElement>("[data-voice-save-key]")?.disabled).toBe(true)
  })
})
