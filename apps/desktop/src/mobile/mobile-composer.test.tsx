import { renderToStaticMarkup } from "react-dom/server"
import { describe, expect, it } from "vitest"

import { MobileComposer, touchKeyItems } from "./mobile-composer"
import { TOUCH_KEYS, workspaceSelectedKey, type TouchKey } from "./mobile-places"
import { computeVisualViewportMetrics } from "./mobile-viewport"

describe("MobileComposer", () => {
  it("offers terminal keys and session actions from menus with no plus button", () => {
    const html = renderToStaticMarkup(
      <MobileComposer
        actions={[{ id: "timeline", label: "Timeline", icon: "auto_awesome", onSelect: () => {} }]}
        placeholder="Message ComSec Shield"
        onSubmit={() => {}}
        onTouchKey={() => {}}
      />,
    )
    expect(html).toContain('data-slot="mobile-composer"')
    expect(html).toContain('aria-label="Message ComSec Shield"')
    expect(html).toContain('aria-label="Terminal keys"')
    expect(html).toContain('aria-label="Session actions"')
    expect(html).not.toContain('aria-label="Attach files"')
    expect(html).not.toContain("data-composer-toggle")
    expect(html).not.toMatch(/material-symbols-rounded[^"]*" aria-hidden="true">add</)
  })

  it("omits the menus when neither touch keys nor actions are provided", () => {
    const html = renderToStaticMarkup(<MobileComposer placeholder="Message Ops Assistant" onSubmit={() => {}} />)
    expect(html).not.toContain('aria-label="Terminal keys"')
    expect(html).not.toContain('aria-label="Session actions"')
    expect(html).not.toContain('aria-label="Attach files"')
  })
})

describe("touchKeyItems", () => {
  it("sends each terminal key and keeps the menu open between taps", () => {
    const sent: TouchKey[] = []
    const items = touchKeyItems((key) => {
      sent.push(key)
    })
    expect(items.map((item) => item.label)).toEqual(TOUCH_KEYS.map((key) => key.label))
    expect(items.every((item) => !item.closeOnSelect)).toBe(true)
    for (const item of items) item.onClick()
    expect(sent).toEqual(TOUCH_KEYS)
  })
})

describe("computeVisualViewportMetrics", () => {
  it("tracks visual viewport top, height, and keyboard inset even when WKWebView pans offsetTop", () => {
    expect(computeVisualViewportMetrics({ height: 844, offsetTop: 0 }, 844)).toEqual({
      top: 0,
      height: 844,
      keyboardInset: 0,
    })
    expect(computeVisualViewportMetrics({ height: 480, offsetTop: 0 }, 844)).toEqual({
      top: 0,
      height: 480,
      keyboardInset: 364,
    })
    expect(computeVisualViewportMetrics({ height: 480, offsetTop: 180 }, 844)).toEqual({
      top: 180,
      height: 480,
      keyboardInset: 364,
    })
  })
})

describe("workspaceSelectedKey", () => {
  it("resolves focused pane session when available and falls back to workspace active key", () => {
    expect(workspaceSelectedKey({ active: null, layouts: {} })).toBeNull()
    expect(workspaceSelectedKey({ active: "host:7", layouts: {} })).toBe("host:7")
    expect(
      workspaceSelectedKey({
        active: "host:1",
        layouts: {
          "host:1": {
            layout: { kind: "pane", id: "p1", session: "host:2" },
            focused: "p1",
            zoomed: null,
          },
        },
      }),
    ).toBe("host:2")
  })
})