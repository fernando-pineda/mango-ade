import { renderToStaticMarkup } from "react-dom/server"
import { describe, expect, it, vi } from "vitest"

vi.mock("./ipc", () => ({ botAttachment: vi.fn() }))

import { ComposableUi } from "./composable-ui"
import type { UiComponent } from "./ipc"

function render(component: UiComponent) {
  return renderToStaticMarkup(<ComposableUi bot={1} component={component} place="host" />)
}

describe("ComposableUi", () => {
  it("renders an evidence image from a URL as an img with title, caption and a click to inspect", () => {
    const html = render({
      kind: "image",
      media: { kind: "image", source: { type: "url", url: "https://example.com/shot.svg" }, alt: "Login page", title: "After", caption: "New layout" },
    })
    expect(html).toContain('data-ui="image"')
    expect(html).toContain('<img alt="Login page"')
    expect(html).toContain('src="https://example.com/shot.svg"')
    expect(html).toContain('aria-label="Inspect Login page"')
    expect(html).toContain("After")
    expect(html).toContain("New layout")
    expect(html).not.toContain("<svg")
  })

  it("never loads a non-web URL", () => {
    const html = render({ kind: "image", media: { kind: "image", source: { type: "url", url: "file:///etc/passwd" }, alt: "Bad" } })
    expect(html).not.toContain("<img")
    expect(html).toContain('data-media-state="failed"')
  })

  it("shows a loading frame while an attachment is fetched", () => {
    const html = render({
      kind: "image",
      media: { kind: "image", source: { type: "attachment", id: "shot.png", mimeType: "image/png", size: 10 }, alt: "Shot" },
    })
    expect(html).toContain('data-media-state="loading"')
  })

  it("renders a video with native controls inside a media frame", () => {
    const html = render({
      kind: "video",
      media: { kind: "video", source: { type: "url", url: "https://example.com/demo.mp4" }, alt: "Demo", title: "Walkthrough" },
      poster: { type: "url", url: "https://example.com/poster.png" },
    })
    expect(html).toContain('data-ui="video"')
    expect(html).toContain("<video")
    expect(html).toContain("controls")
    expect(html).toContain('poster="https://example.com/poster.png"')
    expect(html).toContain("Walkthrough")
  })

  it("renders a carousel of mixed images and videos on the BoardUI carousel", () => {
    const html = render({
      kind: "carousel",
      title: "Evidence",
      items: [
        { kind: "image", source: { type: "url", url: "https://example.com/a.png" }, alt: "A", caption: "First" },
        { kind: "video", source: { type: "url", url: "https://example.com/b.mp4" }, alt: "B" },
      ],
    })
    expect(html).toContain('data-ui="carousel"')
    expect(html).toContain('aria-roledescription="carousel"')
    expect(html.match(/aria-roledescription="slide"/g)).toHaveLength(2)
    expect(html).toContain("<video")
    expect(html).toContain("First")
  })

  it("renders metric tiles with a toned delta chip", () => {
    const html = render({
      kind: "metrics",
      title: "Build",
      items: [
        { label: "Tests", value: "512", delta: "+12", tone: "success" },
        { label: "Flakes", value: "0" },
      ],
    })
    expect(html).toContain('data-ui="metrics"')
    expect(html).toContain('data-metric="Tests"')
    expect(html).toContain("bg-status-lime-background")
    expect(html).toContain("+12")
    expect(html).toContain("Flakes")
  })

  it("renders a table with its columns and rows", () => {
    const html = render({ kind: "table", title: "Checks", columns: ["Check", "Result"], rows: [["typecheck", "pass"], ["lint", "pass"]] })
    expect(html).toContain('data-ui="table"')
    expect(html).toContain("bui-table")
    expect(html).toContain("Check")
    expect(html).toContain("typecheck")
    expect(html.match(/pass/g)).toHaveLength(2)
  })

  it("renders a callout with its semantic tone", () => {
    for (const tone of ["neutral", "info", "success", "warning", "danger"] as const) {
      const html = render({ kind: "callout", tone, title: "Heads up", body: "Body text" })
      expect(html).toContain(`data-ui-tone="${tone}"`)
      expect(html).toContain("Heads up")
      expect(html).toContain("Body text")
    }
  })
})
