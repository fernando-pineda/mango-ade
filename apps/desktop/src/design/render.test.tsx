import { renderToStaticMarkup } from "react-dom/server"
import { describe, expect, it } from "vitest"

import { filterPages } from "./pages-panel"
import { designStore } from "./store"
import { codeDocument, NodeView } from "./node-view"
import { indexNodes } from "./tree"
import type { DesignNode, PageSummary } from "./types"

function node(id: string, parent: string | null, extra: Partial<DesignNode>): DesignNode {
  return { id, parent, name: id, kind: "rect", x: 10, y: 20, width: 100, height: 50, visible: true, locked: false, style: { fill: "#ff0000", stroke: null, radius: 6, opacity: 1 }, frame: null, layout: null, text: null, code: null, component: null, asset: null, ...extra }
}

describe("node rendering", () => {
  it("renders frames, auto layout and text as real DOM with their geometry", () => {
    const nodes = [
      node("f", null, { kind: "frame", frame: { breakpoint: "desktop", clip: true }, width: 1440, height: 900, layout: { direction: "column", gap: 12, padding: [8, 8, 8, 8], align: "center", justify: "start", wrap: false } }),
      node("t", "f", { kind: "text", style: { fill: "var(--color-text-primary)", stroke: null, radius: 0, opacity: 1 }, text: { content: "Hello <b>", fontSize: 24, fontWeight: 600, lineHeight: 1.2, align: "center" } }),
    ]
    const index = indexNodes(nodes)
    const html = renderToStaticMarkup(<NodeView flexChild={false} index={index} live={false} node={nodes[0] as DesignNode} page={1} />)
    expect(html).toContain('data-node-id="f"')
    expect(html).toContain("display:flex;flex-direction:column;gap:12px")
    expect(html).toContain("position:relative;flex-shrink:0;width:100px;height:50px")
    expect(html).toContain("Hello &lt;b&gt;")
    expect(html).toContain("font-size:24px")
  })

  it("never lets code nodes run scripts or reach the network", () => {
    const document = codeDocument("<script>alert(1)</script>")
    expect(document).toContain("default-src 'none'")
    const code = node("c", null, { kind: "code", code: { language: "jsx", source: "<Button />" } })
    const html = renderToStaticMarkup(<NodeView flexChild={false} index={indexNodes([code])} live node={code} page={1} />)
    expect(html).toContain("&lt;Button /&gt;")
    expect(html).not.toContain("<iframe")
  })

  it("stops a component that contains an instance of itself instead of recursing forever", () => {
    const loop = node("i", null, { kind: "instance", component: 9 })
    designStore.set({ ...designStore.get(), library: [{ id: 9, name: "Loop", category: "Components", nodes: [{ ...loop, id: "root" }], createdAtMs: 0 }] })
    const html = renderToStaticMarkup(<NodeView flexChild={false} index={indexNodes([loop])} live={false} node={loop} page={1} />)
    expect(html).toContain("Component nested too deep")
    expect(html.split("Component nested too deep").length - 1).toBe(1)
  })

  it("filters hundreds of pages by name", () => {
    const pages: PageSummary[] = Array.from({ length: 400 }, (_, id) => ({ id, name: id % 2 === 0 ? `Checkout ${String(id)}` : `Signup ${String(id)}`, position: id, revision: 1, nodeCount: 1, bounds: null, updatedAtMs: 0 }))
    expect(filterPages(pages, "check")).toHaveLength(200)
    expect(filterPages(pages, "  ")).toHaveLength(400)
    expect(filterPages(pages, "signup 399")).toHaveLength(1)
  })
})
