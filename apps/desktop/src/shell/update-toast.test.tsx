import { renderToStaticMarkup } from "react-dom/server"
import { beforeEach, describe, expect, it, vi } from "vitest"

vi.mock("@/lib/ipc", () => ({
  installAppUpdate: vi.fn(),
  latestRelease: vi.fn(),
  loadSettings: vi.fn(),
  onAppUpdateProgress: vi.fn(),
  updateDaemon: vi.fn(),
}))

import { updatesStore, type UpdatesState } from "@/state/updates"

import { UpdateToast } from "./update-toast"

const BASE: UpdatesState = {
  appVersion: "0.1.0",
  check: { kind: "release", tag: "v0.2.0" },
  busy: false,
  dismissedTag: null,
  appInstall: { kind: "idle" },
  daemonUpdates: {},
}

function render(state: UpdatesState): string {
  updatesStore.set(state)
  return renderToStaticMarkup(<UpdateToast />)
}

function buttonCount(html: string): number {
  return html.match(/<button/g)?.length ?? 0
}

describe("UpdateToast", () => {
  beforeEach(() => {
    updatesStore.set(BASE)
  })

  it("renders one Install and relaunch button plus dismiss, without release links", () => {
    const html = render(BASE)

    expect(html).toContain("Mango v0.2.0 is available")
    expect(html).toContain("You are running v0.1.0.")
    expect(html).toContain("Install and relaunch")
    expect(html).toContain('aria-label="Dismiss update notification"')
    expect(html).not.toContain("View release")
    expect(html).not.toContain(">Updates<")
    expect(buttonCount(html)).toBe(2)
  })

  it("shows download progress, disables install and hides dismiss while busy", () => {
    const html = render({
      ...BASE,
      appInstall: { kind: "busy", tag: "v0.2.0", phase: "downloading", progressPercent: 42 },
    })

    expect(html).toContain("Downloading update… 42%")
    expect(html).toContain("Downloading…")
    expect(html).not.toContain("Install and relaunch")
    expect(html).not.toContain("Dismiss update notification")
    expect(buttonCount(html)).toBe(1)
    expect(html).toMatch(/<button[^>]*disabled/)
  })

  it("shows the relaunching phase", () => {
    const html = render({
      ...BASE,
      appInstall: { kind: "busy", tag: "v0.2.0", phase: "relaunching", progressPercent: null },
    })

    expect(html).toContain("Relaunching Mango…")
    expect(html).toContain("Relaunching…")
  })

  it("shows the error message and a retry button", () => {
    const html = render({
      ...BASE,
      appInstall: { kind: "error", tag: "v0.2.0", message: "Checksum mismatch." },
    })

    expect(html).toContain("Checksum mismatch.")
    expect(html).toContain("ds-toast--error")
    expect(html).toContain("Install and relaunch")
    expect(html).not.toContain("Downloading…")
    expect(buttonCount(html)).toBe(2)
  })
})
