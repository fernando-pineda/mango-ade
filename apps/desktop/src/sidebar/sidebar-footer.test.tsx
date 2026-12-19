import { renderToStaticMarkup } from "react-dom/server"
import { beforeEach, describe, expect, it } from "vitest"

import type { PlaceSnapshot } from "@/lib/ipc"
import type { KeepAwake } from "@/state/keep-awake"
import { viewStore } from "@/state/view"

import { SidebarFooterNav, type LiveToggle } from "./sidebar-footer"

const HOST: PlaceSnapshot = { place: "host", label: "vps", status: { kind: "connected", daemonVersion: "1", display: true }, sessions: [] }
const MAC: PlaceSnapshot = { place: "mac", label: "Mac", status: { kind: "lost", reason: "gone" }, sessions: [] }

const OFF: KeepAwake = { supported: true, active: false, issue: null, pending: false }
const LIVE_OFF: LiveToggle = { enabled: false, pending: false, detail: null, error: null }

function render(places: readonly PlaceSnapshot[], touch = false, keepAwake?: KeepAwake, live?: LiveToggle) {
  return renderToStaticMarkup(
    <SidebarFooterNav
      keepAwake={keepAwake}
      live={live}
      machines={null}
      places={places}
      touch={touch}
      onSelect={() => undefined}
      onToggleKeepAwake={() => undefined}
      onToggleLive={() => undefined}
    />,
  )
}

function liveButton(html: string): string {
  return /<button(?=[^>]*aria-label="Live Control")[^>]*>/.exec(html)?.[0] ?? ""
}

function keepAwakeButton(html: string): string {
  return /<button(?=[^>]*aria-label="Keep awake")[^>]*>/.exec(html)?.[0] ?? ""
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

  it("adds the Keep awake toggle as a fourth desktop button", () => {
    const html = render([HOST], false, OFF)
    expect(html).toContain("grid-cols-4")
    expect(html).not.toContain("grid-cols-3")
    const order = ["Vault", "Settings", "Machines", "Keep awake"].map((label) => html.indexOf(`aria-label="${label}"`))
    expect(order.every((index) => index >= 0)).toBe(true)
    expect(order).toEqual([...order].sort((left, right) => left - right))
    const button = keepAwakeButton(html)
    expect(button).toContain('aria-pressed="false"')
    expect(button).toContain('title="Keep awake (off)"')
    expect(button).not.toContain('disabled=""')
    expect(html).not.toContain("data-keep-awake-dot")
  })

  it("highlights Keep awake with a dot while it is on", () => {
    const html = render([HOST], false, { ...OFF, active: true })
    const button = keepAwakeButton(html)
    expect(button).toContain('aria-pressed="true"')
    expect(button).toContain('title="Keep awake (on)"')
    expect(button).toContain("bg-background-tertiary-default")
    expect(html).toMatch(/data-keep-awake-dot=""/)
    expect(html).toContain("bg-emerald-400")
  })

  it("disables Keep awake while a change is in flight", () => {
    const button = keepAwakeButton(render([], false, { ...OFF, pending: true }))
    expect(button).toContain('disabled=""')
    expect(button).toContain('aria-busy="true"')
  })

  it("explains a cancelled or failed Keep awake change", () => {
    expect(keepAwakeButton(render([], false, { ...OFF, issue: { kind: "cancelled" } }))).toContain(
      'title="Keep awake (authorization cancelled)"',
    )
    const failed = render([], false, { ...OFF, issue: { kind: "failed", message: "systemd-inhibit is unavailable" } })
    expect(keepAwakeButton(failed)).toContain('title="Keep awake (systemd-inhibit is unavailable)"')
    expect(failed).toContain("bg-red-500")
  })

  it("hides Keep awake where it is unsupported and on touch", () => {
    for (const html of [render([HOST], false, { ...OFF, supported: false }), render([HOST], true, OFF), render([HOST])]) {
      expect(html).toContain("grid-cols-3")
      expect(html).not.toContain('aria-label="Keep awake"')
    }
  })

  it("puts the Live Control toggle right of Keep awake as the fifth desktop button", () => {
    const html = render([HOST], false, OFF, LIVE_OFF)
    expect(html).toContain("grid-cols-5")
    const order = ["Vault", "Settings", "Machines", "Keep awake", "Live Control"].map((label) => html.indexOf(`aria-label="${label}"`))
    expect(order.every((index) => index >= 0)).toBe(true)
    expect(order).toEqual([...order].sort((left, right) => left - right))
    const button = liveButton(html)
    expect(button).toContain('aria-pressed="false"')
    expect(button).toContain('title="Live Control (off)"')
    expect(html).not.toContain("data-live-control-dot")
  })

  it("shows Live Control on with a green dot, busy while switching and the reason it failed", () => {
    const on = render([HOST], false, OFF, { enabled: true, pending: false, detail: null, error: null })
    expect(liveButton(on)).toContain('aria-pressed="true"')
    expect(liveButton(on)).toContain('title="Live Control (on)"')
    expect(on).toMatch(/<span(?=[^>]*bg-emerald-400)[^>]*data-live-control-dot=""/)
    expect(liveButton(render([HOST], false, OFF, { ...LIVE_OFF, pending: true }))).toContain('disabled=""')
    const loading = liveButton(render([HOST], false, OFF, { ...LIVE_OFF, pending: true, detail: "Loading the voice model…" }))
    expect(loading).toContain('title="Live Control (Loading the voice model…)"')
    expect(liveButton(render([HOST], false, OFF, { ...LIVE_OFF, detail: "Listening…" }))).toContain('title="Live Control (off)"')
    const failed = render([HOST], false, OFF, { ...LIVE_OFF, error: "microphone permission is missing" })
    expect(liveButton(failed)).toContain('title="Live Control (microphone permission is missing)"')
    expect(failed).toMatch(/<span(?=[^>]*bg-red-500)[^>]*data-live-control-dot=""/)
  })

  it("keeps Live Control off the touch drawer", () => {
    expect(render([HOST], true, OFF, LIVE_OFF)).not.toContain("Live Control")
  })
})
