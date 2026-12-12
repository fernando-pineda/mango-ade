import { renderToStaticMarkup } from "react-dom/server"
import { describe, expect, it } from "vitest"

import fixtures from "../../../../../crates/mango-bots/src/custom_ui_fixtures.json"
import { CustomUiView } from "./custom-ui-view"
import { RENDER_BUDGET } from "./template"

function render(template: unknown, data: unknown = fixtures.sample, onSend: Parameters<typeof CustomUiView>[0]["onSend"] = null, format = 1) {
  return renderToStaticMarkup(<CustomUiView data={JSON.stringify(data)} format={format} name="Deploy status" slug="deploy-status" template={JSON.stringify(template)} onSend={onSend} />)
}

describe("CustomUiView", () => {
  it("renders every template the daemon accepts without an unsupported part", () => {
    for (const fixture of fixtures.valid) {
      const html = render(fixture.template)
      expect(html, fixture.name).toContain('data-ui="custom"')
      expect(html, fixture.name).not.toContain("data-ui-unsupported")
    }
  })

  it("fills the deploy card from data with BoardUI parts", () => {
    const html = render(fixtures.valid[0]?.template)
    expect(html).toContain("api deploy")
    expect(html).toContain("production · 14:02")
    expect(html).toContain("v2.4.1")
    expect(html).toContain("Smoke tests")
    expect(html).toContain("Migrations")
    expect(html).toContain('role="progressbar"')
    expect(html).toContain('data-ui-link="grafana.example.com"')
    expect(html).toContain("Roll back")
    expect(html).not.toContain("href=")
  })

  it("escapes markup, drops unsafe URLs and hides parts whose when is empty", () => {
    const html = render(
      {
        type: "stack",
        children: [
          { type: "text", text: "{{service}}" },
          { type: "link", label: "Open", href: "{{dashboard}}" },
          { type: "image", src: "{{dashboard}}", alt: "shot" },
          { type: "badge", text: "hidden", when: "{{env}}" },
        ],
      },
      { service: "<script>alert(1)</script>", dashboard: "javascript:alert(1)", env: "" },
    )
    expect(html).toContain("&lt;script&gt;alert(1)&lt;/script&gt;")
    expect(html).not.toContain("<script>")
    expect(html).not.toContain("data-ui-link")
    expect(html).not.toContain("<img")
    expect(html).not.toContain("javascript:")
    expect(html).not.toContain("hidden")
  })

  it("loads remote images without a referrer and lazily", () => {
    const html = render({ type: "image", src: "https://example.com/a.png", alt: "chart" }, {})
    expect(html).toContain('referrerPolicy="no-referrer"')
    expect(html).toContain('loading="lazy"')
  })

  it("shows a placeholder for unknown nodes, bad JSON and newer formats", () => {
    expect(render({ type: "stack", children: [{ type: "hologram" }, { type: "text", text: "kept" }] })).toContain('data-ui-unsupported="hologram"')
    expect(render({ type: "stack", children: [{ type: "text", text: "kept" }] })).toContain("kept")
    expect(renderToStaticMarkup(<CustomUiView data="{}" format={1} name="x" slug="x" template="{" onSend={null} />)).toContain('data-ui-unsupported="template"')
    expect(render({ type: "text", text: "a" }, {}, null, 2)).toContain('data-ui-unsupported="format"')
  })

  it("caps what a template can expand to", () => {
    const rows = Array.from({ length: 100 }, (_, index) => ({ name: String(index), children: Array.from({ length: 100 }, () => ({ name: "x" })) }))
    const html = render(
      { type: "each", items: "{{rows}}", as: "row", children: [{ type: "each", items: "{{row.children}}", as: "cell", children: [{ type: "text", text: "cell-{{cell.name}}" }] }] },
      { rows },
    )
    const drawn = html.split("cell-x").length - 1
    expect(drawn).toBeGreaterThan(0)
    expect(drawn).toBeLessThan(RENDER_BUDGET)
    const fields = render(
      { type: "each", items: "{{rows}}", as: "row", children: [{ type: "fields", items: "{{row.children}}" }] },
      { rows: rows.map((row) => ({ children: row.children.map(() => ({ label: "field-x", value: "v" })) })) },
    )
    expect(fields.split("field-x").length - 1).toBeLessThan(RENDER_BUDGET)
    const table = render({ type: "table", columns: ["a", "b", "c", "d"], rows: "{{rows}}" }, { rows: Array.from({ length: 500 }, () => ["t", "t", "t", "t"]) })
    expect(table.split(">t<").length - 1).toBeLessThanOrEqual(RENDER_BUDGET)
  })

  it("disables buttons in a preview without a sender", () => {
    const html = render({ type: "button", label: "Go", send: "Ship {{service}}" })
    expect(html).toContain('data-ui-button=""')
    expect(html).toContain("disabled")
    expect(html).toContain('title="[Button &quot;Go&quot; in Deploy status] Ship api"')
  })
})
