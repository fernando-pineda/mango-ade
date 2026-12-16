// @vitest-environment jsdom
import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, it } from "vitest"

import { TABLET_QUERY, useIsTabletLayout } from "./mobile-layout"

type Listener = () => void

function stubViewport(width: number, height: number) {
  const listeners = new Set<Listener>()
  const state = { width, height }
  const evaluate = (query: string) =>
    [...query.matchAll(/\(min-(width|height): (\d+)px\)/g)].every(([, side, px]) => (side === "width" ? state.width : state.height) >= Number(px))
  window.matchMedia = (query: string) => {
    expect(query).toBe(TABLET_QUERY)
    return {
      get matches() {
        return evaluate(query)
      },
      media: query,
      onchange: null,
      addEventListener: (_type: string, listener: Listener) => listeners.add(listener),
      removeEventListener: (_type: string, listener: Listener) => listeners.delete(listener),
      addListener: () => undefined,
      removeListener: () => undefined,
      dispatchEvent: () => true,
    } as unknown as MediaQueryList
  }
  return {
    resize(next: { width: number; height: number }) {
      Object.assign(state, next)
      for (const listener of listeners) listener()
    },
    listeners,
  }
}

function Probe() {
  return <span data-layout={useIsTabletLayout() ? "tablet" : "phone"} />
}

describe("tablet layout", () => {
  let root: Root
  let host: HTMLDivElement

  beforeEach(() => {
    ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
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

  const layout = () => host.querySelector("span")?.dataset.layout

  it("uses the phone layout on narrow screens and the tablet layout from 768 px wide", () => {
    const viewport = stubViewport(412, 915)
    act(() => {
      root.render(<Probe />)
    })
    expect(layout()).toBe("phone")

    act(() => {
      viewport.resize({ width: 800, height: 1280 })
    })
    expect(layout()).toBe("tablet")

    act(() => {
      viewport.resize({ width: 1280, height: 800 })
    })
    expect(layout()).toBe("tablet")
  })

  it("drops back to the phone layout in a narrow split-screen window or a landscape phone", () => {
    const viewport = stubViewport(1280, 800)
    act(() => {
      root.render(<Probe />)
    })
    expect(layout()).toBe("tablet")

    act(() => {
      viewport.resize({ width: 640, height: 800 })
    })
    expect(layout()).toBe("phone")

    act(() => {
      viewport.resize({ width: 915, height: 412 })
    })
    expect(layout()).toBe("phone")
  })

  it("stays on the phone layout where matchMedia is unavailable and stops listening on unmount", () => {
    const viewport = stubViewport(1280, 800)
    act(() => {
      root.render(<Probe />)
    })
    expect(viewport.listeners.size).toBe(1)
    act(() => {
      root.unmount()
    })
    expect(viewport.listeners.size).toBe(0)
    root = createRoot(host)
    ;(window as { matchMedia?: unknown }).matchMedia = undefined
    act(() => {
      root.render(<Probe />)
    })
    expect(layout()).toBe("phone")
  })
})
