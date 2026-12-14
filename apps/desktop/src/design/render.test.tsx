import { renderToStaticMarkup } from "react-dom/server"
import { describe, expect, it } from "vitest"

import { filterPages } from "./pages-panel"
import { designStore } from "./store"
import { NodeView } from "./node-view"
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
    const html = renderToStaticMarkup(<NodeView slot={null} index={index} live={false} node={nodes[0] as DesignNode} page={1} />)
    expect(html).toContain('data-node-id="f"')
    expect(html).toContain("display:flex")
    expect(html).toContain("row-gap:12px;column-gap:12px")
    expect(html).toContain("flex-direction:column")
    expect(html).toContain("position:relative;flex-shrink:0;width:100px;height:50px")
    expect(html).toContain("Hello &lt;b&gt;")
    expect(html).toContain("font-size:24px")
  })

  it("renders grid tracks with spans and masonry children at shortest-column positions", () => {
    const grid = [
      node("g", null, { kind: "frame", frame: { breakpoint: "custom", clip: true }, width: 600, height: 400, layout: { mode: "grid", direction: "row", gap: 8, padding: [0, 0, 0, 0], align: "start", justify: "start", wrap: false, columns: "3", rows: "120px auto", autoFlow: "dense" } }),
      node("a", "g", { gridItem: { colSpan: 2, rowSpan: 1 } }),
    ]
    const gridHtml = renderToStaticMarkup(<NodeView slot={null} index={indexNodes(grid)} live={false} node={grid[0] as DesignNode} page={1} />)
    expect(gridHtml).toContain("display:grid")
    expect(gridHtml).toContain("grid-template-columns:repeat(3, minmax(0, 1fr))")
    expect(gridHtml).toContain("grid-template-rows:120px auto")
    expect(gridHtml).toContain("grid-auto-flow:row dense")
    expect(gridHtml).toContain("grid-column:span 2")
    const wall = [
      node("m", null, { kind: "frame", frame: { breakpoint: "custom", clip: true }, width: 340, height: 400, layout: { mode: "masonry", direction: "column", gap: 0, padding: [10, 10, 10, 10], align: "start", justify: "start", wrap: false, columns: "3", columnGap: 10, rowGap: 20 } }),
      node("c1", "m", { height: 100 }),
      node("c2", "m", { height: 50 }),
      node("c3", "m", { height: 80 }),
      node("c4", "m", { height: 30 }),
    ]
    const wallHtml = renderToStaticMarkup(<NodeView slot={null} index={indexNodes(wall)} live={false} node={wall[0] as DesignNode} page={1} />)
    expect(wallHtml).toContain('data-node-id="c4" style="position:absolute;left:120px;top:80px;width:100px;height:30px')
    expect(wallHtml).not.toContain("display:grid")
  })

  it("renders gradients, corner radii, shadows, dashed strokes, units and token bindings", () => {
    const styled = node("s", null, {
      kind: "text",
      style: { fill: "linear-gradient(90deg, #ff6b00 0%, #7c3aed 100%)", stroke: { color: "#111214", width: 2, style: "dashed" }, radius: 0, opacity: 1, corners: [1, 2, 3, 4], shadows: [{ x: 0, y: 4, blur: 8, spread: 0, color: "#000000", inset: true }], blendMode: "multiply" },
      text: { content: "Hi", fontSize: 1.5, fontSizeUnit: "rem", fontWeight: 700, lineHeight: 24, lineHeightUnit: "px", letterSpacing: 2, letterSpacingUnit: "ch", align: "justify", transform: "uppercase", decoration: "underline" },
      bindings: { radius: "md", fontSize: "title" },
    })
    const html = renderToStaticMarkup(<NodeView slot={null} index={indexNodes([styled])} live={false} node={styled} page={1} />)
    expect(html).toContain("background-clip:text")
    expect(html).toContain("box-shadow:inset 0px 4px 8px 0px #000000")
    expect(html).toContain("outline:2px dashed #111214")
    expect(html).toContain("border-radius:var(--ds-radius-md, 0px)")
    expect(html).toContain("font-size:var(--ds-font-title-size, 1.5rem)")
    expect(html).toContain("line-height:24px")
    expect(html).toContain("letter-spacing:2ch")
    expect(html).toContain("text-transform:uppercase")
    expect(html).toContain("mix-blend-mode:multiply")
    expect(html).toContain('data-fx=""')
  })

  it("renders vector paths with pathLength for SVG draw motion and a CSS fallback for shaders off-canvas", () => {
    const vector = node("v", null, {
      kind: "vector",
      style: { fill: null, stroke: { color: "#111214", width: 2 }, radius: 0, opacity: 1 },
      vector: { viewBox: { width: 100, height: 50 }, paths: [{ id: "p1", closed: false, points: [{ x: 0, y: 0, pointType: "corner" }, { x: 100, y: 50, inHandle: { x: 50, y: 50 }, pointType: "smooth" }] }], fillRule: "nonzero", strokeLinecap: "round", strokeLinejoin: "round" },
      motion: { name: "Draw", preset: "svg_draw", trigger: "mount", durationMs: 800, delayMs: 0, iterations: 1, direction: "normal", easing: "ease", overshoot: 0, svgDraw: [0, 1] },
      shader: { enabled: true, preset: "aurora", refract: 50, depth: 50, chroma: 50, frost: 50, tint: "#7c3aed", opacity: 1, speed: 1 },
    })
    const html = renderToStaticMarkup(<NodeView slot={null} index={indexNodes([vector])} live={false} node={vector} page={1} />)
    expect(html).toContain('d="M0 0 C0 0 50 50 100 50"')
    expect(html).toContain('pathLength="1"')
    expect(html).toContain('data-motion-id="v"')
    expect(html).toContain("data-shader-fallback")
    expect(html).toContain('viewBox="0 0 100 50"')
  })

  it("shows JSX as source and waits for a live slot before mounting an HTML frame", () => {
    const code = node("c", null, { kind: "code", code: { language: "jsx", source: "<Button />" } })
    const html = renderToStaticMarkup(<NodeView slot={null} index={indexNodes([code])} live node={code} page={1} />)
    expect(html).toContain("&lt;Button /&gt;")
    expect(html).not.toContain("<iframe")
    const page = node("h", null, { kind: "code", code: { language: "html", source: "<div class=\"p-4\">Hi</div>" } })
    const pending = renderToStaticMarkup(<NodeView slot={null} index={indexNodes([page])} live node={page} page={1} />)
    expect(pending).toContain("data-code-pending")
    expect(pending).not.toContain("<pre")
    expect(pending).not.toContain("Hi</div>")
  })

  it("stops a component that contains an instance of itself instead of recursing forever", () => {
    const loop = node("i", null, { kind: "instance", component: 9 })
    designStore.set({ ...designStore.get(), library: [{ id: 9, name: "Loop", category: "Components", nodes: [{ ...loop, id: "root" }], createdAtMs: 0 }] })
    const html = renderToStaticMarkup(<NodeView slot={null} index={indexNodes([loop])} live={false} node={loop} page={1} />)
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
