import { beforeEach, describe, expect, it, vi } from "vitest"

vi.mock("./ipc", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./ipc")>()),
  mutateNodes: vi.fn(() => new Promise(() => undefined)),
  getPages: vi.fn(() => Promise.resolve([])),
}))

import { insertNodes } from "./actions"
import { designStore, type DesignState } from "./store"
import { DEFAULT_TOKENS } from "./tokens"
import { indexNodes } from "./tree"
import type { DesignNode, PageSummary } from "./types"
import { cameraStore, setViewportSize } from "./viewport"

function screen(id: string, x: number): DesignNode {
  return { id, parent: null, name: id, kind: "frame", x, y: 0, width: 390, height: 844, visible: true, locked: false, style: { fill: "#fff", stroke: null, radius: 0, opacity: 1 }, frame: { breakpoint: "mobile", clip: true }, layout: null, text: null, code: null, component: null, asset: null }
}

const card: DesignNode = { ...screen("card", 0), kind: "rect", frame: null, width: 200, height: 100 }

function summary(id: number, x: number): PageSummary {
  return { id, name: String(id), position: id, revision: 1, nodeCount: 1, bounds: { x, y: 0, width: 390, height: 844 }, updatedAtMs: 0 }
}

function seed() {
  const home = [screen("home", 0)]
  const faceId = [screen("face", 470)]
  const state: DesignState = {
    place: "local",
    projects: [],
    project: { id: 4, name: "Kora", description: "", settings: { breakpoint: "mobile", theme: "light", repo: null, tokens: DEFAULT_TOKENS, designSystem: null, skills: { enabled: [], custom: [] } }, settingsRaw: "{}", pageCount: 2, createdAtMs: 0, updatedAtMs: 0 },
    pages: [summary(6, 0), summary(7, 470)],
    cache: new Map([
      [6, { revision: 1, nodes: home, index: indexNodes(home) }],
      [7, { revision: 1, nodes: faceId, index: indexNodes(faceId) }],
    ]),
    activePage: 6,
    selection: [],
    tool: "select",
    editing: null,
    library: [],
    assets: [],
    versions: [],
    error: null,
    canUndo: false,
    canRedo: false,
  }
  designStore.set(state)
}

function look(worldX: number, worldY: number) {
  setViewportSize({ width: 1000, height: 800 })
  cameraStore.set({ zoom: 0.5, x: 500 - worldX * 0.5, y: 400 - worldY * 0.5 })
}

function inserted(page: number): DesignNode | undefined {
  return designStore.get().cache.get(page)?.nodes.find((node) => node.name === "card")
}

beforeEach(seed)

describe("library insertion", () => {
  it("drops into the screen under the viewport center even when another page is active", async () => {
    look(660, 400)
    await insertNodes([card])
    expect(inserted(6)).toBeUndefined()
    const node = inserted(7)
    expect(node?.parent).toBe("face")
    expect(node?.x).toBe(90)
    expect(node?.y).toBe(350)
    expect(designStore.get().activePage).toBe(7)
  })

  it("falls back to the active page's screen, centred, instead of a floating orphan", async () => {
    look(3000, 3000)
    await insertNodes([card])
    const node = inserted(6)
    expect(node?.parent).toBe("home")
    expect(node?.x).toBe(95)
    expect(node?.y).toBe(372)
    expect(inserted(7)).toBeUndefined()
  })
})
