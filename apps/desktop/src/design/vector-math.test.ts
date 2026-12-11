import { describe, expect, it } from "vitest"

import type { VectorPath } from "./types"
import { classify, cubicAt, insertPoint, moveHandle, nearestOnPath, normalizePaths, parsePathData, pathToD, pathsBounds, segments, splitCubic, svgToPaths } from "./vector-math"

describe("SVG path data", () => {
  it("parses absolute and relative lines, curves and closes into editable paths", () => {
    const [path] = parsePathData("M10 10 h20 v20 H10 z")
    expect(path?.closed).toBe(true)
    expect(path?.points.map((point) => [point.x, point.y])).toEqual([
      [10, 10],
      [30, 10],
      [30, 30],
      [10, 30],
    ])
    expect(pathToD(path as VectorPath)).toBe("M10 10 L30 10 L30 30 L10 30 Z")
  })

  it("keeps cubic handles and reflects them for smooth S commands", () => {
    const [path] = parsePathData("M0 0 C10 -10 20 -10 30 0 S50 10 60 0")
    const middle = path?.points[1]
    expect(middle?.inHandle).toEqual({ x: 20, y: -10 })
    expect(middle?.outHandle).toEqual({ x: 40, y: 10 })
    expect(middle?.pointType).toBe("symmetric")
    expect(pathToD(path as VectorPath)).toBe("M0 0 C10 -10 20 -10 30 0 C40 10 50 10 60 0")
  })

  it("elevates quadratics and T shorthand to exact cubics", () => {
    const [path] = parsePathData("M0 0 Q30 30 60 0 T120 0")
    expect(path?.points[0]?.outHandle).toEqual({ x: 20, y: 20 })
    expect(path?.points[1]?.inHandle).toEqual({ x: 40, y: 20 })
    expect(path?.points[1]?.outHandle).toEqual({ x: 80, y: -20 })
  })

  it("converts arcs to cubic segments that land on the arc", () => {
    const [path] = parsePathData("M0 50 A50 50 0 0 1 100 50")
    const cubic = segments(path as VectorPath)
    const end = cubic.at(-1)?.[3]
    expect(end).toMatchObject({ x: 100, y: 50 })
    const mid = cubicAt(cubic[0] as never, 1)
    expect(Math.hypot(mid.x - 50, mid.y - 50)).toBeCloseTo(50, 3)
  })

  it("splits multiple subpaths and merges a closing point equal to the start", () => {
    const paths = parsePathData("M0 0 L10 0 L0 0 Z m20 0 l5 5")
    expect(paths).toHaveLength(2)
    expect(paths[0]?.points).toHaveLength(2)
    expect(paths[1]?.points.map((point) => point.x)).toEqual([20, 25])
  })

  it("rejects malformed data", () => {
    expect(() => parsePathData("M0 0 L10")).toThrow()
    expect(() => parsePathData("10 10")).toThrow()
  })
})

describe("Bezier geometry", () => {
  it("splits a cubic with de Casteljau so both halves meet on the curve", () => {
    const cubic = [
      { x: 0, y: 0 },
      { x: 0, y: 100 },
      { x: 100, y: 100 },
      { x: 100, y: 0 },
    ] as const
    const [left, right] = splitCubic([...cubic], 0.5)
    expect(left[3]).toEqual({ x: 50, y: 75 })
    expect(right[0]).toEqual(left[3])
    expect(left[1]).toEqual({ x: 0, y: 50 })
    expect(right[2]).toEqual({ x: 100, y: 50 })
  })

  it("inserts a smooth anchor without changing the curve shape", () => {
    const [path] = parsePathData("M0 0 C0 100 100 100 100 0")
    const split = insertPoint(path as VectorPath, 0, 0.5)
    expect(split.points).toHaveLength(3)
    expect(split.points[1]).toMatchObject({ x: 50, y: 75, pointType: "smooth" })
    const before = cubicAt(segments(path as VectorPath)[0] as never, 0.25)
    const after = cubicAt(segments(split)[0] as never, 0.5)
    expect(after.x).toBeCloseTo(before.x, 6)
    expect(after.y).toBeCloseTo(before.y, 6)
  })

  it("computes tight bounds from curve extrema, not control points", () => {
    const paths = parsePathData("M0 0 C0 100 100 100 100 0")
    expect(pathsBounds(paths)).toEqual({ x: 0, y: 0, width: 100, height: 75 })
    const normalized = normalizePaths(parsePathData("M50 50 L150 80"))
    expect(normalized?.bounds).toEqual({ x: 50, y: 50, width: 100, height: 30 })
    expect(normalized?.paths[0]?.points[1]).toMatchObject({ x: 100, y: 30 })
  })

  it("finds the nearest segment and parameter for click-to-insert", () => {
    const paths = parsePathData("M0 0 L100 0 L100 100")
    const hit = nearestOnPath(paths[0] as VectorPath, { x: 100, y: 52 })
    expect(hit?.segment).toBe(1)
    expect(hit?.t).toBeCloseTo(0.5, 1)
  })

  it("mirrors symmetric handles and breaks them with Alt", () => {
    const point = { x: 0, y: 0, inHandle: { x: -10, y: 0 }, outHandle: { x: 10, y: 0 }, pointType: "symmetric" as const }
    expect(moveHandle(point, "outHandle", { x: 0, y: 20 }, false).inHandle).toEqual({ x: 0, y: -20 })
    const broken = moveHandle(point, "outHandle", { x: 0, y: 20 }, true)
    expect(broken.inHandle).toEqual({ x: -10, y: 0 })
    expect(broken.pointType).toBe("corner")
    expect(classify({ x: 0, y: 0, inHandle: { x: -5, y: 0 }, outHandle: { x: 10, y: 0 }, pointType: "corner" }).pointType).toBe("smooth")
  })
})

describe("SVG import", () => {
  it("reads basic shapes, nested group transforms and skips defs", () => {
    const markup = '<svg viewBox="0 0 100 100"><defs><path d="M0 0 L1 1"/></defs><g transform="translate(10 20)"><rect x="0" y="0" width="10" height="5"/><g transform="scale(2)"><circle cx="5" cy="5" r="5"/></g></g><polygon points="0,0 4,0 4,4"/><line x1="0" y1="0" x2="3" y2="4"/></svg>'
    const paths = svgToPaths(markup)
    expect(paths.map((path) => path.id)).toEqual(["p1", "p2", "p3", "p4"])
    expect(paths[0]?.points[0]).toMatchObject({ x: 10, y: 20 })
    expect(pathsBounds([paths[1] as VectorPath])).toEqual({ x: 10, y: 20, width: 20, height: 20 })
    expect(paths[2]?.closed).toBe(true)
    expect(paths[3]?.closed).toBe(false)
  })

  it("accepts raw path data and enforces the path cap", () => {
    expect(svgToPaths("M0 0 L5 5")).toHaveLength(1)
    const many = "<svg>" + Array.from({ length: 70 }, (_, at) => '<line x1="0" y1="' + String(at) + '" x2="5" y2="5"/>').join("") + "</svg>"
    expect(() => svgToPaths(many)).toThrow(/more than 64 paths/)
  })
})

describe("path data edge cases", () => {
  it("reads compact arc flags", () => {
    const [path] = parsePathData("M0 0a5 5 0 0110 0")
    expect(path?.points.at(-1)).toMatchObject({ x: 10, y: 0 })
  })

  it("rejects numbers after a close command instead of looping", () => {
    expect(() => parsePathData("M0 0 L5 5 Z 3 3")).toThrow()
  })
})
