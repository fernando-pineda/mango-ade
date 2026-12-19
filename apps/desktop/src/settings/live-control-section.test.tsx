import { renderToStaticMarkup } from "react-dom/server"
import { beforeEach, describe, expect, it, vi } from "vitest"

const mocks = vi.hoisted(() => ({ invoke: vi.fn() }))

vi.mock("@tauri-apps/api/core", () => ({ invoke: mocks.invoke, Channel: vi.fn() }))

import { STATUS } from "@/live-control/fixtures"
import { INITIAL_VIEW, liveStore, type LiveView } from "@/live-control/store"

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
      voice: [{ engine: "whisper_large_v3_turbo", state: "downloading", progress: 0.25 }],
    })
    const html = renderToStaticMarkup(<LiveControlSection />)
    expect(html).toContain('value="litellm-cerebras-api-key"')
    expect(html).toContain("Test Cerebras latency")
    for (const label of ["Deliberate", "Balanced", "Fast", "Act", "Guide", "Español", "English", "Auto", "Reasoning", "Max", "Show in Finder"]) expect(html).toContain(label)
    expect(html).not.toContain("Safety guard")
    expect(html).toContain("Use Apple Mail for email.")
    expect(html).toContain('data-live-voice-engine="whisper_large_v3_turbo"')
    expect(html).toContain("Download")
    expect(html).toContain("Downloading 25%")
    expect(html).toContain('data-live-permission="accessibility"')
    expect(html).toContain("Open System Settings")
    expect(html.match(/>Grant</g)).toHaveLength(2)
    expect(html).toContain(">Cancel<")
    expect(html.toLowerCase()).not.toContain("mistral")
    expect(html).not.toMatch(/\bbots?\b/i)
  })

  it("summarizes a latency probe", () => {
    expect(probeSummary({ ok: true, model: "qwen-3.8-27b", serverMs: 41.6, wallMs: 205.2, availableModels: ["qwen-3.8-27b", "inkling-2-small"], error: null })).toBe(
      "42 ms on Cerebras, 205 ms round trip · qwen-3.8-27b, inkling-2-small",
    )
    expect(probeSummary({ ok: false, model: "qwen-3.8-27b", serverMs: null, wallMs: 0, availableModels: [], error: "Cerebras answered 401" })).toBe("Cerebras answered 401")
  })

  it("offers Retry after a failed download and Delete for a ready model", () => {
    const render = (voice: LiveView["voice"]) => {
      liveStore.set({
        ...INITIAL_VIEW,
        status: STATUS,
        permissions: { screenRecording: "granted", accessibility: "granted", microphone: "granted", speechRecognition: "granted" },
        voice,
      })
      return renderToStaticMarkup(<LiveControlSection />)
    }
    const failed = render([{ engine: "whisper_large_v3_turbo", state: "unavailable", reason: "The network connection was lost." }])
    expect(failed).toContain(">Retry<")
    expect(failed).toContain("The network connection was lost.")
    expect(failed).not.toContain(">Grant<")
    const ready = render([{ engine: "whisper_large_v3_turbo", state: "ready" }])
    expect(ready).toContain(">Delete<")
    expect(ready).not.toContain(">Download<")
  })
})
