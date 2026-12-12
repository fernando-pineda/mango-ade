import { renderToStaticMarkup } from "react-dom/server"
import { beforeEach, describe, expect, it, vi } from "vitest"

const mocks = vi.hoisted(() => ({ invoke: vi.fn() }))

vi.mock("@tauri-apps/api/core", () => ({ invoke: mocks.invoke, Channel: vi.fn() }))
vi.mock("@tauri-apps/api/event", () => ({ listen: vi.fn(() => Promise.resolve(() => {})) }))

import type { CustomComponent } from "@/bots/ipc"
import { botsStore } from "@/bots/store"
import type { PlaceSnapshot } from "@/lib/ipc"

import { readProps } from "./custom-component-editor"
import CustomComponentsPanel from "./custom-components-panel"
import { customComponentsStore, enableCustomComponent, loadCustomComponents, removeCustomComponent, specOf, storeCustomComponent } from "./custom-components-store"

const HOST: PlaceSnapshot = { place: "host", label: "vps", status: { kind: "connected", daemonVersion: "2.5.0", display: false }, sessions: [] }

const DEPLOY: CustomComponent = {
  slug: "deploy-status",
  name: "Deploy status",
  description: "One deploy with checks",
  props: [{ name: "service", kind: "text", required: true, description: "" }],
  template: '{"type":"text","text":"{{service}}"}',
  sampleData: '{"service":"api"}',
  enabled: true,
  createdByBot: 2,
  createdAtMs: 1,
  updatedAtMs: 2,
}

const MINE: CustomComponent = { ...DEPLOY, slug: "standup", name: "Standup", description: "", createdByBot: null, enabled: false }

describe("Custom components in Settings > Generative UI", () => {
  beforeEach(() => {
    mocks.invoke.mockReset()
    customComponentsStore.set(new Map())
    botsStore.set(new Map([["host", { bots: [{ bot: { id: 2, spec: { name: "Kinal", avatar: { shape: "mug", color: "#f60" }, provider: "claude", model: null, effort: null, soul: "", instructions: "", extra_args: "" } }, replying: false }], providers: null, error: null, providersError: null }]]))
  })

  it("lists every component with its slug, creator and enabled switch", async () => {
    mocks.invoke.mockResolvedValueOnce([DEPLOY, MINE])
    await loadCustomComponents("host")
    expect(mocks.invoke).toHaveBeenCalledWith("custom_components", { place: "host" })
    const html = renderToStaticMarkup(<CustomComponentsPanel places={[HOST]} />)
    expect(html).toContain('data-custom-component="deploy-status"')
    expect(html).toContain("Created by Kinal")
    expect(html).toContain('data-custom-component="standup"')
    expect(html).toContain("Created by you")
    expect(html).toContain('aria-label="Deploy status enabled"')
    expect(html).toContain('aria-label="Edit Standup"')
  })

  it("saves through the daemon and keeps the list sorted", async () => {
    customComponentsStore.set(new Map([["host", { components: [DEPLOY], error: null }]]))
    mocks.invoke.mockResolvedValueOnce(MINE)
    await storeCustomComponent("host", specOf(MINE), null)
    expect(mocks.invoke).toHaveBeenCalledWith("save_custom_component", { place: "host", spec: specOf(MINE), baseUpdatedAtMs: null })
    expect(customComponentsStore.get().get("host")?.components?.map((component) => component.slug)).toEqual(["deploy-status", "standup"])
    mocks.invoke.mockResolvedValueOnce(undefined)
    await removeCustomComponent("host", "deploy-status")
    expect(mocks.invoke).toHaveBeenCalledWith("delete_custom_component", { place: "host", slug: "deploy-status" })
    expect(customComponentsStore.get().get("host")?.components).toEqual([MINE])
  })

  it("toggles a component with its own request so a stale row cannot overwrite an edit", async () => {
    customComponentsStore.set(new Map([["host", { components: [DEPLOY], error: null }]]))
    mocks.invoke.mockResolvedValueOnce({ ...DEPLOY, enabled: false, updatedAtMs: 9 })
    await enableCustomComponent("host", "deploy-status", false)
    expect(mocks.invoke).toHaveBeenCalledWith("set_custom_component_enabled", { place: "host", slug: "deploy-status", enabled: false })
    expect(customComponentsStore.get().get("host")?.components?.[0]).toMatchObject({ enabled: false, updatedAtMs: 9 })
  })

  it("keeps the newest list when loads overlap and shows a reload failure above the list", async () => {
    let first: (value: unknown) => void = () => {}
    mocks.invoke.mockImplementationOnce(() => new Promise((resolve) => { first = resolve }))
    mocks.invoke.mockResolvedValueOnce([MINE])
    const older = loadCustomComponents("host")
    await loadCustomComponents("host")
    first([DEPLOY])
    await older
    expect(customComponentsStore.get().get("host")?.components).toEqual([MINE])
    mocks.invoke.mockRejectedValueOnce("offline")
    await loadCustomComponents("host")
    const html = renderToStaticMarkup(<CustomComponentsPanel places={[HOST]} />)
    expect(html).toContain("offline")
    expect(html).toContain('data-custom-component="standup"')
  })

  it("shows a daemon that cannot list components as an inline error", async () => {
    mocks.invoke.mockRejectedValueOnce("Update the daemon on host to manage custom components.")
    await loadCustomComponents("host")
    const html = renderToStaticMarkup(<CustomComponentsPanel places={[HOST]} />)
    expect(html).toContain("Update the daemon on host to manage custom components.")
  })

  it("says so when there is nothing yet or no machine", () => {
    customComponentsStore.set(new Map([["host", { components: [], error: null }]]))
    expect(renderToStaticMarkup(<CustomComponentsPanel places={[HOST]} />)).toContain("No custom components yet")
    expect(renderToStaticMarkup(<CustomComponentsPanel places={[]} />)).toContain("No machine is connected")
  })

  it("reads props as a typed JSON list", () => {
    expect(readProps('[{"name":"service","kind":"text"}]')).toEqual({ props: [{ name: "service", kind: "text", required: false, description: "" }] })
    expect(readProps('[{"name":"service","kind":"html"}]')).toHaveProperty("error")
    expect(readProps("[")).toHaveProperty("error")
  })
})
