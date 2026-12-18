// @vitest-environment jsdom
import { describe, expect, it } from "vitest"

import { safeMediaUrl, sanitizeMockup } from "./sanitize"

describe("sanitizeMockup", () => {
  it("strips scripts, embedded frames, inline handlers and script URLs", () => {
    const { markup } = sanitizeMockup(
      [
        '<div class="flex" onclick="alert(1)" ONMOUSEOVER="alert(2)">Card</div>',
        "<script>alert(3)</script><SCRIPT src=https://example.com/x.js></SCRIPT>",
        '<svg><script>alert(4)</script><a href="javascript:alert(5)"><text>x</text></a><animate attributeName="href" values="javascript:alert(6)"/></svg>',
        '<iframe srcdoc="<script>alert(7)</script>"></iframe><object data="x.swf"></object><embed src="x.swf">',
        '<a href=" jAvA&#x09;script:alert(8)" class="underline">link</a><form action="https://example.com"><button formaction="javascript:alert(9)">Go</button></form>',
        '<img src="javascript:alert(10)" class="size-4"><img src="https://example.com/a.png" alt="ok"><img src="data:image/svg+xml,<svg onload=alert(11)>">',
        '<meta http-equiv="refresh" content="0;url=https://example.com"><link rel="stylesheet" href="https://example.com/a.css"><base href="https://example.com/">',
      ].join(""),
    )
    expect(markup).not.toMatch(/script|alert|onclick|onmouseover|<iframe|<object|<embed|<meta|<link|<base|<animate|href=|action=/i)
    expect(markup).toContain('<div class="flex">Card</div>')
    expect(markup).toContain('<img src="https://example.com/a.png" alt="ok">')
    expect(markup).toContain('<a class="underline">link</a>')
  })

  it("keeps style blocks from a full document and collects every class once, sorted", () => {
    const { markup, classes } = sanitizeMockup(
      '<html><head><style>.ring { outline: 1px solid red }</style></head><body><main class="grid  gap-4 dark:bg-zinc-900"><svg class="size-4 gap-4"></svg><p class="text-[#ff0000]">Hi</p></main></body></html>',
    )
    expect(markup.startsWith("<style>.ring { outline: 1px solid red }</style><main")).toBe(true)
    expect(classes).toEqual(["dark:bg-zinc-900", "gap-4", "grid", "size-4", "text-[#ff0000]"])
  })

  it("only allows https and raster data images as media", () => {
    expect(safeMediaUrl("https://example.com/a.png")).toBe(true)
    expect(safeMediaUrl("data:image/png;base64,AAAA")).toBe(true)
    expect(safeMediaUrl("data:image/svg+xml,<svg/>")).toBe(false)
    expect(safeMediaUrl("http://example.com/a.png")).toBe(false)
    expect(safeMediaUrl("  JaVaScRiPt:alert(1)")).toBe(false)
    expect(sanitizeMockup('<img srcset="https://example.com/a.png 1x, data:image/png;base64,AA 2x">').markup).toContain("srcset=")
    expect(sanitizeMockup('<img srcset="https://example.com/a.png 1x, javascript:alert(1) 2x">').markup).not.toContain("srcset=")
  })
})
