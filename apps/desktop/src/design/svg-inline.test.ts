// @vitest-environment jsdom
import { describe, expect, it } from "vitest"

import { isInlineSvg, sanitizeSvg, svgDataUrl } from "./svg-inline"

describe("inline svg", () => {
  it("accepts a single root svg and rejects html, scripts and styles", () => {
    expect(isInlineSvg('  <svg viewBox="0 0 24 24"><path d="M0 0h24"/></svg>\n')).toBe(true)
    expect(isInlineSvg("<div><svg></svg></div>")).toBe(false)
    expect(isInlineSvg("<svg><script>alert(1)</script></svg>")).toBe(false)
    expect(isInlineSvg("<svg><style>*{display:none}</style></svg>")).toBe(false)
    expect(isInlineSvg("<svg><foreignObject><div></div></foreignObject></svg>")).toBe(false)
    expect(sanitizeSvg("<svg></svg><svg></svg>", "p")).toBeNull()
    expect(sanitizeSvg("<p>hi</p>", "p")).toBeNull()
  })

  it("keeps drawing markup and parses sloppy svg without a namespace", () => {
    const out = sanitizeSvg('<svg width="24" height="24" viewBox="0 0 24 24" fill="none"><path d="M3 10l9-7 9 7v10H3z" stroke="#fff" stroke-width="2"/><circle cx="12" cy="12" r="3" fill="white"/></svg>', "p")
    expect(out).toBe('<svg width="24" height="24" viewBox="0 0 24 24" fill="none"><path d="M3 10l9-7 9 7v10H3z" stroke="#fff" stroke-width="2"></path><circle cx="12" cy="12" r="3" fill="white"></circle></svg>')
  })

  it("drops event handlers, javascript links, external urls and app-facing attributes", () => {
    const out = sanitizeSvg(
      '<svg onload="alert(1)" class="fixed inset-0" data-node-id="f1" tabindex="0"><a href="javascript:alert(1)"><rect width="9" height="9"/></a><rect onclick="x()" fill="url(https://evil.test/a.png)" style="position:fixed;fill:red;pointer-events:auto;background:url(https://evil.test/b)" pointer-events="all" width="1" height="1"/><image href="https://evil.test/c.png"/><image href="data:image/png;base64,AAAA"/><use href="https://evil.test/sprite.svg#i"/><animate attributeName="href" to="javascript:alert(1)"/><set attributeName="onclick" to="alert(1)"/></svg>',
      "p",
    ) ?? ""
    expect(out).not.toMatch(/onload|onclick|javascript|evil\.test|class=|data-node-id|tabindex|position|pointer-events|<a|<set|<animate/)
    expect(out).toContain('<image href="data:image/png;base64,AAAA"></image>')
    expect(out).toContain('<rect width="1" height="1"></rect>')
  })

  it("prefixes ids and rewrites every internal reference", () => {
    const out = sanitizeSvg(
      '<svg><defs><linearGradient id="g"><stop offset="0" stop-color="#f00"/></linearGradient><path id="arc" d="M0 0"/></defs><circle id="ring" fill="url(#g)" style="stroke:url(\'#g\')" r="4"/><use xlink:href="#arc"/><animate begin="ring.click" attributeName="r" to="8"/><rect fill="url(#missing)"/></svg>',
      "svg1",
    ) ?? ""
    expect(out).toContain('id="svg1-g"')
    expect(out).toContain('fill="url(#svg1-g)"')
    expect(out).toContain('style="stroke:url(#svg1-g)"')
    expect(out).toContain('<use href="#svg1-arc"></use>')
    expect(out).toContain('begin="svg1-ring.click"')
    expect(out).toContain("<rect></rect>")
    expect(out).not.toContain('id="g"')
  })

  it("exports sanitized markup as a standalone svg image at the layer size", () => {
    const url = svgDataUrl('<svg width="24" height="24"><circle r="4"></circle></svg>', 48, 32)
    expect(url.startsWith("data:image/svg+xml;charset=utf-8,")).toBe(true)
    const document = new DOMParser().parseFromString(decodeURIComponent(url.slice(url.indexOf(",") + 1)), "image/svg+xml")
    expect(document.getElementsByTagName("parsererror")).toHaveLength(0)
    expect(document.documentElement.getAttribute("width")).toBe("48")
    expect(document.getElementsByTagName("circle")).toHaveLength(1)
  })

  it("drops editor namespaces and commented styles so exports stay valid XML and clicks stay on the canvas", () => {
    const out = sanitizeSvg('<svg xmlns:inkscape="http://www.inkscape.org/namespaces/inkscape" inkscape:version="1.3" xml:space="preserve"><rect sodipodi:type="x" inkscape:label="Bg" style="/**/pointer-events:auto;/**/position:fixed" width="4" height="4"/></svg>', "p") ?? ""
    expect(out).toBe('<svg xml:space="preserve"><rect width="4" height="4"></rect></svg>')
    const document = new DOMParser().parseFromString(decodeURIComponent(svgDataUrl(out, 4, 4).split(",")[1] ?? ""), "image/svg+xml")
    expect(document.getElementsByTagName("parsererror")).toHaveLength(0)
  })

  it("escapes text so it cannot break out of the svg", () => {
    const out = sanitizeSvg("<svg><text>&lt;/svg&gt;&lt;img src=x onerror=alert(1)&gt;</text></svg>", "p") ?? ""
    expect(out).toBe("<svg><text>&lt;/svg&gt;&lt;img src=x onerror=alert(1)&gt;</text></svg>")
  })
})
