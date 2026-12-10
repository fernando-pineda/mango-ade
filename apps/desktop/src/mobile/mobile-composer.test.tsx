import { renderToStaticMarkup } from "react-dom/server"
import { describe, expect, it } from "vitest"

import { MobileComposer } from "./mobile-composer"
import { workspaceSelectedKey } from "./mobile-places"
import { computeVisualViewportMetrics } from "./mobile-viewport"

describe("MobileComposer floating overlay sheet", () => {
  it("renders quick actions sheet as an absolute bottom-full overlay so it never resizes the terminal", () => {
    const html = renderToStaticMarkup(
      <MobileComposer
        defaultSheetOpen
        placeholder="Message ComSec Shield"
        showTouchKeys
        onSubmit={() => {}}
        onTouchKey={() => {}}
      />,
    )
    expect(html).toContain('data-slot="mobile-composer-sheet"')
    expect(html).toContain("absolute")
    expect(html).toContain("bottom-full")
  })

  it("offers steer and queue beside stop while busy and renders content above the input", () => {
    const html = renderToStaticMarkup(
      <MobileComposer
        allowSubmitWhileBusy
        busy
        above={<div data-testid="queued" />}
        placeholder="Ask Ops Assistant"
        status="streaming"
        value="Use staging"
        onStop={() => {}}
        onSubmit={() => {}}
      />,
    )
    expect(html).toContain("data-composer-steer")
    expect(html).toContain("data-composer-queue")
    expect(html).toContain("data-composer-stop")
    expect(html.indexOf('data-testid="queued"')).toBeLessThan(html.indexOf('data-slot="prompt-input-root"'))
  })

  it("omits the quick-actions plus toggle when neither touch keys nor actions are provided", () => {
    const html = renderToStaticMarkup(
      <MobileComposer
        placeholder="Message Ops Assistant"
        onSubmit={() => {}}
      />,
    )
    expect(html).not.toContain("data-composer-toggle")
    expect(html).not.toContain('data-slot="mobile-composer-sheet"')
    expect(html).toContain('aria-label="Attach files"')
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