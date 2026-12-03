import { renderToStaticMarkup } from "react-dom/server"
import { beforeEach, describe, expect, it, vi } from "vitest"

vi.mock("@/lib/ipc", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/ipc")>()
  return {
    ...actual,
    installAppUpdate: vi.fn(),
    latestRelease: vi.fn(),
    loadSettings: vi.fn(),
    onAppUpdateProgress: vi.fn(),
    updateDaemon: vi.fn(),
  }
})

import type { PlaceSnapshot } from "@/lib/ipc"
import { MobileCompatibilityNotice } from "@/mobile/mobile-compatibility-notice"
import { ConnectionBanner } from "@/shell/connection-banner"
import {
  compatibilityNoticeForPlace,
  compatibilityStore,
  dismissCompatibilityNotice,
  openUpdatesSettings,
  visibleCompatibilityNotices,
} from "@/state/compatibility"
import { placesStore } from "@/state/places"
import { updatesStore } from "@/state/updates"
import { settingsSectionStore, viewStore } from "@/state/view"

const V1_COMPAT_HOST: PlaceSnapshot = {
  place: "host",
  label: "vps",
  status: { kind: "connected", daemonVersion: "1.5.0", display: false },
  sessions: [],
  protocolWarning: {
    family: "calls",
    client: 2,
    daemon: 1,
    update: "daemon",
    compatibilityMode: true,
    message:
      "Voice calls are running in v1 compatibility mode (app v2). Update this daemon to enable newer features such as Mistral TTS.",
  },
}

const MISMATCH_HOST: PlaceSnapshot = {
  place: "host",
  label: "vps",
  status: { kind: "mismatch", client: 2, daemon: 1, update: "daemon" },
  sessions: [],
  protocolWarning: null,
}

describe("compatibility notices (Desktop + Mobile)", () => {
  beforeEach(() => {
    compatibilityStore.set({ dismissed: new Set() })
    placesStore.set({ places: [], sessions: new Map(), displays: new Set() })
    updatesStore.set({
      appVersion: "1.5.0",
      check: null,
      busy: false,
      dismissedTag: null,
      appInstall: { kind: "idle" },
      daemonUpdates: {},
    })
    viewStore.set("terminals")
    settingsSectionStore.set("skill")
  })

  it("derives dismissible notices for compatibility mode and non-dismissible notices for blocking session mismatch", () => {
    const notice = compatibilityNoticeForPlace(V1_COMPAT_HOST)
    expect(notice).not.toBeNull()
    if (notice === null) throw new Error("expected compatibility notice")
    expect(notice.title).toContain("vps")
    expect(notice.dismissible).toBe(true)

    expect(visibleCompatibilityNotices([V1_COMPAT_HOST], compatibilityStore.get().dismissed)).toHaveLength(1)

    dismissCompatibilityNotice(notice.key)
    expect(visibleCompatibilityNotices([V1_COMPAT_HOST], compatibilityStore.get().dismissed)).toHaveLength(0)

    const mismatch = compatibilityNoticeForPlace(MISMATCH_HOST)
    expect(mismatch?.dismissible).toBe(false)
    if (mismatch === null) throw new Error("expected mismatch notice")
    dismissCompatibilityNotice(mismatch.key)
    expect(visibleCompatibilityNotices([MISMATCH_HOST], compatibilityStore.get().dismissed)).toHaveLength(1)
  })

  it("renders a non-blocking dismissible Desktop notice with Open Updates for compatibility mode and non-dismissible notice for protocol mismatch", () => {
    placesStore.set({ places: [V1_COMPAT_HOST], sessions: new Map(), displays: new Set() })
    const compatHtml = renderToStaticMarkup(<ConnectionBanner />)
    expect(compatHtml).toContain('data-compatibility-notice="host"')
    expect(compatHtml).toContain("vps running in compatibility mode")
    expect(compatHtml).toContain("Open Updates")
    expect(compatHtml).toContain('aria-label="Dismiss compatibility notice for vps"')

    const notice = compatibilityNoticeForPlace(V1_COMPAT_HOST)
    if (notice === null) throw new Error("expected compatibility notice")
    dismissCompatibilityNotice(notice.key)
    const dismissedHtml = renderToStaticMarkup(<ConnectionBanner />)
    expect(dismissedHtml).not.toContain('data-compatibility-notice="host"')

    compatibilityStore.set({ dismissed: new Set() })
    placesStore.set({ places: [MISMATCH_HOST], sessions: new Map(), displays: new Set() })
    const mismatchHtml = renderToStaticMarkup(<ConnectionBanner />)
    expect(mismatchHtml).toContain('data-compatibility-notice="host"')
    expect(mismatchHtml).toContain("vps version mismatch")
    expect(mismatchHtml).toContain("Open Updates")
    expect(mismatchHtml).not.toContain('aria-label="Dismiss compatibility notice for vps"')
  })

  it("renders a matching non-blocking dismissible Mobile compatibility notice with Open Updates", () => {
    const html = renderToStaticMarkup(<MobileCompatibilityNotice places={[V1_COMPAT_HOST]} />)
    expect(html).toContain('data-mobile-compatibility-notice="host"')
    expect(html).toContain("vps running in compatibility mode")
    expect(html).toContain("Open Updates")
    expect(html).toContain('aria-label="Dismiss compatibility notice for vps"')

    const notice = compatibilityNoticeForPlace(V1_COMPAT_HOST)
    if (notice === null) throw new Error("expected compatibility notice")
    dismissCompatibilityNotice(notice.key)
    expect(renderToStaticMarkup(<MobileCompatibilityNotice places={[V1_COMPAT_HOST]} />)).toBe("")
  })

  it("navigates directly to Settings > Updates when Open Updates is triggered", () => {
    openUpdatesSettings()
    expect(viewStore.get()).toBe("settings")
    expect(settingsSectionStore.get()).toBe("updates")
  })
})
