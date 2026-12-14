import { renderToStaticMarkup } from "react-dom/server"
import { beforeEach, describe, expect, it, vi } from "vitest"

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn(), Channel: vi.fn(), addPluginListener: vi.fn(), convertFileSrc: vi.fn() }))

import AppsPanel from "./apps-panel"
import { DrawerApps } from "./mobile-apps-view"
import { appsSectionStore } from "./store"

describe("Apps and Widgets sections", () => {
  beforeEach(() => {
    appsSectionStore.set("apps")
  })

  it("switches the desktop Apps panel between apps and widgets", () => {
    const apps = renderToStaticMarkup(<AppsPanel />)
    expect(apps).toContain('data-apps-section="apps"')
    expect(apps).toContain('data-apps-section-item="widgets"')
    expect(apps).toContain('aria-label="Search apps"')
    expect(apps).toContain('aria-label="New app"')
    appsSectionStore.set("widgets")
    const widgets = renderToStaticMarkup(<AppsPanel />)
    expect(widgets).toContain('data-apps-section="widgets"')
    expect(widgets).not.toContain('aria-label="Search apps"')
    expect(widgets).not.toContain('aria-label="New app"')
  })

  it("offers the same switch in the mobile drawer", () => {
    const apps = renderToStaticMarkup(<DrawerApps places={[]} onClose={vi.fn()} />)
    expect(apps).toContain('data-apps-section-item="widgets"')
    expect(apps).toContain('aria-label="New app"')
    appsSectionStore.set("widgets")
    expect(renderToStaticMarkup(<DrawerApps places={[]} onClose={vi.fn()} />)).not.toContain('aria-label="New app"')
  })
})
