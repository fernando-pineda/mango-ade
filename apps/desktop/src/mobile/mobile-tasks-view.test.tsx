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

import { MobileTasksView } from "./mobile-tasks-view"

const HOST = { place: "host", label: "vps", status: { kind: "connected", daemonVersion: "2.7.0", display: false }, sessions: [] } as unknown as PlaceSnapshot

function stubTablet(matches: boolean) {
  window.matchMedia = (query: string) =>
    ({ matches, media: query, addEventListener: () => undefined, removeEventListener: () => undefined }) as unknown as MediaQueryList
}

describe("mobile Tasks view", () => {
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

  const render = () => {
    act(() => {
      root.render(<MobileTasksView places={[HOST]} onOpenDrawer={() => {}} onSelectSession={() => {}} />)
    })
  }

  it("shows every column side by side on a tablet", () => {
    stubTablet(true)
    render()
    expect(host.querySelector("[data-mobile-task-board] [data-kanban-board]")).not.toBeNull()
    expect(host.querySelectorAll("[data-kanban-column]")).toHaveLength(4)
    expect(host.querySelector("[data-mobile-task-tab]")).toBeNull()
  })

  it("keeps one column with status pills on a phone", () => {
    stubTablet(false)
    render()
    expect(host.querySelector("[data-kanban-board]")).toBeNull()
    expect(host.querySelectorAll("[data-mobile-task-tab]")).toHaveLength(5)
  })
})
