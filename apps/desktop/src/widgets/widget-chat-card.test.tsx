import { renderToStaticMarkup } from "react-dom/server"
import { beforeEach, describe, expect, it, vi } from "vitest"

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn(), Channel: vi.fn(), addPluginListener: vi.fn() }))

import examples from "../../../../crates/mango-widgets/fixtures/examples.json"

import type { Widget } from "./ipc"
import type { JsonObject } from "./schema"
import { upsertWidget, widgetsStore } from "./store"
import { WidgetChatCard } from "./widget-chat-card"
import { HOME_SCREEN_HINT, SetupSteps } from "./widget-parts"

function widget(slug: string, spec: JsonObject): Widget {
  return { slug, spec, createdByBot: 7, createdAtMs: 1, updatedAtMs: 2, revision: 1, lastRefreshMs: null, lastError: null }
}

describe("WidgetChatCard", () => {
  beforeEach(() => {
    widgetsStore.set(new Map())
  })

  it("shows the live widget, its sizes and the Home Screen hint", () => {
    upsertWidget("host", widget("pickleball", (examples as unknown as Record<string, JsonObject>).pickleball ?? {}))
    const html = renderToStaticMarkup(<WidgetChatCard place="host" size="small" slug="pickleball" title="Pickleball" />)
    expect(html).toContain('data-ui="widget"')
    expect(html).toContain('data-widget-size="small"')
    expect(html).toContain('aria-label="Widget size"')
    expect(html).toContain(HOME_SCREEN_HINT.replaceAll('"', "&quot;"))
    expect(html).toContain('aria-label="Open in Widgets"')
  })

  it("tells the owner when the widget is loading or gone", () => {
    expect(renderToStaticMarkup(<WidgetChatCard place="host" slug="gone" title="Gone" />)).toContain("Loading Gone...")
    widgetsStore.set(new Map([["host", { widgets: [], loaded: true, error: null, unsupported: false }]]))
    expect(renderToStaticMarkup(<WidgetChatCard place="host" slug="gone" title="Gone" />)).toContain("The widget Gone was deleted.")
  })
})

describe("SetupSteps", () => {
  it("gives iPhone and iPad Home Screen steps on iOS and an accurate note on Android", () => {
    const ios = renderToStaticMarkup(<SetupSteps android={false} />)
    expect(ios).toContain("On your iPhone or iPad")
    const android = renderToStaticMarkup(<SetupSteps android />)
    expect(android).toContain('data-widget-setup="android"')
    expect(android).toContain("On Android, your widgets stay live here in Mango.")
    expect(android).not.toContain("touch and hold the Home Screen")
  })
})
