import { describe, expect, it } from "vitest"

import type { ConfigTable, RunOutput } from "@/lib/ipc"

import { modApi, type ModApi } from "../../api"

import subscriptionUsageMod from "."

const calls: string[][] = []

function mod(config: ConfigTable, output: RunOutput) {
  const run: ModApi["run"] = (place, program, args) => {
    calls.push([place, program, ...args])
    return Promise.resolve(output)
  }
  return subscriptionUsageMod({ ...modApi(config), run })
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
