// @vitest-environment jsdom
import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

const settings = vi.hoisted((): { value: unknown } => ({ value: null }))

vi.mock("open-bot-avatar/dom", () => ({
  mountAvatar: () => ({ update: () => {}, destroy: () => {} }),
}))

vi.mock("@tauri-apps/api/core", () => ({
  invoke: vi.fn((command: string) => (command === "settings" ? Promise.resolve(settings.value) : new Promise(() => {}))),
  isTauri: () => false,
  Channel: vi.fn(),
  addPluginListener: vi.fn(),
  convertFileSrc: (path: string, protocol: string) => protocol + "://localhost/" + path,
}))

vi.mock("@tauri-apps/api/event", () => ({ listen: vi.fn(() => new Promise(() => {})) }))

import type { PlaceSnapshot } from "@/lib/ipc"
import { placesStore } from "@/state/places"
import { viewStore } from "@/state/view"

import { MobileApp } from "./mobile-app"

const HOST = { place: "host", label: "vps", status: { kind: "connected", daemonVersion: "2.7.0", display: false }, sessions: [] } as unknown as PlaceSnapshot
const CONFIGURED = {
  host: { address: "100.64.0.7", name: "vps" },
  hosts: [{ id: "host", address: "100.64.0.7", name: "vps" }],
  hostError: null,
  localRemoteAccess: false,
  skillFolders: [],
  appVersion: "2.7.0",
  protocolVersion: 22,
}

function stubTablet(matches: boolean) {
  window.matchMedia = (query: string) =>
    ({ matches, media: query, addEventListener: () => undefined, removeEventListener: () => undefined }) as unknown as MediaQueryList
}

describe("mobile app shell", () => {
  let root: Root
  let host: HTMLDivElement

  beforeEach(() => {
    ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
    globalThis.ResizeObserver = class {
      observe() {}
      unobserve() {}
      disconnect() {}
    }
    settings.value = CONFIGURED
    placesStore.set({ places: [HOST], sessions: new Map(), displays: new Set() })
    host = document.createElement("div")
    document.body.append(host)
    root = createRoot(host)
  })

  afterEach(() => {
    act(() => {
      root.unmount()
    })
    host.remove()
    Reflect.deleteProperty(window, "matchMedia")
  })

  const render = async (view: "vault" | "terminals" = "vault") => {
    await act(async () => {
      root.render(<MobileApp />)
      await new Promise((resolve) => setTimeout(resolve, 0))
    })
    act(() => {
      viewStore.set(view)
    })
  }
  const toggle = () => {
    act(() => {
      host.querySelector<HTMLButtonElement>("[data-mobile-drawer-toggle]")?.click()
    })
  }
  const rail = () => host.querySelector("[data-mobile-sidebar-rail]")
  const overlay = () => host.querySelector("[data-mobile-drawer-panel]")

  it("keeps a persistent rail beside the view on tablets and collapses it from the header", async () => {
    stubTablet(true)
    await render()
    expect(host.querySelector('[data-mobile-layout="tablet"]')).not.toBeNull()
    expect(rail()).not.toBeNull()
    expect(host.querySelector('[data-screen="mobile-vault"]')).not.toBeNull()

    toggle()
    expect(rail()).toBeNull()
    expect(overlay()).toBeNull()

    toggle()
    expect(rail()).not.toBeNull()
  })

  it("keeps the rail open after picking a section", async () => {
    stubTablet(true)
    await render()
    act(() => {
      host.querySelector<HTMLButtonElement>('[data-mobile-nav="settings"]')?.click()
    })
    expect(viewStore.get()).toBe("settings")
    expect(rail()).not.toBeNull()
  })

  it("opens the slide-over drawer on phones", async () => {
    stubTablet(false)
    await render()
    expect(host.querySelector('[data-mobile-layout="phone"]')).not.toBeNull()
    expect(rail()).toBeNull()
    toggle()
    expect(overlay()).not.toBeNull()
  })

  it("hides the rail while the first Host is being set up", async () => {
    stubTablet(true)
    settings.value = { ...CONFIGURED, host: null, hosts: [] }
    placesStore.set({ places: [], sessions: new Map(), displays: new Set() })
    await render("terminals")
    expect(host.querySelector('[data-screen="mobile-host-setup"]')).not.toBeNull()
    expect(rail()).toBeNull()
  })
})
