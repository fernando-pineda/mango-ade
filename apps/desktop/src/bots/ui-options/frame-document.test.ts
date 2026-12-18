import { describe, expect, it } from "vitest"

import { MOCKUP_CSP, mockupDocument } from "./frame-document"

describe("mockupDocument", () => {
  it("locks the frame down with a strict CSP and carries Mango's theme tokens and scheme", () => {
    const html = mockupDocument('<div class="flex">A</div>', ".flex{display:flex}", { dark: true, tokens: { "--mango-bg": "#111", "--mango-font": '"Inter Variable", sans-serif' } })
    expect(MOCKUP_CSP).toBe("default-src 'none'; style-src 'unsafe-inline'; img-src data: https:; font-src data:;")
    expect(html).toContain(`<meta http-equiv="Content-Security-Policy" content="${MOCKUP_CSP}">`)
    expect(html.indexOf("Content-Security-Policy")).toBeLessThan(html.indexOf("<style>"))
    expect(html).toContain('<html class="dark">')
    expect(html).toContain('--mango-bg: #111; --mango-font: "Inter Variable", sans-serif; color-scheme: dark;')
    expect(html).toContain("body { margin: 0; font-family: var(--mango-font); }")
    expect(html).toMatch(/@font-face \{ font-family: "Inter Variable";[^}]*src: url\(data:font\/woff2;base64,[A-Za-z0-9+/=]{1000,}\) format\("woff2-variations"\); \}/)
    expect(html).toContain('<style>.flex{display:flex}</style></head><body><div class="flex">A</div></body>')
  })

  it("cannot be broken out of its style element by generated CSS", () => {
    const html = mockupDocument("<p>A</p>", ".x::after{content:'</style><script>alert(1)</script>'}", { dark: false, tokens: {} })
    expect(html).not.toContain("</style><script>")
    expect(html).toContain('<html class="light">')
    expect(html.match(/<\/style>/g)).toHaveLength(2)
  })
})
