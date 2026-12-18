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

  it("renders the content before Send directly left of the Send button", () => {
    const html = renderToStaticMarkup(
      <MobileComposer beforeSubmit={<button data-voice-mode="ready" type="button" />} placeholder="Ask Ops Assistant" onSubmit={() => {}} />,
    )
    const voice = html.indexOf('data-voice-mode="ready"')
    const send = html.indexOf('aria-label="Send message"')
    expect(voice).toBeGreaterThan(-1)
    expect(send).toBeGreaterThan(voice)
    expect(html.slice(voice, send).match(/<button/g)).toHaveLength(1)
  })

  it("sends with the arrow while busy and typing, stops when empty, and renders content above the input", () => {
    const busy = (value: string, allowSubmitWhileBusy: boolean) =>
      renderToStaticMarkup(
        <MobileComposer
          allowSubmitWhileBusy={allowSubmitWhileBusy}
          busy
          above={<div data-testid="queued" />}
          placeholder="Ask Ops Assistant"
          status="streaming"
          value={value}
          onStop={() => {}}
          onSubmit={() => {}}
        />,
      )
    const typing = busy("Use staging", true)
    expect(typing).toContain("data-composer-send")
    expect(typing).not.toContain("data-composer-stop")
    expect(typing).not.toContain("data-composer-steer")
    expect(typing).not.toContain("data-composer-queue")
    expect(typing.indexOf('data-testid="queued"')).toBeLessThan(typing.indexOf('data-slot="prompt-input-root"'))

    const empty = busy("", true)
    expect(empty).toContain("data-composer-stop")
    expect(empty).not.toContain("data-composer-send")

    const terminal = busy("ls", false)
    expect(terminal).toContain("data-composer-stop")
    expect(terminal).not.toContain("data-composer-send")
  })

  it("uses the agent mention field when mentions are offered and keeps the plain textarea otherwise", () => {
    const suggestions = [{ id: "mac:3", label: "Mac", avatar: { shape: "star", color: "#22c55e" } }]
    const withMentions = renderToStaticMarkup(<MobileComposer mentions={{ place: "host", suggestions }} placeholder="Ask Ops Assistant" value="" onSubmit={() => {}} />)
    const field = withMentions.indexOf("data-agent-mention-input")
    expect(field).toBeGreaterThan(-1)
    expect(field).toBeLessThan(withMentions.indexOf('data-slot="prompt-input-toolbar"'))
    expect(withMentions).toMatch(/role="textbox"[^>]*aria-label="Ask Ops Assistant"[^>]*aria-placeholder="Ask Ops Assistant"/)
    expect(withMentions).toContain("text-[15px]")
    expect(withMentions).not.toContain('data-slot="prompt-input-textarea"')

    const terminal = renderToStaticMarkup(<MobileComposer placeholder="Message shell" onSubmit={() => {}} />)
    expect(terminal).toContain('data-slot="prompt-input-textarea"')
    expect(terminal).not.toContain("data-agent-mention-input")
  })

  it("gives the textarea its own full-width row above the toolbar that carries the model menu and send", () => {
    const html = renderToStaticMarkup(
      <MobileComposer
        placeholder="Ask Ops Assistant"
        tools={<span data-model-menu="" />}
        value="a long multi line message"
        onSubmit={() => {}}
      />,
    )
    const textarea = html.indexOf('data-slot="prompt-input-textarea"')
    const toolbar = html.indexOf('data-slot="prompt-input-toolbar"')
    expect(textarea).toBeGreaterThan(-1)
    expect(textarea).toBeLessThan(toolbar)
    expect(html.indexOf("data-model-menu")).toBeGreaterThan(toolbar)
    expect(html.indexOf("data-composer-send")).toBeGreaterThan(toolbar)
    const textareaTag = html.slice(html.lastIndexOf("<textarea", textarea), html.indexOf(">", textarea))
    expect(textareaTag).toContain("w-full")
    expect(html.slice(0, toolbar)).not.toContain("data-composer-send")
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

  it("hides the attach button when the chat takes text only", () => {
    expect(renderToStaticMarkup(<MobileComposer placeholder="Ask Ops Assistant" onSubmit={() => {}} />)).toContain("data-prompt-attach")
    expect(renderToStaticMarkup(<MobileComposer attachments={false} placeholder="Message Launch" onSubmit={() => {}} />)).not.toContain("data-prompt-attach")
  })
})
