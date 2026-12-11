import { describe, expect, it, vi } from "vitest"

vi.mock("@/bots/ipc", () => ({ listBots: vi.fn(), queueBotMessage: vi.fn() }))

import {
  AGENT_SEND_DECLINED_MS,
  AGENT_SEND_GAP_MS,
  agentMessage,
  agentSendStore,
  cancelAgentSend,
  requestAgentSend,
} from "./agent-send"

const APP = { slug: "notes", name: "Notes" }

describe("agent send requests", () => {
  it("asks one request at a time, spaces prompts from the last answer and backs off after a decline", async () => {
    let clock = 10_000
    const now = () => clock
    const first = requestAgentSend("local", APP, "hello", 2, now)
    expect(agentSendStore.get()).toMatchObject({ place: "local", app: APP, text: "hello", botId: 2 })
    await expect(requestAgentSend("local", APP, "again", null, now)).rejects.toThrow("waiting for the owner")
    clock += 20_000
    agentSendStore.get()?.settle(null)
    await expect(first).resolves.toBeUndefined()
    expect(agentSendStore.get()).toBeNull()
    clock += AGENT_SEND_GAP_MS - 1
    await expect(requestAgentSend("local", APP, "soon", null, now)).rejects.toThrow("wait")
    clock += 1
    const declined = requestAgentSend("local", APP, "later", null, now)
    agentSendStore.get()?.settle(new Error("the owner declined"))
    await expect(declined).rejects.toThrow("the owner declined")
    clock += AGENT_SEND_GAP_MS
    await expect(requestAgentSend("local", APP, "nag", null, now)).rejects.toThrow("try again later")
    const other = requestAgentSend("local", { slug: "budget", name: "Budget" }, "fine", null, now)
    cancelAgentSend("local", "notes")
    expect(agentSendStore.get()).not.toBeNull()
    cancelAgentSend("local", "budget")
    await expect(other).rejects.toThrow("the app closed")
    clock += AGENT_SEND_DECLINED_MS
    const allowed = requestAgentSend("local", APP, "after a while", null, now)
    expect(agentSendStore.get()?.text).toBe("after a while")
    agentSendStore.get()?.settle(null)
    await allowed
  })

  it("labels the message with the app it came from", () => {
    expect(agentMessage(APP, "Add a chart")).toBe('From the Mango app "Notes" (notes):\nAdd a chart')
  })
})
