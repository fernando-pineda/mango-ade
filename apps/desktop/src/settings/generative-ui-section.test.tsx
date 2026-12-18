import { renderToStaticMarkup } from "react-dom/server"
import { beforeEach, describe, expect, it, vi } from "vitest"

const mocks = vi.hoisted(() => ({ invoke: vi.fn() }))

vi.mock("@tauri-apps/api/core", () => ({ invoke: mocks.invoke, Channel: vi.fn() }))

import type { PlaceSnapshot } from "@/lib/ipc"
import { placesStore } from "@/state/places"

import { GENERATIVE_UI_CATALOG, GENERATIVE_UI_LABEL, GenerativeUiSection, generativeUiStore, loadGenerativeUi, saveGenerativeUi } from "./generative-ui-section"

const HOST: PlaceSnapshot = { place: "host", label: "vps", status: { kind: "connected", daemonVersion: "2.0.0", display: false }, sessions: [] }

function row(html: string) {
  return html.slice(html.indexOf('data-generative-ui="host"'), html.indexOf("data-generative-ui-catalog"))
}

describe("Generative UI settings section", () => {
  beforeEach(() => {
    mocks.invoke.mockReset()
    generativeUiStore.set(new Map())
    placesStore.set({ ...placesStore.get(), places: [HOST] })
  })

  it("matches the label the mango skill documents", () => {
    expect(GENERATIVE_UI_LABEL).toBe("Generative UI")
  })

  it("loads the per-machine setting with bot_settings and shows an on switch", async () => {
    mocks.invoke.mockResolvedValueOnce({ generativeUiEnabled: true })
    await loadGenerativeUi("host")
    expect(mocks.invoke).toHaveBeenCalledWith("bot_settings", { place: "host" })
    const html = row(renderToStaticMarkup(<GenerativeUiSection />))
    expect(html).toContain('role="switch"')
    expect(html).toContain("checked")
    expect(html).toContain('aria-label="Generative UI on vps"')
  })

  it("toggles it off with set_bot_settings and keeps what the daemon stored", async () => {
    mocks.invoke.mockResolvedValueOnce({ generativeUiEnabled: false })
    await saveGenerativeUi("host", false)
    expect(mocks.invoke).toHaveBeenCalledWith("set_bot_settings", { place: "host", settings: { generativeUiEnabled: false } })
    expect(generativeUiStore.get().get("host")).toEqual({ enabled: false, saving: false, error: null })
    expect(row(renderToStaticMarkup(<GenerativeUiSection />))).not.toContain("checked")
  })

  it("shows a failure without losing the last known value", async () => {
    mocks.invoke.mockResolvedValueOnce({ generativeUiEnabled: true })
    await loadGenerativeUi("host")
    mocks.invoke.mockRejectedValueOnce("daemon offline")
    await saveGenerativeUi("host", false)
    expect(generativeUiStore.get().get("host")).toEqual({ enabled: true, saving: false, error: "Could not save: daemon offline" })
    expect(renderToStaticMarkup(<GenerativeUiSection />)).toContain("Could not save: daemon offline")
  })

  it("lists every component kind agents can render in the catalog", () => {
    const html = renderToStaticMarkup(<GenerativeUiSection />)
    for (const kind of ["image", "carousel", "video", "metrics", "table", "chart", "progress", "callout", "weather", "places_map", "questionnaire", "ui_options"]) {
      expect(html).toContain(`data-generative-ui-kind="${kind}"`)
    }
    expect(GENERATIVE_UI_CATALOG).toHaveLength(12)
  })

  it("says so when no machine is connected", () => {
    placesStore.set({ ...placesStore.get(), places: [] })
    expect(renderToStaticMarkup(<GenerativeUiSection />)).toContain("No machine is connected")
  })
})
