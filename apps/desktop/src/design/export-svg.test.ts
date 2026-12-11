import { describe, expect, it } from "vitest"

import { parseShadows, type SceneNode } from "./export-scene"
import { sceneSvg } from "./export-svg"

function scene(extra: Partial<SceneNode>): SceneNode {
  return { id: "a", name: "Card", kind: "group", x: 10, y: 20, width: 100, height: 50, radii: [8, 8, 8, 8], fill: null, stroke: null, shadows: [], opacity: 1, blur: 0, clip: false, text: null, image: null, vector: null, line: null, layout: null, children: [], ...extra }
}

describe("svg export", () => {
  it("parses computed box shadows", () => {
    expect(parseShadows("rgba(0, 0, 0, 0.18) 0px 8px 24px -8px, rgb(228, 230, 235) 0px 0px 0px 1px inset")).toEqual([
      { x: 0, y: 8, blur: 24, spread: -8, color: "rgba(0, 0, 0, 0.18)", inset: false },
      { x: 0, y: 0, blur: 0, spread: 1, color: "rgb(228, 230, 235)", inset: true },
    ])
    expect(parseShadows("none")).toEqual([])
  })

  it("writes layered, named groups with gradients, clips, text and vectors", () => {
    const text = scene({ id: "t", name: "Title & co", kind: "text", x: 20, y: 30, width: 80, height: 20, radii: [0, 0, 0, 0], text: { lines: [{ text: "Hi <there>", x: 0, y: 15, width: 60 }], family: "Inter", size: 16, weight: 600, style: "normal", paint: { kind: "solid", color: "rgb(17, 18, 20)" }, letterSpacing: 0, decoration: "none" } })
    const vector = scene({ id: "v", name: "Arrow", kind: "vector", x: 60, y: 30, width: 24, height: 24, radii: [0, 0, 0, 0], vector: { d: "M0 0L24 12L0 24Z", viewBox: { width: 24, height: 24 }, fill: { kind: "solid", color: "rgb(0, 0, 0)" }, stroke: null, strokeWidth: 0, fillRule: "nonzero", linecap: "round", linejoin: "round", dash: null } })
    const svg = sceneSvg({
      width: 120,
      height: 80,
      nodes: [scene({ fill: { kind: "gradient", gradient: { type: "linear", angle: 90, stops: [{ color: "rgb(255, 0, 0)", at: 0 }, { color: "rgb(0, 0, 255)", at: 100 }] } }, stroke: { color: "rgb(0, 0, 0)", width: 2, dash: [] }, shadows: [{ x: 0, y: 4, blur: 8, spread: 0, color: "rgba(0, 0, 0, 0.2)", inset: false }], clip: true, children: [text, vector] })],
    })
    expect(svg).toMatch(/^<svg xmlns="http:\/\/www.w3.org\/2000\/svg"[^>]* width="120" height="80" viewBox="0 0 120 80"/)
    expect(svg).toMatch(/<linearGradient id="g\d+" gradientUnits="userSpaceOnUse" x1="10" y1="45" x2="110" y2="45">/)
    expect(svg).toContain('<g id="Card" data-name="Card" data-kind="group" filter="url(#f')
    expect(svg).toMatch(/<rect x="10" y="20" width="100" height="50" rx="8" fill="url\(#g\d+\)"\/>/)
    expect(svg).toContain('<rect x="11" y="21" width="98" height="48" rx="7" fill="none" stroke="rgb(0, 0, 0)" stroke-width="2"/>')
    expect(svg).toContain('<g id="Title-co" data-name="Title &amp; co" data-kind="text">')
    expect(svg).toContain('<tspan x="20" y="45">Hi &lt;there&gt;</tspan>')
    expect(svg).toContain('viewBox="0 0 24 24" preserveAspectRatio="none" overflow="visible"><path d="M0 0L24 12L0 24Z" fill="rgb(0, 0, 0)"')
    expect(svg).toMatch(/<clipPath id="c\d+"><rect x="10" y="20" width="100" height="50" rx="8"\/><\/clipPath>/)  })
})
