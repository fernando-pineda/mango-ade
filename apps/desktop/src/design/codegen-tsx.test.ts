import { describe, expect, it } from "vitest"

import { componentName, pageSource, tokensCss } from "./codegen-tsx"
import { importTsx } from "./import-tsx"
import { DEFAULT_TOKENS } from "./tokens"
import type { DesignNode } from "./types"

function node(partial: Partial<DesignNode> & Pick<DesignNode, "id" | "kind">): DesignNode {
  return { parent: null, name: partial.id, x: 0, y: 0, width: 100, height: 100, visible: true, locked: false, style: { fill: null, stroke: null, radius: 0, opacity: 1 }, frame: null, layout: null, text: null, code: null, component: null, asset: null, ...partial }
}

const page: DesignNode[] = [
  node({ id: "home", name: "Home", kind: "frame", width: 1440, height: 900, style: { fill: "var(--ds-color-surface)", stroke: null, radius: 0, opacity: 1 }, frame: { breakpoint: "desktop", clip: true } }),
  node({ id: "hero", name: "Hero", kind: "group", parent: "home", x: 80, y: 120, width: 640, height: 200, style: { fill: "#fff7ed", stroke: { color: "#e4e6eb", width: 1 }, radius: 16, opacity: 1, shadows: [{ x: 0, y: 8, blur: 24, spread: -8, color: "rgb(0 0 0 / 0.18)", inset: false }] }, layout: { mode: "flex", direction: "row", gap: 16, padding: [24, 32, 24, 32], align: "center", justify: "space_between", wrap: false }, bindings: { gap: "4" } }),
  node({ id: "title", name: "Title", kind: "text", parent: "hero", width: 320, height: 58, style: { fill: "var(--ds-color-ink)", stroke: null, radius: 0, opacity: 1 }, text: { content: "Ship designs as code", fontSize: 48, fontWeight: 700, lineHeight: 1.2, align: "left", letterSpacing: -1, letterSpacingUnit: "px" } }),
  node({ id: "cta", name: "Button", kind: "rect", parent: "hero", width: 140, height: 44, style: { fill: "var(--ds-color-brand)", stroke: null, radius: 10, opacity: 0.9 }, bindings: { radius: "md" } }),
  node({ id: "badge", name: "Badge", kind: "ellipse", parent: "home", x: 1200, y: 40, width: 48, height: 48, style: { fill: "#16a34a", stroke: null, radius: 0, opacity: 1 } }),
  node({ id: "hidden", name: "Hidden", kind: "rect", parent: "home", visible: false }),
]

const context = { library: [], assetName: (id: number) => `asset-${String(id)}.png` }

describe("tsx codegen", () => {
  it("names components and writes token css", () => {
    expect(componentName("home page 2")).toBe("HomePage2")
    expect(componentName("2 col")).toBe("Design2Col")
    expect(tokensCss(DEFAULT_TOKENS)).toContain("--ds-color-brand: #ff6b00;")
  })

  it("emits React + Tailwind with token variables and skips hidden layers", () => {
    const source = pageSource("Home", page, context)
    expect(source).toContain('import "./design-tokens.css"')
    expect(source).toContain("export default function Home() {")
    expect(source).toContain("bg-[var(--ds-color-surface)]")
    expect(source).toContain("gap-[var(--ds-space-4,16px)]")
    expect(source).toContain("rounded-[var(--ds-radius-md,10px)]")
    expect(source).toContain("absolute left-[80px] top-[120px] w-[640px] h-[200px]")
    expect(source).toContain("p-[24px_32px_24px_32px]")
    expect(source).toContain('{"Ship designs as code"}')
    expect(source).toContain("boxShadow: \"0px 8px 24px -8px rgb(0 0 0 / 0.18)\"")
    expect(source).not.toContain("Hidden")
  })

  it("imports its own output back into the same layers", async () => {
    const { nodes, warnings } = await importTsx(pageSource("Home", page, context), "src/design/Home.tsx")
    expect(warnings).toEqual([])
    const byName = new Map(nodes.map((item) => [item.name, item]))
    const home = byName.get("Home")
    expect(home).toMatchObject({ kind: "frame", width: 1440, height: 900, parent: null, style: { fill: "var(--ds-color-surface)" } })
    const hero = byName.get("Hero")
    expect(hero).toMatchObject({ kind: "group", parent: home?.id, x: 80, y: 120, width: 640, height: 200, style: { fill: "#fff7ed", radius: 16, stroke: { color: "#e4e6eb", width: 1 } }, bindings: { gap: "4" } })
    expect(hero?.layout).toMatchObject({ mode: "flex", direction: "row", gap: 16, padding: [24, 32, 24, 32], align: "center", justify: "space_between" })
    expect(hero?.style.shadows).toEqual([{ x: 0, y: 8, blur: 24, spread: -8, color: "rgb(0 0 0 / 0.18)", inset: false }])
    expect(byName.get("Title")).toMatchObject({ kind: "text", parent: hero?.id, width: 320, height: 58, style: { fill: "var(--ds-color-ink)" }, text: { content: "Ship designs as code", fontSize: 48, fontWeight: 700, lineHeight: 1.2, letterSpacing: -1 } })
    expect(byName.get("Button")).toMatchObject({ kind: "rect", width: 140, height: 44, style: { fill: "var(--ds-color-brand)", opacity: 0.9 }, bindings: { radius: "md" } })
    expect(byName.get("Badge")).toMatchObject({ kind: "ellipse", x: 1200, y: 40, width: 48, height: 48 })
    expect(nodes).toHaveLength(5)
  })

  it("imports hand-written Tailwind with block flow, palette colors and text sizes", async () => {
    const source = `export function Card() {\n  return (\n    <section className="w-[400px] p-6 bg-white rounded-xl shadow-md">\n      <h2 className="text-2xl font-semibold text-slate-900">Plan</h2>\n      <p className="text-sm text-slate-500">Billed yearly</p>\n      <button className="mt-4 h-10 w-full rounded-lg bg-blue-600 text-white">Upgrade</button>\n    </section>\n  )\n}\n`
    const { nodes } = await importTsx(source, "Card.tsx")
    const [card, heading, note, button] = nodes
    expect(card).toMatchObject({ kind: "frame", name: "Card", width: 400, style: { fill: "#ffffff", radius: 12 }, layout: { direction: "column", padding: [24, 24, 24, 24] } })
    expect(heading).toMatchObject({ kind: "text", text: { content: "Plan", fontSize: 24, fontWeight: 600 }, style: { fill: "#0f172a" } })
    expect(note).toMatchObject({ kind: "text", text: { content: "Billed yearly", fontSize: 14 }, style: { fill: "#64748b" } })
    expect(button).toMatchObject({ kind: "text", width: 352, height: 40, text: { content: "Upgrade" }, style: { fill: "#ffffff" } })
  })

  it("keeps quotes, backslashes and newlines in layer names valid JSX", async () => {
    const tricky = [
      node({ id: "root", name: 'Say "hi" \\ there\nnow', kind: "frame", width: 400, height: 200 }),
      node({ id: "label", name: 'Label "x"', kind: "text", parent: "root", width: 200, height: 24, text: { content: 'He said "go"', fontSize: 16, fontWeight: 400, lineHeight: 1.4, align: "left" } }),
    ]
    const source = pageSource("Tricky", tricky, context)
    const back = await importTsx(source, "Tricky.tsx")
    expect(back.nodes.map((item) => item.name)).toEqual(['Say "hi" \\ there\nnow', 'Label "x"'])
    expect(pageSource("Empty", [], context)).toContain('<div className="relative" />')
  })

  it("keeps gradient text visible after a round trip", async () => {
    const shiny = [
      node({ id: "box", name: "Box", kind: "frame", width: 400, height: 100 }),
      node({ id: "shine", name: "Shine", kind: "text", parent: "box", width: 300, height: 40, style: { fill: "linear-gradient(90deg, #ff6b00 0%, #7c3aed 100%)", stroke: null, radius: 0, opacity: 1 }, text: { content: "Shine", fontSize: 32, fontWeight: 700, lineHeight: 1.2, align: "left" } }),
    ]
    const back = await importTsx(pageSource("Shiny", shiny, context), "Shiny.tsx")
    expect(back.nodes.find((item) => item.name === "Shine")?.style.fill).toBe("linear-gradient(90deg, #ff6b00 0%, #7c3aed 100%)")
  })
})
