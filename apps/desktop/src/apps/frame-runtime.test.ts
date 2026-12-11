import { readFileSync } from "node:fs"
import { fileURLToPath } from "node:url"
import { runInNewContext } from "node:vm"

import { describe, expect, it } from "vitest"

const SOURCE = readFileSync(fileURLToPath(new URL("./frame-runtime.js", import.meta.url)), "utf8")

type Listener = (event: { source: unknown; data: unknown }) => void

function boot(theme: "light" | "dark" = "light") {
  const posted: Record<string, unknown>[] = []
  const parent = { postMessage: (message: Record<string, unknown>) => posted.push(message) }
  const listeners: Listener[] = []
  const classes = new Set<string>()
  const values: Record<string, string> = {}
  const style = {
    setProperty(name: string, value: string) {
      values[name] = value
    },
  }
  let removed = false
  const window: Record<string, unknown> = {
    parent,
    addEventListener: (type: string, listener: Listener) => {
      if (type === "message") listeners.push(listener)
    },
  }
  const document = {
    currentScript: {
      dataset: { mangoToken: "tok", mangoApp: JSON.stringify({ slug: "notes", name: "Notes", place: "local", theme }) },
      remove: () => {
        removed = true
      },
    },
    documentElement: { style: Object.assign(style, { colorScheme: "" }), classList: { toggle: (name: string, on: boolean) => (on ? classes.add(name) : classes.delete(name)) } },
  }
  runInNewContext(SOURCE, { window, document, console })
  const mango = window.mango as {
    app: { slug: string; name: string; place: string; theme: string }
    storage: { get: (key: string) => Promise<unknown>; set: (key: string, value: unknown) => Promise<void>; list: () => Promise<unknown> }
    agent: { send: (text: string, options?: { botId?: number }) => Promise<unknown> }
    theme: { current: string; onChange: (listener: (theme: string) => void) => () => void }
  }
  const deliver = (data: unknown, source: unknown = parent) => {
    for (const listener of listeners) listener({ source, data })
  }
  return { mango, posted, deliver, classes, style: values, removed: () => removed, window }
}

describe("frame runtime", () => {
  it("exposes a frozen window.mango, hides its token script and says ready", () => {
    const { mango, posted, removed, classes, window } = boot("dark")
    expect(removed()).toBe(true)
    expect(posted).toEqual([{ mango: 1, token: "tok", type: "ready" }])
    expect(mango.app).toMatchObject({ slug: "notes", name: "Notes", place: "local", theme: "dark" })
    expect(Object.isFrozen(mango)).toBe(true)
    expect(Object.isFrozen(mango.storage)).toBe(true)
    expect(() => {
      ;(window as { mango: unknown }).mango = null
    }).toThrow()
    expect(classes.has("dark")).toBe(true)
  })

  it("resolves storage calls only from the parent with the right token and parses JSON", async () => {
    const { mango, posted, deliver } = boot()
    const read = mango.storage.get("count")
    const call = posted[1]
    expect(call).toMatchObject({ type: "call", method: "storage.get", params: { key: "count" }, token: "tok" })
    deliver({ mango: 1, token: "tok", type: "result", id: call?.id, ok: true, value: "41" }, {})
    deliver({ mango: 1, token: "nope", type: "result", id: call?.id, ok: true, value: "40" })
    deliver({ mango: 1, token: "tok", type: "result", id: call?.id, ok: true, value: "42" })
    await expect(read).resolves.toBe(42)
    const write = mango.storage.set("todo", { done: false })
    expect(posted[2]).toMatchObject({ method: "storage.set", params: { key: "todo", value: '{"done":false}' } })
    deliver({ mango: 1, token: "tok", type: "result", id: posted[2]?.id, ok: false, error: "stored value too large" })
    await expect(write).rejects.toThrow("stored value too large")
    await expect(mango.storage.set("bad", undefined)).rejects.toThrow("JSON value")
    void mango.agent.send("ship it", { botId: 3 })
    expect(posted.at(-1)).toMatchObject({ method: "agent.send", params: { text: "ship it", botId: 3 } })
  })

  it("applies theme updates and notifies listeners until they unsubscribe", () => {
    const { mango, deliver, classes, style } = boot()
    const seen: string[] = []
    const stop = mango.theme.onChange((theme) => seen.push(theme))
    deliver({ mango: 1, token: "tok", type: "theme", theme: "dark", tokens: { "--mango-bg": "#111", color: "red" } })
    expect(mango.theme.current).toBe("dark")
    expect(classes.has("dark")).toBe(true)
    expect(style["--mango-bg"]).toBe("#111")
    expect(style.color).toBeUndefined()
    stop()
    deliver({ mango: 1, token: "tok", type: "theme", theme: "light", tokens: {} })
    expect(seen).toEqual(["dark"])
    expect(mango.app.theme).toBe("light")
  })

  it("never contains a closing script tag so it can be inlined", () => {
    expect(SOURCE.toLowerCase()).not.toContain("</script")
  })
})
