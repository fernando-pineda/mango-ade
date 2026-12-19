import { renderToStaticMarkup } from "react-dom/server"
import { beforeEach, describe, expect, it, vi } from "vitest"

const mocks = vi.hoisted(() => ({ invoke: vi.fn() }))

vi.mock("@tauri-apps/api/core", () => ({ invoke: mocks.invoke, Channel: vi.fn() }))

import { SETTINGS } from "@/live-control/fixtures"

import { LiveEngineGroup, localModelSummary } from "./live-engine-group"

beforeEach(() => {
  mocks.invoke.mockReset()
  mocks.invoke.mockResolvedValue(null)
})

describe("Settings > Live Control > Engine", () => {
  it("offers the local model first, with its status", () => {
    const html = renderToStaticMarkup(<LiveEngineGroup save={vi.fn()} settings={SETTINGS} />)
    expect(html).toContain("data-live-engine")
    expect(html).toContain("On this Mac")
    expect(html).toContain("Cerebras")
    expect(html).toContain("Local model")
  })

  it("hides the local rows when Cerebras plans", () => {
    const html = renderToStaticMarkup(<LiveEngineGroup save={vi.fn()} settings={{ ...SETTINGS, engine: "cerebras" }} />)
    expect(html).not.toContain("Local model")
  })

  it("summarizes where the model is", () => {
    expect(localModelSummary(null).label).toBe("Checking")
    expect(localModelSummary({ found: false, running: false, server: null, model: null, reason: "llama-server was not found" })).toEqual({
      label: "Not found",
      detail: "llama-server was not found",
      ready: false,
    })
    expect(localModelSummary({ found: true, running: false, server: "/opt/llama-server", model: "/models/mango-live-v1-Q4_K_M.gguf", reason: null })).toEqual({
      label: "Ready",
      detail: "/models/mango-live-v1-Q4_K_M.gguf",
      ready: true,
    })
    expect(localModelSummary({ found: true, running: true, server: "/opt/llama-server", model: "/models/mango-live-v1-Q4_K_M.gguf", reason: null }).label).toBe("Running")
  })
})