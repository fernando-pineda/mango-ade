import { renderToStaticMarkup } from "react-dom/server"
import { describe, expect, it } from "vitest"

import type { PromptInputAttachmentFile } from "@/components/ai-elements/prompt-attachments"
import { ComposerAttachmentTile } from "@/components/application/composer-panel/composer-attachment-tile"

import { composerAttachmentKind, landingStep, toComposerAttachment } from "./composer-attachments"

const file = (name: string, mediaType: string, url = ""): PromptInputAttachmentFile => ({
  id: name,
  name,
  mediaType,
  size: 10,
  url,
  file: new File([], name),
})

describe("composerAttachmentKind", () => {
  it.each([
    ["cat.png", "image/png", "blob:cat", "image"],
    ["cat.png", "image/png", "", "file"],
    ["clip.mp4", "video/mp4", "blob:clip", "video"],
    ["clip.mov", "", "blob:clip", "video"],
    ["sheet.xlsx", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", "", "spreadsheet"],
    ["data.csv", "text/csv", "", "spreadsheet"],
    ["deck.pptx", "application/octet-stream", "", "presentation"],
    ["main.rs", "application/octet-stream", "", "code"],
    ["config.json", "application/json", "", "code"],
    ["report.pdf", "application/pdf", "", "document"],
    ["notes.md", "text/markdown", "", "document"],
    ["archive.zip", "application/zip", "", "file"],
    ["logo.svg", "image/svg+xml", "blob:logo", "image"],
    ["logo.svg", "image/svg+xml", "", "file"],
  ])("classifies %s (%s) as %s", (name, mime, url, kind) => {
    expect(composerAttachmentKind(file(name, mime, url))).toBe(kind)
  })
})

describe("toComposerAttachment", () => {
  it("carries the preview url for images and videos only", () => {
    expect(toComposerAttachment(file("cat.png", "image/png", "blob:cat"), 40)).toEqual({ id: "cat.png", name: "cat.png", kind: "image", src: "blob:cat", progress: 40 })
    expect(toComposerAttachment(file("a.pdf", "application/pdf", "blob:a"))).toEqual({ id: "a.pdf", name: "a.pdf", kind: "document" })
  })
})

describe("landingStep", () => {
  it("advances unevenly and closes the ring at 100", () => {
    expect(landingStep(0, 0)).toBeCloseTo(4.9)
    expect(landingStep(0, 3)).toBeCloseTo(9.1)
    expect(landingStep(98, 1)).toBe(100)
  })
})

describe("ComposerAttachmentTile", () => {
  it("draws the ring and hides the dismiss while a file lands", () => {
    const out = renderToStaticMarkup(<ComposerAttachmentTile attachment={{ id: "1", name: "plan.pdf", kind: "document", progress: 40 }} onRemove={() => undefined} />)
    expect(out).toContain('data-attachment-kind="document"')
    expect(out).toContain("40%")
    expect(out).toContain('stroke-dasharray="40 200"')
    expect(out).toContain("pointer-events-none opacity-0 blur-[3px]")
    expect(out).toContain('aria-label="Remove plan.pdf"')
    expect(out).toContain("disabled")
  })

  it("enables the dismiss once the file has landed and names video previews", () => {
    const out = renderToStaticMarkup(<ComposerAttachmentTile attachment={{ id: "1", name: "clip.mp4", kind: "video", src: "blob:clip" }} onRemove={() => undefined} />)
    expect(out).not.toContain("disabled")
    expect(out).toContain('data-remove-attachment="clip.mp4"')
    expect(out).toContain('aria-label="clip.mp4"')
  })

  it("shows the thumbnail for images and a preview for videos", () => {
    const image = renderToStaticMarkup(<ComposerAttachmentTile attachment={{ id: "1", name: "cat.png", kind: "image", src: "blob:cat" }} />)
    expect(image).toContain('src="blob:cat"')
    expect(image).not.toContain("Remove")
    const video = renderToStaticMarkup(<ComposerAttachmentTile attachment={{ id: "2", name: "clip.mp4", kind: "video", src: "blob:clip" }} />)
    expect(video).toContain("<video")
    expect(video).toContain('src="blob:clip"')
  })

  it("falls back to a generic file glyph with its name", () => {
    const out = renderToStaticMarkup(<ComposerAttachmentTile attachment={{ id: "3", name: "archive.zip", kind: "file" }} />)
    expect(out).toContain("archive.zip")
    expect(out).not.toContain("<img")
  })
})
