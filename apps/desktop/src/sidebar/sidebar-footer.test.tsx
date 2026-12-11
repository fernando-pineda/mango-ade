import { renderToStaticMarkup } from "react-dom/server"
import { beforeEach, describe, expect, it } from "vitest"

import type { PlaceSnapshot } from "@/lib/ipc"
import { viewStore } from "@/state/view"

import { SidebarFooterNav } from "./sidebar-footer"

const HOST: PlaceSnapshot = { place: "host", label: "vps", status: { kind: "connected", daemonVersion: "1", display: true }, sessions: [] }
const MAC: PlaceSnapshot = { place: "mac", label: "Mac", status: { kind: "lost", reason: "gone" }, sessions: [] }

function render(places: readonly PlaceSnapshot[], touch = false) {
  return renderToStaticMarkup(<SidebarFooterNav machines={null} places={places} touch={touch} onSelect={() => undefined} />)
}

beforeEach(() => {
  viewStore.set("terminals")
})

describe("sidebar footer", () => {
  it("renders Vault, Settings and Machines in one row of three icon buttons", () => {
    const html = render([HOST])
    expect(html).toContain("grid-cols-3")
    const order = ["Vault", "Settings", "Machines"].map((label) => html.indexOf(`aria-label="${label}"`))
    expect(order.every((index) => index >= 0)).toBe(true)
    expect(order).toEqual([...order].sort((left, right) => left - right))
    for (const label of ["Vault", "Settings", "Machines"]) {
      expect(html).toMatch(new RegExp(`<button(?=[^>]*aria-label="${label}")(?=[^>]*title="${label}")[^>]*>`))
      expect(html).not.toContain(`>${label}<`)
    }
    expect(html).toContain('data-nav="vault"')
    expect(html).toContain('data-nav="settings"')
  })

  it("marks the open view as current", () => {
    viewStore.set("settings")
    const html = render([HOST])
    expect(html).toMatch(/<button(?=[^>]*aria-current="page")(?=[^>]*data-nav="settings")[^>]*>/)
    expect(html).not.toMatch(/<button(?=[^>]*aria-current="page")(?=[^>]*data-nav="vault")[^>]*>/)
  })

  it("shows a green status dot on Machines when every machine is connected", () => {
    const html = render([HOST])
    expect(html).toContain('data-footer-machines="bg-emerald-400"')
    expect(html).toContain("data-machines-dot")
  })

  it("shows the transitional status dot when a machine is disconnected", () => {
    expect(render([HOST, MAC])).toContain('data-footer-machines="bg-accent-500"')
  })

  it("shows no status dot without machines", () => {
    const html = render([])
    expect(html).not.toContain("data-machines-dot")
    expect(html).not.toContain("data-footer-machines")
  })

  it("labels the touch buttons and keeps 44px hit targets", () => {
    const html = render([HOST], true)
    for (const label of ["Vault", "Settings", "Machines"]) expect(html).toContain(`>${label}</span>`)
    expect(html).toContain('data-mobile-nav="vault"')
    expect(html).toContain('data-mobile-nav="settings"')
    expect(html).not.toContain("data-nav=")
    expect(html.match(/h-11/g)).toHaveLength(3)
  })
})
