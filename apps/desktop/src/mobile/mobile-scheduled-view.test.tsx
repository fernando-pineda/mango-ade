// @vitest-environment jsdom
import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

vi.mock("open-bot-avatar/dom", () => ({
  mountAvatar: () => ({ update: () => {}, destroy: () => {} }),
}))

vi.mock("@tauri-apps/api/core", () => ({
  invoke: vi.fn(() => new Promise(() => {})),
}))

import type { PlaceSnapshot } from "@/lib/ipc"
import { placesStore } from "@/state/places"

import { MobileScheduledView } from "./mobile-scheduled-view"

const HOST = { place: "host", label: "vps", status: { kind: "connected", daemonVersion: "2.7.0", display: false }, sessions: [] } as unknown as PlaceSnapshot

function stubTablet(matches: boolean) {
  window.matchMedia = (query: string) =>
    ({ matches, media: query, addEventListener: () => undefined, removeEventListener: () => undefined }) as unknown as MediaQueryList
}

describe("mobile Scheduled view", () => {
  let root: Root
  let host: HTMLDivElement

  beforeEach(() => {
    ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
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

  const render = (places: readonly PlaceSnapshot[] = [HOST]) => {
    act(() => {
      root.render(<MobileScheduledView places={places} onOpenDrawer={() => {}} />)
    })
  }

  it("opens straight into the scheduled tasks with no board, columns or new task button", () => {
    stubTablet(false)
    render()
    expect(host.querySelector("header")?.textContent).toContain("Scheduled")
    expect(host.querySelector("[data-scheduled-panel]")).not.toBeNull()
    expect(host.querySelector('[aria-label="New task"]')).toBeNull()
  })

  it("asks for a machine when none is connected", () => {
    stubTablet(false)
    render([])
    expect(host.querySelector("[data-scheduled-panel]")).toBeNull()
    expect(host.textContent).toContain("Connect a machine to see its scheduled tasks.")
  })
})
