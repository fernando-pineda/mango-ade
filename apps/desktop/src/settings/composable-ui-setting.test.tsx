import { renderToStaticMarkup } from "react-dom/server"
import { beforeEach, describe, expect, it, vi } from "vitest"

const mocks = vi.hoisted(() => ({ invoke: vi.fn() }))

vi.mock("@tauri-apps/api/core", () => ({ invoke: mocks.invoke, Channel: vi.fn() }))

import type { PlaceSnapshot } from "@/lib/ipc"

import { COMPOSABLE_UI_LABEL, ComposableUiSetting, composableUiStore, loadComposableUi, saveComposableUi } from "./composable-ui-setting"

const HOST: PlaceSnapshot = { place: "host", label: "vps", status: { kind: "connected", daemonVersion: "2.0.0", display: false }, sessions: [] }

function checkbox(html: string) {
  return html.slice(html.indexOf('data-composable-ui="host"'))
}

describe("Composable chat UI setting", () => {
  beforeEach(() => {
    mocks.invoke.mockReset()
    composableUiStore.set(new Map())
  })

  it("matches the label the mango skill documents", () => {
    expect(COMPOSABLE_UI_LABEL).toBe("Composable chat UI")
  })

  it("loads the setting with bot_settings and shows a checked BoardUI checkbox", async () => {
    expect(renderToStaticMarkup(<ComposableUiSetting places={[HOST]} />)).toContain("Composable chat UI")

    mocks.invoke.mockResolvedValueOnce({ composableUiEnabled: true })
    await loadComposableUi("host")
    expect(mocks.invoke).toHaveBeenCalledWith("bot_settings", { place: "host" })

    const html = checkbox(renderToStaticMarkup(<ComposableUiSetting places={[HOST]} />))
    expect(html).toContain('type="checkbox"')
    expect(html).toContain("checked")
    expect(html).toContain('aria-label="Composable chat UI on vps"')
  })

  it("toggles it off with set_bot_settings and keeps what the daemon stored", async () => {
    mocks.invoke.mockResolvedValueOnce({ composableUiEnabled: false })
    await saveComposableUi("host", false)
    expect(mocks.invoke).toHaveBeenCalledWith("set_bot_settings", { place: "host", settings: { composableUiEnabled: false } })
    expect(composableUiStore.get().get("host")).toEqual({ enabled: false, saving: false, error: null })
    expect(checkbox(renderToStaticMarkup(<ComposableUiSetting places={[HOST]} />))).not.toContain("checked")
  })

  it("shows a failure without losing the last known value", async () => {
    mocks.invoke.mockResolvedValueOnce({ composableUiEnabled: true })
    await loadComposableUi("host")
    mocks.invoke.mockRejectedValueOnce("daemon offline")
    await saveComposableUi("host", false)
    expect(composableUiStore.get().get("host")).toEqual({ enabled: true, saving: false, error: "Could not save: daemon offline" })
    expect(renderToStaticMarkup(<ComposableUiSetting places={[HOST]} />)).toContain("Could not save: daemon offline")
  })
})
