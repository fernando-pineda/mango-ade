import { deflateRawSync } from "node:zlib"

import { describe, expect, it } from "vitest"

import { commandsToD, decodeFigmaBuffer, decodeKiwi, figmaLink, figmaMessageToNodes, figmaRestToNodes, parseFigmaClipboard, svgToNodes } from "./figma"

class Writer {
  bytes: number[] = []
  uint(value: number) {
    let rest = value
    do {
      const byte = rest & 127
      rest = Math.floor(rest / 128)
      this.bytes.push(rest > 0 ? byte | 128 : byte)
    } while (rest > 0)
  }
  int(value: number) {
    this.uint(value < 0 ? -value * 2 - 1 : value * 2)
  }
  string(value: string) {
    this.bytes.push(...new TextEncoder().encode(value), 0)
  }
  float(value: number) {
    const view = new DataView(new ArrayBuffer(4))
    view.setFloat32(0, value)
    const bits = view.getUint32(0)
    const encoded = ((bits >>> 23) | (bits << 9)) >>> 0
    if ((encoded & 255) === 0) {
      this.bytes.push(0)
      return
    }
    this.bytes.push(encoded & 255, (encoded >>> 8) & 255, (encoded >>> 16) & 255, (encoded >>> 24) & 255)
  }
}

type Field = [name: string, type: string, array: boolean, value: number]
const BUILTIN = ["bool", "byte", "int", "uint", "float", "string", "int64", "uint64"]
const SCHEMA: [name: string, kind: number, fields: Field[]][] = [
  ["NodeType", 0, [["DOCUMENT", "", false, 0], ["CANVAS", "", false, 1], ["FRAME", "", false, 2], ["TEXT", "", false, 3], ["RECTANGLE", "", false, 4]]],
  ["PaintType", 0, [["SOLID", "", false, 0]]],
  ["GUID", 1, [["sessionID", "uint", false, 1], ["localID", "uint", false, 2]]],
  ["Color", 1, [["r", "float", false, 1], ["g", "float", false, 2], ["b", "float", false, 3], ["a", "float", false, 4]]],
  ["Vector", 1, [["x", "float", false, 1], ["y", "float", false, 2]]],
  ["Matrix", 1, [["m00", "float", false, 1], ["m01", "float", false, 2], ["m02", "float", false, 3], ["m10", "float", false, 4], ["m11", "float", false, 5], ["m12", "float", false, 6]]],
  ["ParentIndex", 2, [["guid", "GUID", false, 1], ["position", "string", false, 2]]],
  ["Paint", 2, [["type", "PaintType", false, 1], ["color", "Color", false, 2], ["opacity", "float", false, 3], ["visible", "bool", false, 4]]],
  ["TextData", 2, [["characters", "string", false, 1]]],
  ["FontName", 2, [["family", "string", false, 1], ["style", "string", false, 2]]],
  ["NodeChange", 2, [["guid", "GUID", false, 1], ["parentIndex", "ParentIndex", false, 2], ["type", "NodeType", false, 3], ["name", "string", false, 4], ["size", "Vector", false, 5], ["transform", "Matrix", false, 6], ["fillPaints", "Paint", true, 7], ["cornerRadius", "float", false, 8], ["textData", "TextData", false, 9], ["fontSize", "float", false, 10], ["fontName", "FontName", false, 11]]],
  ["Message", 2, [["nodeChanges", "NodeChange", true, 1]]],
]

function schemaBytes(): Uint8Array {
  const writer = new Writer()
  writer.uint(SCHEMA.length)
  for (const [name, kind, fields] of SCHEMA) {
    writer.string(name)
    writer.bytes.push(kind)
    writer.uint(fields.length)
    for (const [field, type, array, value] of fields) {
      writer.string(field)
      writer.int(kind === 0 ? 0 : BUILTIN.includes(type) ? ~BUILTIN.indexOf(type) : SCHEMA.findIndex(([candidate]) => candidate === type))
      writer.bytes.push(array ? 1 : 0)
      writer.uint(value)
    }
  }
  return Uint8Array.from(writer.bytes)
}

type Change = { id: number; parent: number; position: string; type: number; name: string; size: [number, number]; at: [number, number]; fill?: [number, number, number]; radius?: number; text?: string; fontSize?: number; style?: string }

function messageBytes(changes: Change[]): Uint8Array {
  const writer = new Writer()
  writer.uint(1)
  writer.uint(changes.length)
  for (const change of changes) {
    writer.uint(1)
    writer.uint(0)
    writer.uint(change.id)
    writer.uint(2)
    writer.uint(1)
    writer.uint(0)
    writer.uint(change.parent)
    writer.uint(2)
    writer.string(change.position)
    writer.uint(0)
    writer.uint(3)
    writer.uint(change.type)
    writer.uint(4)
    writer.string(change.name)
    writer.uint(5)
    writer.float(change.size[0])
    writer.float(change.size[1])
    writer.uint(6)
    for (const value of [1, 0, change.at[0], 0, 1, change.at[1]]) writer.float(value)
    if (change.fill !== undefined) {
      writer.uint(7)
      writer.uint(1)
      writer.uint(1)
      writer.uint(0)
      writer.uint(2)
      for (const value of [...change.fill, 1]) writer.float(value)
      writer.uint(4)
      writer.bytes.push(1)
      writer.uint(0)
    }
    if (change.radius !== undefined) {
      writer.uint(8)
      writer.float(change.radius)
    }
    if (change.text !== undefined) {
      writer.uint(9)
      writer.uint(1)
      writer.string(change.text)
      writer.uint(0)
      writer.uint(10)
      writer.float(change.fontSize ?? 16)
      writer.uint(11)
      writer.uint(1)
      writer.string("Inter")
      writer.uint(2)
      writer.string(change.style ?? "Regular")
      writer.uint(0)
    }
    writer.uint(0)
  }
  writer.uint(0)
  return Uint8Array.from(writer.bytes)
}

function figKiwi(schema: Uint8Array, data: Uint8Array): Uint8Array {
  const chunks = [deflateRawSync(schema), deflateRawSync(data)]
  const out = new Uint8Array(12 + chunks.reduce((sum, chunk) => sum + 4 + chunk.length, 0))
  out.set(new TextEncoder().encode("fig-kiwi"), 0)
  const view = new DataView(out.buffer)
  view.setUint32(8, 15, true)
  let at = 12
  for (const chunk of chunks) {
    view.setUint32(at, chunk.length, true)
    out.set(chunk, at + 4)
    at += 4 + chunk.length
  }
  return out
}

describe("figma import", () => {
  it("decodes a Figma clipboard payload into structured layers", async () => {
    const data = messageBytes([
      { id: 0, parent: 0, position: "", type: 0, name: "Document", size: [0, 0], at: [0, 0] },
      { id: 1, parent: 0, position: "!", type: 1, name: "Page 1", size: [0, 0], at: [0, 0] },
      { id: 2, parent: 1, position: "!", type: 2, name: "Card", size: [320, 200], at: [100, 50], fill: [1, 1, 1], radius: 16 },
      { id: 4, parent: 2, position: "#", type: 3, name: "Title", size: [200, 30], at: [24, 24], fill: [0.0667, 0.0706, 0.0784], text: "Hello Figma", fontSize: 24, style: "Semi Bold" },
      { id: 3, parent: 2, position: "\"", type: 4, name: "Swatch", size: [40, 40], at: [24, 120], fill: [1, 0.42, 0] },
    ])
    const buffer = figKiwi(schemaBytes(), data)
    const meta = btoa(JSON.stringify({ fileKey: "AbCdEf123", pasteID: 7, dataType: "scene" }))
    const html = `<meta charset="utf-8"><span data-metadata="<!--(figmeta)${meta}(/figmeta)-->"></span><span data-buffer="<!--(figma)${Buffer.from(buffer).toString("base64")}(/figma)-->"></span>`
    const clipboard = parseFigmaClipboard(html)
    expect(clipboard?.meta).toEqual({ fileKey: "AbCdEf123", pasteID: 7, dataType: "scene" })
    const nodes = figmaMessageToNodes(await decodeFigmaBuffer(clipboard?.buffer ?? new Uint8Array()))
    expect(nodes.map((node) => [node.name, node.kind])).toEqual([["Card", "frame"], ["Swatch", "rect"], ["Title", "text"]])
    const [card, swatch, title] = nodes
    expect(card).toMatchObject({ x: 0, y: 0, width: 320, height: 200, parent: null, style: { fill: "#ffffff", radius: 16 } })
    expect(swatch).toMatchObject({ parent: card?.id, x: 24, y: 120, width: 40, style: { fill: "#ff6b00" } })
    expect(title).toMatchObject({ parent: card?.id, text: { content: "Hello Figma", fontSize: 24, fontWeight: 600, fontFamily: "Inter, ui-sans-serif, system-ui, sans-serif" }, style: { fill: "#111214" } })
  })

  it("refuses payloads that are not Figma layers", async () => {
    expect(parseFigmaClipboard("<p>plain</p>")).toBeNull()
    await expect(decodeFigmaBuffer(new TextEncoder().encode("not-kiwi-data"))).rejects.toThrow("Figma layers")
  })

  it("reads vector command blobs", () => {
    const bytes = new Uint8Array(1 + 8 + 1 + 8 + 1)
    const view = new DataView(bytes.buffer)
    bytes[0] = 1
    view.setFloat32(1, 0, true)
    view.setFloat32(5, 0, true)
    bytes[9] = 2
    view.setFloat32(10, 10, true)
    view.setFloat32(14, 5, true)
    bytes[18] = 0
    expect(commandsToD(bytes)).toBe("M0 0 L10 5 Z")
  })

  it("maps Figma REST nodes with auto layout, gradients, shadows and vectors", () => {
    const nodes = figmaRestToNodes({
      nodes: {
        "1:2": {
          document: {
            type: "FRAME",
            name: "Hero",
            absoluteBoundingBox: { x: 500, y: 300, width: 600, height: 240 },
            fills: [{ type: "GRADIENT_LINEAR", gradientHandlePositions: [{ x: 0, y: 0.5 }, { x: 1, y: 0.5 }], gradientStops: [{ color: { r: 1, g: 0, b: 0, a: 1 }, position: 0 }, { color: { r: 0, g: 0, b: 1, a: 1 }, position: 1 }] }],
            effects: [{ type: "DROP_SHADOW", color: { r: 0, g: 0, b: 0, a: 0.25 }, offset: { x: 0, y: 4 }, radius: 12, spread: 0 }],
            layoutMode: "HORIZONTAL",
            itemSpacing: 12,
            paddingTop: 16,
            paddingRight: 24,
            paddingBottom: 16,
            paddingLeft: 24,
            primaryAxisAlignItems: "SPACE_BETWEEN",
            counterAxisAlignItems: "CENTER",
            clipsContent: true,
            children: [
              { type: "TEXT", name: "Headline", absoluteBoundingBox: { x: 524, y: 316, width: 300, height: 40 }, characters: "Launch", style: { fontFamily: "Inter", fontWeight: 700, fontSize: 32, lineHeightPx: 40, letterSpacing: -0.5, textAlignHorizontal: "CENTER" }, fills: [{ type: "SOLID", color: { r: 0, g: 0, b: 0, a: 1 } }] },
              { type: "VECTOR", name: "Arrow", absoluteBoundingBox: { x: 1000, y: 400, width: 24, height: 24 }, fillGeometry: [{ path: "M0 0L24 12L0 24Z" }], fills: [{ type: "SOLID", color: { r: 0, g: 0, b: 0, a: 1 } }] },
            ],
          },
        },
      },
    })
    const [hero, headline, arrow] = nodes
    expect(hero).toMatchObject({ kind: "frame", name: "Hero", x: 0, y: 0, width: 600, height: 240, frame: { clip: true }, style: { fill: "linear-gradient(90deg, #ff0000 0%, #0000ff 100%)", shadows: [{ x: 0, y: 4, blur: 12, spread: 0, color: "#00000040", inset: false }] } })
    expect(hero?.layout).toEqual({ mode: "flex", direction: "row", gap: 12, padding: [16, 24, 16, 24], align: "center", justify: "space_between", wrap: false })
    expect(headline).toMatchObject({ kind: "text", parent: hero?.id, text: { content: "Launch", fontSize: 32, fontWeight: 700, lineHeight: 1.25, align: "center", letterSpacing: -0.5 } })
    expect(arrow).toMatchObject({ kind: "vector", width: 24, height: 24 })
    expect(arrow?.vector?.paths[0]?.points).toHaveLength(3)
  })

  it("parses Figma links and structured SVG", () => {
    expect(figmaLink("https://www.figma.com/design/AbC123xyz0/Shop?node-id=12-34&t=x")).toEqual({ file: "AbC123xyz0", nodes: "12:34" })
    expect(figmaLink("https://example.com")).toBeNull()
    const nodes = svgToNodes('<svg xmlns="http://www.w3.org/2000/svg" width="200" height="100" viewBox="0 0 200 100"><g id="Card"><rect x="10" y="10" width="80" height="40" rx="8" fill="#ff6b00"/><circle cx="150" cy="50" r="20" fill="#111214"/><text x="10" y="80" font-size="16" fill="#333333">Hi &amp; bye</text><path d="M0 0L10 10" stroke="#000" stroke-width="2" fill="none"/></g></svg>')
    expect(nodes.map((node) => node.kind)).toEqual(["frame", "group", "rect", "ellipse", "text", "vector"])
    expect(nodes[2]).toMatchObject({ x: 10, y: 10, width: 80, height: 40, style: { fill: "#ff6b00", radius: 8 } })
    expect(nodes[3]).toMatchObject({ x: 130, y: 30, width: 40, height: 40 })
    expect(nodes[4]?.text?.content).toBe("Hi & bye")
    expect(nodes[5]).toMatchObject({ style: { fill: null, stroke: { color: "#000", width: 2 } } })
    const exported = svgToNodes('<svg width="400" height="120"><rect x="0" y="0" width="10" height="10"/><text font-size="18" fill="#111111"><tspan x="40" y="60">Pages and</tspan><tspan x="40" y="84">tokens</tspan></text><circle cx="5" cy="5" r="5"/></svg>')
    expect(exported.map((node) => node.kind)).toEqual(["frame", "rect", "text", "ellipse"])
    expect(exported[2]).toMatchObject({ x: 40, text: { content: "Pages and tokens", fontSize: 18 } })
  })

  it("refuses Figma data that would decode forever", () => {
    const schema = [
      { name: "Empty", kind: 1, fields: [] },
      { name: "Message", kind: 2, fields: [{ name: "items", type: "Empty", array: true, value: 1 }, { name: "next", type: "Message", array: false, value: 2 }] },
    ]
    expect(() => decodeKiwi(schema, Uint8Array.from([1, 0x80, 0x80, 0x80, 0x80, 0x40, 0]))).toThrow("too large")
    expect(() => decodeKiwi(schema, new Uint8Array(200).fill(2))).toThrow("nests too deeply")
  })
})
