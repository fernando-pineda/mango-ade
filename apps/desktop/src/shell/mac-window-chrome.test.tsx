import { renderToStaticMarkup } from "react-dom/server"
import { describe, expect, it, vi } from "vitest"

import tauriConfig from "../../src-tauri/tauri.conf.json?raw"
import { AgentsSidebar } from "@/sidebar/agents-sidebar"

import { shellPadding, sidebarHeaderInset } from "./mac-window-chrome"

vi.mock("@/lib/platform", () => ({ IS_MAC: true, IS_IOS: false, IS_MOBILE: false }))

const ZOOMS = [0.75, 1, 1.25, 1.5]
const CARD_BORDER_PT = 1
const BUTTONS = {
  sequoia: { diameter: 12, pitch: 20, frameHeight: 14, bottomMargin: 7, centerTolerance: 2 },
  tahoe: { diameter: 14, pitch: 23, frameHeight: 16, bottomMargin: 10, centerTolerance: 1 },
}

const config = JSON.parse(tauriConfig) as { app: { windows: { trafficLightPosition: { x: number; y: number } }[] } }
const position = { x: Number.NaN, y: Number.NaN, ...config.app.windows[0]?.trafficLightPosition }

function points(className: string, property: string): number {
  const match = new RegExp(`(?:^|\\s)${property}-\\[calc\\((\\d+)px/var\\(--app-zoom,1\\)\\)\\]`).exec(className)
  return Number(match?.[1])
}

function buttonCenterY(buttons: { frameHeight: number; bottomMargin: number }): number {
  return buttons.frameHeight + position.y - buttons.bottomMargin - buttons.frameHeight / 2
}

describe("macOS window chrome", () => {
  it("keeps Linux and Windows classes unchanged", () => {
    expect(shellPadding(false)).toBe("p-3")
    expect(sidebarHeaderInset(false)).toBe("h-11 pl-3.5")
  })

  it("expresses the shell padding and the sidebar header in zoom-compensated points", () => {
    const header = sidebarHeaderInset(true)
    expect(points(shellPadding(true), "p")).toBe(12)
    expect(points(header, "h")).toBe(44)
    expect(points(header, "pl")).toBe(88)
  })

  it("collapses the traffic light inset in fullscreen", () => {
    const header = sidebarHeaderInset(true)
    expect(header).toContain("in-data-fullscreen:pl-3.5")
    expect(header).toContain("transition-[padding]")
    expect(header).toContain("motion-reduce:transition-none")
  })

  it("renders the sidebar brand row with the mac inset", () => {
    const html = renderToStaticMarkup(<AgentsSidebar />)
    const brand = /<div class="([^"]*)"[^>]*data-brand="mango"/.exec(html)
    expect(brand?.[1]).toContain(sidebarHeaderInset(true))
  })

  describe.each(Object.entries(BUTTONS))("%s traffic lights", (_, buttons) => {
    const shell = points(shellPadding(true), "p")
    const header = points(sidebarHeaderInset(true), "h")
    const leading = points(sidebarHeaderInset(true), "pl")
    const center = buttonCenterY(buttons)

    it("centers the buttons on the brand row", () => {
      expect(Math.abs(center - (shell + CARD_BORDER_PT + header / 2))).toBeLessThanOrEqual(buttons.centerTolerance)
    })

    it("keeps the title bar container above the sidebar tabs", () => {
      expect(buttons.frameHeight + position.y).toBeLessThanOrEqual(shell + CARD_BORDER_PT + header)
    })

    it("clears the Mango logo horizontally", () => {
      const rightEdge = position.x + 2 * buttons.pitch + buttons.diameter
      expect(shell + leading - rightEdge).toBeGreaterThanOrEqual(12)
    })
  })

  describe("tahoe card geometry", () => {
    const buttons = BUTTONS.tahoe
    const shell = points(shellPadding(true), "p")
    const center = buttonCenterY(buttons)
    const radius = buttons.diameter / 2

    it("keeps the buttons inside the card with equal inset from the top and left edges", () => {
      const fromTop = center - radius - shell - CARD_BORDER_PT
      const fromLeft = position.x - shell - CARD_BORDER_PT
      expect(fromTop).toBeGreaterThanOrEqual(12)
      expect(Math.abs(fromTop - fromLeft)).toBeLessThanOrEqual(1)
    })

    it("stays clear of the rounded corner at every zoom", () => {
      const buttonX = position.x + radius
      const buttonY = center
      for (const zoom of ZOOMS) {
        const cornerRadius = 24 * zoom
        const arcCenter = shell + cornerRadius
        expect(Math.hypot(arcCenter - buttonX, arcCenter - buttonY) + radius).toBeLessThan(cornerRadius)
      }
    })
  })
})
