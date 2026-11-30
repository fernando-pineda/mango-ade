import { describe, expect, it } from "vitest"

import type { ConfigTable, PlaceId, RunOutput } from "@/lib/ipc"

import { modApi, type ModApi } from "../../api"

import subscriptionUsageMod from "."
import { setupStore, type Scan } from "./setup"

const calls: string[][] = []

function mod(config: ConfigTable, output: RunOutput) {
  const run: ModApi["run"] = (place, program, args) => {
    calls.push([place, program, ...args])
    return Promise.resolve(output)
  }
  return subscriptionUsageMod({ ...modApi(config, () => undefined), run })
}

const ok: RunOutput = { code: 0, stdout: '{"items":[{"label":"5h","percent":42}]}', stderr: "" }

describe("subscription usage config", () => {
  it("refuses providers it cannot read", () => {
    expect(() => mod({ providers: [{ id: "nobody", place: "host" }] }, ok)).toThrow("provider nobody needs a command")
    expect(() => mod({ providers: [{ id: "claude", place: "moon" }] }, ok)).toThrow("place")
    expect(() => mod({ providers: [{ id: "x", place: "host", command: [] }] }, ok)).toThrow("command")
    expect(() => mod({ providers: "claude" }, ok)).toThrow("providers")
  })

  it("runs the configured command on its place, or the default command of a known id", async () => {
    calls.length = 0
    const [custom, claude] = mod(
      { providers: [{ id: "gate", place: "local", command: ["fake-usage", "--json"], name: "Gate" }, { id: "claude", place: "host" }] },
      ok,
    ).usage ?? []
    expect([custom?.name, claude?.name]).toEqual(["Gate", "Claude"])
    expect(await custom?.read()).toEqual([{ label: "5h", text: "42%", percent: 42 }])
    await claude?.read().catch(() => null)
    expect(calls.map((call) => call.slice(0, 3))).toEqual([
      ["local", "fake-usage", "--json"],
      ["host", "sh", "-c"],
    ])
  })

  it("reports a failed command by its last stderr line, its exit code or its signal", async () => {
    const read = (output: RunOutput) => mod({ providers: [{ id: "x", place: "host", command: ["x"] }] }, output).usage?.[0]?.read()
    await expect(read({ code: 2, stdout: "", stderr: "warning: slow\nnot signed in\n" })).rejects.toThrow("not signed in")
    await expect(read({ code: 3, stdout: "", stderr: "" })).rejects.toThrow("exit code 3")
    await expect(read({ code: null, stdout: "", stderr: "" })).rejects.toThrow("stopped by a signal")
  })
})

const found = (programs: string[], vault: string[] = []): Scan => ({ programs: new Set(programs), vault: new Set(vault) })

function detect(entries: [PlaceId, Scan][]) {
  setupStore.set({ ...setupStore.get(), scans: new Map(entries), sources: new Map() })
}

function modWith(config: ConfigTable, answer: (place: PlaceId, program: string, args: readonly string[]) => RunOutput) {
  const run: ModApi["run"] = (place, program, args) => {
    calls.push([place, program, ...args])
    return Promise.resolve(answer(place, program, args))
  }
  return subscriptionUsageMod({ ...modApi(config, () => undefined), run })
}

describe("detected providers", () => {
  it("shows a detected provider with an empty config", () => {
    detect([["host", found(["claude", "curl"])], ["local", found([])]])
    expect(mod({}, ok).usage?.map((usage) => usage.id)).toEqual(["claude"])
  })

  it("lets a hand-written table, then a command, take an id before detection, and hides hidden ids", () => {
    detect([["host", found(["claude", "agy", "curl"], ["fal"])]])
    const usage = mod(
      {
        providers: [{ id: "claude", place: "local" }],
        commands: { antigravity: { place: "local", command: "my-agy" }, claude: { place: "host", command: "x" } },
        hidden: ["fal"],
      },
      ok,
    ).usage
    expect(usage?.map((entry) => entry.id)).toEqual(["claude", "antigravity"])
    expect(mod({ hidden: ["claude", "antigravity", "fal"] }, ok).usage).toEqual([])
  })

  it("runs a command line with sh on its place, and the mistral command with the spend parser", async () => {
    detect([])
    calls.length = 0
    const [tool, mistral] =
      modWith(
        { commands: { "My tool": { place: "local", command: "my-usage --json" }, mistral: { place: "host", command: "spend" } } },
        (_place, _program, args) =>
          args[1] === "spend" ? { code: 0, stdout: '{"spend":{"today":1,"week":2,"month":3}}', stderr: "" } : ok,
      ).usage ?? []
    expect(await tool?.read()).toEqual([{ label: "5h", text: "42%", percent: 42 }])
    expect((await mistral?.read())?.map((item) => item.text)).toEqual(["$1.00", "$2.00", "$3.00"])
    expect(calls).toEqual([
      ["local", "sh", "-c", "my-usage --json"],
      ["host", "sh", "-c", "spend"],
    ])
  })

  it("reads on Local when the Host read fails and records where the reading came from", async () => {
    detect([["host", found(["claude"])], ["local", found(["claude"])]])
    const fail: RunOutput = { code: 1, stdout: "", stderr: "not signed in" }
    const reply: RunOutput = { code: 0, stdout: '{"type":"control_response","response":{"subtype":"success","response":{"rate_limits":{"five_hour":{"utilization":12}}}}}', stderr: "" }
    const [claude] = modWith({}, (place) => (place === "host" ? fail : reply)).usage ?? []
    expect((await claude?.read())?.map((item) => item.text)).toEqual(["12%"])
    expect(setupStore.get().sources.get("claude")).toBe("local")
    const [failing] = modWith({}, () => fail).usage ?? []
    await expect(failing?.read()).rejects.toThrow("not signed in")
  })

  it("refuses hidden ids and commands it cannot read", () => {
    expect(() => mod({ hidden: "claude" }, ok)).toThrow("hidden")
    expect(() => mod({ commands: { x: { command: "x" } } }, ok)).toThrow("place")
    expect(() => mod({ commands: { x: { place: "host", command: "" } } }, ok)).toThrow()
  })
})
