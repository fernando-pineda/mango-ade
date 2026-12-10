import { beforeEach, describe, expect, it, vi } from "vitest"

const invokeMock = vi.fn<(command: string, args?: Record<string, unknown>) => Promise<unknown>>()

vi.mock("@tauri-apps/api/core", () => ({
  invoke: (command: string, args?: Record<string, unknown>) => invokeMock(command, args),
}))

import { chatsStore } from "./chat-store"
import type { SessionOptions } from "./ipc"
import { chooseEffort, chooseModel, loadSessionOptions, sessionOptionsStore } from "./session-options"

const SMALL: SessionOptions = {
  models: [
    { id: "demo-small", name: "Demo small", description: null },
    { id: "demo-large", name: "Demo large", description: "Thinks longer" },
  ],
  model: "demo-small",
  efforts: [
    { id: "low", name: "Low", description: null },
    { id: "high", name: "High", description: null },
  ],
  effort: "low",
}

const LARGE: SessionOptions = {
  ...SMALL,
  model: "demo-large",
  efforts: [...SMALL.efforts, { id: "max", name: "Max", description: null }],
}

function options() {
  return sessionOptionsStore.get()["host:3"]
}

describe("session options", () => {
  beforeEach(() => {
    invokeMock.mockReset()
    sessionOptionsStore.set({})
    chatsStore.set(new Map())
  })

  it("loads the models and efforts the agent session reports", async () => {
    invokeMock.mockResolvedValueOnce({ ...SMALL, models: [{ id: "demo-small", name: "Demo small" }, SMALL.models[1]] })
    await loadSessionOptions("host", 3)
    expect(invokeMock).toHaveBeenCalledWith("bot_session_options", { place: "host", bot: 3 })
    expect(options()).toEqual(SMALL)
  })

  it("switches the model and takes the effort list the agent sends back", async () => {
    sessionOptionsStore.set({ "host:3": SMALL })
    let answer: (value: SessionOptions) => void = () => {}
    invokeMock.mockReturnValueOnce(new Promise((resolve) => (answer = resolve)))
    const switching = chooseModel("host", 3, "demo-large")
    expect(options()?.model).toBe("demo-large")
    expect(options()?.efforts).toEqual(SMALL.efforts)
    answer(LARGE)
    await switching
    expect(invokeMock).toHaveBeenCalledWith("set_bot_model", { place: "host", bot: 3, model: "demo-large" })
    expect(options()).toEqual(LARGE)
  })

  it("switches the effort through the agent", async () => {
    sessionOptionsStore.set({ "host:3": LARGE })
    invokeMock.mockResolvedValueOnce({ ...LARGE, effort: "max" })
    await chooseEffort("host", 3, "max")
    expect(invokeMock).toHaveBeenCalledWith("set_bot_effort", { place: "host", bot: 3, effort: "max" })
    expect(options()?.effort).toBe("max")
  })

  it("shows the error and reloads the real options when a switch fails", async () => {
    sessionOptionsStore.set({ "host:3": SMALL })
    invokeMock.mockRejectedValueOnce("the agent refused the model").mockResolvedValueOnce(SMALL)
    await chooseModel("host", 3, "demo-large")
    expect(chatsStore.get().get("host:3")?.error).toBe("the agent refused the model")
    expect(invokeMock).toHaveBeenLastCalledWith("bot_session_options", { place: "host", bot: 3 })
    expect(options()).toEqual(SMALL)
  })

  it("keeps the last options when the agent cannot report them", async () => {
    sessionOptionsStore.set({ "host:3": SMALL })
    invokeMock.mockRejectedValueOnce("not signed in")
    await loadSessionOptions("host", 3)
    expect(options()).toEqual(SMALL)
  })

  it("ignores an older answer that arrives after a newer choice", async () => {
    sessionOptionsStore.set({ "host:3": SMALL })
    let staleAnswer: (value: SessionOptions) => void = () => {}
    invokeMock.mockReturnValueOnce(new Promise((resolve) => (staleAnswer = resolve))).mockResolvedValueOnce(LARGE)
    const loading = loadSessionOptions("host", 3)
    await chooseModel("host", 3, "demo-large")
    staleAnswer(SMALL)
    await loading
    expect(options()).toEqual(LARGE)
  })
})
