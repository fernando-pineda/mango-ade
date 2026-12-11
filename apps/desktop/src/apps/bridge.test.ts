import { describe, expect, it, vi } from "vitest"

import { BRIDGE_LIMITS, createBridge, readFrameMessage, type BridgeHandlers } from "./bridge"

const TOKEN = "t0k3n"

function setup(overrides: Partial<BridgeHandlers> = {}) {
  const posted: Record<string, unknown>[] = []
  const frame = {
    postMessage: vi.fn((message: unknown) => {
      posted.push(message as Record<string, unknown>)
    }),
  }
  const store = new Map<string, string>()
  const handlers: BridgeHandlers = {
    get: vi.fn((key: string) => Promise.resolve(store.get(key) ?? null)),
    set: vi.fn((key: string, value: string | null) => {
      if (value === null) store.delete(key)
      else store.set(key, value)
      return Promise.resolve()
    }),
    list: vi.fn(() => Promise.resolve([...store.keys()])),
    send: vi.fn(() => Promise.resolve()),
    backendCall: vi.fn((method: string, params: string) => Promise.resolve(JSON.stringify({ method, params: JSON.parse(params) as unknown }))),
    backendStatus: vi.fn(() => Promise.resolve({ state: "running" as const, error: null, updatedAtMs: 5 })),
    ...overrides,
  }
  const bridge = createBridge({ token: TOKEN, target: () => frame, handlers })
  const call = (id: number, method: string, params: unknown, extra: Record<string, unknown> = {}) =>
    bridge.handle({ source: frame, origin: "null", data: { mango: 1, token: TOKEN, type: "call", id, method, params, ...extra } })
  const settled = () => new Promise((resolve) => setTimeout(resolve, 0))
  return { bridge, frame, posted, store, handlers, call, settled }
}

describe("frame message validation", () => {
  const frame = {}
  const ready = { mango: 1, token: TOKEN, type: "ready" }

  it("accepts only the mounted frame, an opaque origin and the frame token", () => {
    expect(readFrameMessage({ source: frame, origin: "null", data: ready }, TOKEN, frame)).toEqual({ type: "ready" })
    expect(readFrameMessage({ source: {}, origin: "null", data: ready }, TOKEN, frame)).toBeNull()
    expect(readFrameMessage({ source: frame, origin: "tauri://localhost", data: ready }, TOKEN, frame)).toBeNull()
    expect(readFrameMessage({ source: frame, origin: "null", data: { ...ready, token: "other" } }, TOKEN, frame)).toBeNull()
    expect(readFrameMessage({ source: frame, origin: "null", data: ready }, TOKEN, null)).toBeNull()
    expect(readFrameMessage({ source: null, origin: "null", data: ready }, TOKEN, null)).toBeNull()
    for (const data of [null, "ready", { type: "ready" }, { ...ready, mango: 2 }, { ...ready, type: "call", id: 0 }]) {
      expect(readFrameMessage({ source: frame, origin: "null", data }, TOKEN, frame)).toBeNull()
    }
  })

  it("answers unknown methods and bad params with an error instead of running them", () => {
    const bad = (method: string, params: unknown) =>
      readFrameMessage({ source: frame, origin: "null", data: { mango: 1, token: TOKEN, type: "call", id: 4, method, params } }, TOKEN, frame)
    expect(bad("storage.get", { key: "a" })).toMatchObject({ type: "call", call: { method: "storage.get" } })
    expect(bad("tauri.invoke", {})).toMatchObject({ type: "invalid", id: 4 })
    expect(bad("storage.get", { key: "" })).toMatchObject({ type: "invalid" })
    expect(bad("storage.get", { key: "k".repeat(BRIDGE_LIMITS.keyBytes + 1) })).toMatchObject({ type: "invalid" })
    expect(bad("storage.set", { key: "a", value: "x".repeat(BRIDGE_LIMITS.valueBytes + 1) })).toMatchObject({ type: "invalid" })
    expect(bad("agent.send", { text: "x".repeat(BRIDGE_LIMITS.textChars + 1), botId: null })).toMatchObject({ type: "invalid" })
    expect(bad("agent.send", { text: "hi", botId: 1.5 })).toMatchObject({ type: "invalid" })
    expect(bad("backend.call", { method: "quotes", params: "{}" })).toMatchObject({ type: "call", call: { method: "backend.call" } })
    expect(bad("backend.call", { method: "", params: "{}" })).toMatchObject({ type: "invalid" })
    expect(bad("backend.call", { method: "x".repeat(BRIDGE_LIMITS.methodChars + 1), params: "{}" })).toMatchObject({ type: "invalid" })
    expect(bad("backend.call", { method: "quotes", params: "x".repeat(BRIDGE_LIMITS.paramsBytes + 1) })).toMatchObject({ type: "invalid" })
    expect(bad("backend.call", { method: "quotes", params: {} })).toMatchObject({ type: "invalid" })
    expect(bad("backend.call", { slug: "other-app", method: "quotes", params: "{}" })).toMatchObject({ type: "call", call: { params: { method: "quotes", params: "{}" } } })
  })
})

describe("backend bridge", () => {
  it("calls this frame's backend and forwards its status and events to the frame", async () => {
    const { bridge, posted, handlers, call, settled } = setup()
    call(1, "backend.call", { method: "quotes", params: '{"symbol":"AAPL"}' })
    call(2, "backend.status", {})
    await settled()
    expect(handlers.backendCall).toHaveBeenCalledWith("quotes", '{"symbol":"AAPL"}')
    expect(posted).toContainEqual({ mango: 1, token: TOKEN, type: "result", id: 1, ok: true, value: '{"method":"quotes","params":{"symbol":"AAPL"}}' })
    expect(posted).toContainEqual({ mango: 1, token: TOKEN, type: "result", id: 2, ok: true, value: { state: "running", error: null, updatedAtMs: 5 } })
    bridge.sendBackendEvent("tick", '{"n":1}')
    bridge.sendBackendStatus({ state: "failed", error: "cargo build failed", updatedAtMs: 6 })
    expect(posted.slice(-2)).toEqual([
      { mango: 1, token: TOKEN, type: "backend-event", event: "tick", data: '{"n":1}' },
      { mango: 1, token: TOKEN, type: "backend-status", status: { state: "failed", error: "cargo build failed", updatedAtMs: 6 } },
    ])
  })

  it("passes backend errors back to the frame", async () => {
    const { posted, call, settled } = setup({ backendCall: () => Promise.reject(new Error("the backend failed to build; read its logs")) })
    call(3, "backend.call", { method: "quotes", params: "{}" })
    await settled()
    expect(posted).toContainEqual({ mango: 1, token: TOKEN, type: "result", id: 3, ok: false, error: "the backend failed to build; read its logs" })
  })
})

describe("bridge", () => {
  it("round-trips storage through the handlers and tags every reply with the token", async () => {
    const { call, posted, settled, store } = setup()
    expect(call(1, "storage.set", { key: "count", value: "3" })).toBe("call")
    await settled()
    call(2, "storage.get", { key: "count" })
    call(3, "storage.list", {})
    call(4, "storage.delete", { key: "count" })
    await settled()
    await settled()
    expect(store.size).toBe(0)
    expect(posted).toEqual([
      { mango: 1, token: TOKEN, type: "result", id: 1, ok: true, value: null },
      { mango: 1, token: TOKEN, type: "result", id: 2, ok: true, value: "3" },
      { mango: 1, token: TOKEN, type: "result", id: 3, ok: true, value: ["count"] },
      { mango: 1, token: TOKEN, type: "result", id: 4, ok: true, value: null },
    ])
  })

  it("coalesces rapid writes to one key, keeps the last value and reads it back before it lands", async () => {
    let release: () => void = () => {}
    const set = vi.fn<BridgeHandlers["set"]>(() => new Promise<void>((resolve) => (release = resolve)))
    const { call, posted, settled, handlers } = setup({ set })
    call(1, "storage.set", { key: "draft", value: "1" })
    call(2, "storage.set", { key: "draft", value: "2" })
    call(3, "storage.set", { key: "draft", value: "3" })
    call(4, "storage.get", { key: "draft" })
    await settled()
    expect(posted).toEqual([{ mango: 1, token: TOKEN, type: "result", id: 4, ok: true, value: "3" }])
    expect(handlers.get).not.toHaveBeenCalled()
    release()
    await settled()
    release()
    await settled()
    expect(set.mock.calls).toEqual([
      ["draft", "1"],
      ["draft", "3"],
    ])
    expect(posted.map((message) => message.id)).toEqual([4, 1, 2, 3])
  })

  it("rejects calls past the in-flight cap and reports handler failures", async () => {
    const never = new Promise<string | null>(() => {})
    const { call, posted, settled } = setup({ get: () => never, send: () => Promise.reject(new Error("the owner declined")) })
    for (let id = 1; id <= BRIDGE_LIMITS.inFlight; id += 1) call(id, "storage.get", { key: "k" })
    call(99, "storage.get", { key: "k" })
    await settled()
    expect(posted).toEqual([{ mango: 1, token: TOKEN, type: "result", id: 99, ok: false, error: "too many pending requests" }])
    const fresh = setup({ send: () => Promise.reject(new Error("the owner declined")) })
    fresh.call(5, "agent.send", { text: "hello", botId: 2 })
    fresh.call(6, "nope", {})
    await fresh.settled()
    expect(fresh.posted.map(({ id, ok }) => ({ id, ok }))).toEqual([
      { id: 6, ok: false },
      { id: 5, ok: false },
    ])
    expect(typeof fresh.posted[0]?.error).toBe("string")
    expect(fresh.posted[1]?.error).toBe("the owner declined")
  })

  it("still saves the newest queued write after the frame goes away", async () => {
    let release: () => void = () => {}
    const set = vi.fn<BridgeHandlers["set"]>(() => new Promise<void>((resolve) => (release = resolve)))
    const { bridge, call, posted, settled } = setup({ set })
    call(1, "storage.set", { key: "draft", value: '"a"' })
    call(2, "storage.set", { key: "draft", value: '"abc"' })
    bridge.dispose()
    release()
    await settled()
    release()
    await settled()
    expect(set.mock.calls).toEqual([
      ["draft", '"a"'],
      ["draft", '"abc"'],
    ])
    expect(posted).toEqual([])
  })

  it("sends theme updates and goes silent after dispose", async () => {
    const { bridge, call, posted, settled } = setup()
    bridge.sendTheme({ dark: true, tokens: { "--mango-bg": "#000" } })
    expect(posted).toEqual([{ mango: 1, token: TOKEN, type: "theme", theme: "dark", tokens: { "--mango-bg": "#000" } }])
    call(1, "storage.get", { key: "k" })
    bridge.dispose()
    await settled()
    expect(call(2, "storage.get", { key: "k" })).toBeNull()
    bridge.sendTheme({ dark: false, tokens: {} })
    expect(posted).toHaveLength(1)
  })
})
