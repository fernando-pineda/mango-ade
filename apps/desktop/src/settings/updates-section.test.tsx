import { renderToStaticMarkup } from "react-dom/server"
import { beforeEach, describe, expect, it, vi } from "vitest"

vi.mock("@/lib/ipc", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/ipc")>()
  return {
    ...actual,
    installAppUpdate: vi.fn(),
    latestRelease: vi.fn(),
    loadPlaces: vi.fn(),
    loadSettings: vi.fn(),
    onAppUpdateProgress: vi.fn(),
    onPlace: vi.fn(),
    updateDaemon: vi.fn(),
  }
})

import type { PlaceSnapshot, Settings } from "@/lib/ipc"
import { placesStore } from "@/state/places"
import { updatesStore, type UpdatesState } from "@/state/updates"

import { UpdatesSection } from "./updates-section"

const SETTINGS: Settings = {
  host: { address: "100.64.0.7:62646", name: "vps" },
  hosts: [],
  hostError: null,
  localRemoteAccess: false,
  skillFolders: [],
  appVersion: "1.4.0",
  protocolVersion: 1,
}

const BASE: UpdatesState = {
  appVersion: "1.4.0",
  check: null,
  busy: false,
  dismissedTag: null,
  appInstall: { kind: "idle" },
  daemonUpdates: {},
}

function snapshot(place: PlaceSnapshot["place"], status: PlaceSnapshot["status"]): PlaceSnapshot {
  return { place, label: place === "host" ? "vps" : "mac", status, sessions: [] }
}

function render(
  state: UpdatesState,
  places: PlaceSnapshot[],
  options?: { hideAppUpdate?: boolean; settings?: Settings },
): string {
  updatesStore.set(state)
  placesStore.set({ places, sessions: new Map(), displays: new Set() })
  return renderToStaticMarkup(
    <UpdatesSection hideAppUpdate={options?.hideAppUpdate} settings={options?.settings ?? SETTINGS} />,
  )
}

function updateButtonCount(html: string): number {
  return html.match(/>Update</g)?.length ?? 0
}

describe("UpdatesSection app updates", () => {
  beforeEach(() => {
    updatesStore.set(BASE)
  })

  it("offers Install and relaunch when a newer release exists", () => {
    const html = render({ ...BASE, check: { kind: "release", tag: "v1.5.0" } }, [])

    expect(html).toContain('data-version="app"')
    expect(html).toContain("1.4.0")
    expect(html).toContain("Install and relaunch")
    expect(html).not.toContain("View release")
  })

  it("hides the app install action when hideAppUpdate is set", () => {
    const html = render({ ...BASE, check: { kind: "release", tag: "v1.5.0" } }, [], { hideAppUpdate: true })

    expect(html).toContain("1.4.0")
    expect(html).not.toContain("Install and relaunch")
  })

  it("shows the busy phase and disables the install action", () => {
    const html = render(
      {
        ...BASE,
        check: { kind: "release", tag: "v1.5.0" },
        appInstall: { kind: "busy", tag: "v1.5.0", phase: "verifying", progressPercent: null },
      },
      [],
    )

    expect(html).toContain("Verifying…")
    expect(html).not.toContain("Install and relaunch")
    expect(html).toMatch(/<button[^>]*disabled/)
  })

  it("shows an inline error and retry action", () => {
    const html = render(
      {
        ...BASE,
        check: { kind: "release", tag: "v1.5.0" },
        appInstall: { kind: "error", tag: "v1.5.0", message: "Checksum mismatch." },
      },
      [],
    )

    expect(html).toContain("Checksum mismatch.")
    expect(html).toContain("text-text-destructive")
    expect(html).toContain("Install and relaunch")
  })
})

describe("UpdatesSection daemon updates", () => {
  beforeEach(() => {
    updatesStore.set(BASE)
  })

  it("offers Update only for daemons older than the app version", () => {
    const places = [
      snapshot("host", { kind: "connected", daemonVersion: "1.3.0", display: false }),
      snapshot("local", { kind: "connected", daemonVersion: "1.4.0", display: false }),
    ]
    const html = render(BASE, places)

    expect(html).toContain('data-version="host"')
    expect(html).toContain("1.3.0")
    expect(updateButtonCount(html)).toBe(1)
  })

  it("uses the release tag when it is newer than the app", () => {
    const places = [snapshot("host", { kind: "connected", daemonVersion: "1.4.0", display: false })]
    const html = render({ ...BASE, check: { kind: "release", tag: "v1.5.0" } }, places)

    expect(updateButtonCount(html)).toBe(1)
  })

  it("shows a calm Updating state from the daemon status", () => {
    const places = [snapshot("host", { kind: "updating", targetVersion: "1.5.0" })]
    const html = render(BASE, places)

    expect(html).toContain("Updating…")
    expect(updateButtonCount(html)).toBe(0)
  })

  it("shows a calm Updating state from a pending daemon update", () => {
    const places = [snapshot("host", { kind: "connected", daemonVersion: "1.4.0", display: false })]
    const html = render(
      { ...BASE, daemonUpdates: { host: { kind: "updating", tag: "v1.5.0" } } },
      places,
    )

    expect(html).toContain("Updating…")
    expect(updateButtonCount(html)).toBe(0)
  })

  it("explains manual updates for unsupported daemons", () => {
    const places = [snapshot("host", { kind: "connected", daemonVersion: "1.0.0", display: false })]
    const html = render(
      { ...BASE, daemonUpdates: { host: { kind: "unsupported", tag: "v1.5.0" } } },
      places,
    )

    expect(html).toContain("Update this daemon once manually to enable one-click updates.")
  })

  it("shows daemon update errors", () => {
    const places = [snapshot("host", { kind: "connected", daemonVersion: "1.0.0", display: false })]
    const html = render(
      { ...BASE, daemonUpdates: { host: { kind: "error", tag: "v1.5.0", message: "connection lost" } } },
      places,
    )

    expect(html).toContain("connection lost")
    expect(html).toContain("text-text-destructive")
  })
})
