import { renderToStaticMarkup } from "react-dom/server"
import { beforeEach, describe, expect, it, vi } from "vitest"

const mocks = vi.hoisted(() => ({ invoke: vi.fn() }))

vi.mock("@tauri-apps/api/core", () => ({ invoke: mocks.invoke, Channel: vi.fn() }))

import { STATUS } from "@/live-control/fixtures"
import { needsAttention } from "@/live-control/permissions"
import { INITIAL_VIEW, liveStore } from "@/live-control/store"

import { LIVE_CONTROL_LABEL, LiveControlSection, probeSummary } from "./live-control-section"

beforeEach(() => {
  mocks.invoke.mockReset()
  mocks.invoke.mockResolvedValue(null)
  liveStore.set(INITIAL_VIEW)
})

describe("Settings > Live Control", () => {
  it("waits for the status before showing the form", () => {
    const html = renderToStaticMarkup(<LiveControlSection />)
    expect(LIVE_CONTROL_LABEL).toBe("Live Control")
    expect(html).not.toContain("data-live-cerebras")
  })

  it("shows the Cerebras key, speed knob, instructions, local voice engines and permissions", () => {
    liveStore.set({
      ...INITIAL_VIEW,
      status: STATUS,
      permissions: { screenRecording: "granted", accessibility: "denied", microphone: "not_determined", speechRecognition: "granted" },
      voice: [
        { engine: "apple_on_device", state: "built_in" },
        { engine: "parakeet_tdt_v3", state: "not_downloaded" },
        { engine: "whisper_large_v3_turbo", state: "downloading", progress: 0.25 },
      ],
    })
    const html = renderToStaticMarkup(<LiveControlSection />)
    expect(html).toContain('value="litellm-cerebras-api-key"')
    expect(html).toContain("Test Cerebras latency")
    for (const label of ["Deliberate", "Balanced", "Fast", "Act", "Guide", "Español", "English", "Auto"]) expect(html).toContain(label)
    expect(html).toContain("Use Apple Mail for email.")
    expect(html).toContain('data-live-voice-engine="parakeet_tdt_v3"')
    expect(html).toContain("Download")
    expect(html).toContain("Downloading 25%")
    expect(html).toContain('data-live-permission="accessibility"')
    expect(html).toContain("Open System Settings")
    expect(html.toLowerCase()).not.toContain("mistral")
    expect(html).not.toMatch(/\bbots?\b/i)
  })

  it("summarizes a latency probe", () => {
    expect(probeSummary({ ok: true, model: "qwen-3.8-27b", serverMs: 41.6, wallMs: 205.2, availableModels: ["qwen-3.8-27b", "inkling-2-small"], error: null })).toBe(
      "42 ms on Cerebras, 205 ms round trip · qwen-3.8-27b, inkling-2-small",
    )
    expect(probeSummary({ ok: false, model: "qwen-3.8-27b", serverMs: null, wallMs: 0, availableModels: [], error: "Cerebras answered 401" })).toBe("Cerebras answered 401")
  })

  it("asks for attention only when a permission is missing", () => {
    expect(needsAttention(null)).toBe(false)
    expect(needsAttention({ screenRecording: "granted", accessibility: "granted", microphone: "granted", speechRecognition: "granted" })).toBe(false)
    expect(needsAttention({ screenRecording: "granted", accessibility: "denied", microphone: "granted", speechRecognition: "granted" })).toBe(true)
  })
})
