import { renderToStaticMarkup } from "react-dom/server"
import { describe, expect, it, vi } from "vitest"

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }))
vi.mock("@tauri-apps/api/event", () => ({ listen: vi.fn(() => Promise.resolve(() => {})) }))

import type { DictationStatus } from "@/dictation/ipc"

import { DictationSection } from "./dictation-section"

function sampleStatus(overrides?: Partial<DictationStatus>): DictationStatus {
  return {
    config: {
      enabled: true,
      hotkey: { kind: "modifier", key: "rightOption" },
      engine: "local",
      localModel: "parakeetTdtV3Int8",
      idleUnloadSecs: 120,
      cloud: {
        provider: "groq",
        model: "whisper-large-v3-turbo",
        baseUrl: "",
        hasApiKey: false,
        apiKeyHint: null,
        language: null,
      },
      autoPaste: true,
      showOverlay: true,
      inputDevice: null,
    },
    model: {
      id: "parakeetTdtV3Int8",
      name: "Parakeet TDT 0.6B v3 (INT8)",
      downloaded: false,
      loaded: false,
      downloading: false,
      diskBytes: 0,
      approxTotalBytes: 670_434_000,
    },
    permissions: {
      supported: true,
      microphone: "granted",
      accessibility: "denied",
      inputMonitoring: "notDetermined",
    },
    inputDevices: [{ id: "builtin-mic", name: "MacBook Pro Microphone", isDefault: true }],
    phase: "idle",
    hotkeyError: null,
    ...overrides,
  }
}

describe("DictationSection", () => {
  it("renders local Parakeet model card, hotkey presets, and macOS permissions using Rift primitives", () => {
    const html = renderToStaticMarkup(<DictationSection initialStatus={sampleStatus()} />)

    expect(html).toContain("Dictation")
    expect(html).toContain("Right ⌥")
    expect(html).toContain("Fn / Globe")
    expect(html).toContain("Right ⌘")
    expect(html).toContain("Right ⌃")
    expect(html).toContain("Record shortcut")
    expect(html).toContain("Hold to speak, release to paste.")
    expect(html).toContain("Parakeet TDT 0.6B v3 (INT8)")
    expect(html).toContain("Not downloaded")
    expect(html).toContain("Unload from memory")
    expect(html).toContain(">After 2 minutes<")
    expect(html).toContain(">System default<")
    expect(html).not.toContain(">__default__<")
    expect(html).toContain("Auto-paste at cursor")
    expect(html).toContain("Floating indicator")
    expect(html).toContain("macOS permissions")
    expect(html).toContain("Granted")
    expect(html).toContain("Required")
    expect(html).toContain("Not set")
    expect(html).not.toContain("halo-input")
    expect(html).not.toContain("halo-button")
  })

  it("renders cloud provider form with saved masked key hint and never leaks secrets", () => {
    const base = sampleStatus()
    const html = renderToStaticMarkup(
      <DictationSection
        initialStatus={sampleStatus({
          config: {
            ...base.config,
            engine: "cloud",
            cloud: {
              provider: "custom",
              model: "whisper-1",
              baseUrl: "https://stt.internal.example/v1",
              hasApiKey: true,
              apiKeyHint: "gsk_•••9876",
              language: "es",
            },
          },
        })}
      />,
    )

    expect(html).toContain("data-cloud-panel")
    expect(html).toContain("Base URL")
    expect(html).toContain("https://stt.internal.example/v1")
    expect(html).toContain("Custom (OpenAI-compatible)")
    expect(html).toContain("Spanish")
    expect(html).toContain("Saved (gsk_•••9876)")
    expect(html).toMatch(/<input[^>]*name="cloudModel"/)
    expect(html).toMatch(/<input[^>]*name="cloudApiKey"[^>]*type="password"|<input[^>]*type="password"[^>]*name="cloudApiKey"/)
    expect(html).toContain('aria-label="Show API key"')
    expect(html).toContain("Test")
    expect(html).not.toContain("halo-input")
  })

  it("shows Loaded in RAM badge when local model is active in memory", () => {
    const base = sampleStatus()
    const html = renderToStaticMarkup(
      <DictationSection
        initialStatus={sampleStatus({
          model: {
            ...base.model,
            downloaded: true,
            loaded: true,
            diskBytes: 670_434_000,
          },
        })}
      />,
    )

    expect(html).toContain("Loaded in RAM")
    expect(html).toContain("Delete")
  })
})
