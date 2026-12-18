import { beforeEach, describe, expect, it, vi } from "vitest"

vi.mock("./ipc", () => ({
  botGroupHistory: vi.fn(),
  clearBotGroup: vi.fn(),
  sendToBotGroup: vi.fn(() => Promise.resolve()),
  stopBotGroup: vi.fn(() => Promise.resolve()),
  subscribeBotGroup: vi.fn(() => Promise.resolve(true)),
  botOrganization: vi.fn(),
  listBots: vi.fn(),
  botProviders: vi.fn(),
  checkBotProviders: vi.fn(),
  deleteBot: vi.fn(),
  setBotProviderEnabled: vi.fn(),
}))

import {
  EMPTY_GROUP_CHAT,
  groupChatsStore,
  loadGroupChat,
  receiveGroupCleared,
  receiveGroupMessage,
  receiveGroupTurn,
  sendGroupChat,
} from "./group-chat-store"
import { botGroupHistory, botOrganization, listBots, sendToBotGroup, subscribeBotGroup, type ChunkDto, type MessageDto } from "./ipc"
import { groupKey, isUnseen, refreshBots, resetBotActivityAndSeen, showGroup, shownBotStore, shownGroupStore } from "./store"

const KEY = groupKey("host", 4)

function reply(id: number, bot: number, text: string): MessageDto {
  return { id, role: "assistant", parts: [{ type: "text", text }], sentAtMs: 100 + id, member: { botId: bot, name: `Bot ${String(bot)}`, avatar: null } }
}

function chat() {
  return groupChatsStore.get().get(KEY) ?? EMPTY_GROUP_CHAT
}

describe("group chat store", () => {
  beforeEach(async () => {
    vi.clearAllMocks()
    resetBotActivityAndSeen()
    shownGroupStore.set(null)
    shownBotStore.set({ place: "host", bot: 7 })
    groupChatsStore.set(new Map())
    vi.mocked(botGroupHistory).mockResolvedValue({ messages: [{ id: 1, role: "user", parts: [{ type: "text", text: "hi" }], sentAtMs: 1 }], replying: [] })
    await loadGroupChat("host", 4)
  })

  it("loads the history, appends new messages once and clears on a group clear", () => {
    expect(chat().messages).toHaveLength(1)
    receiveGroupMessage("host", 4, reply(2, 7, "on it"))
    receiveGroupMessage("host", 4, reply(2, 7, "on it"))
    expect(chat().messages.map((message) => message.id)).toEqual([1, 2])
    receiveGroupCleared("host", 4)
    expect(chat().messages).toEqual([])
  })

  it("streams each replying agent separately and drops its live reply when the turn ends", async () => {
    const chunks = new Map<number, (chunk: ChunkDto) => void>()
    vi.mocked(subscribeBotGroup).mockImplementation((_place, _group, bot, onChunk) => {
      chunks.set(bot, onChunk)
      return Promise.resolve(true)
    })
    receiveGroupTurn("host", 4, 7, true)
    receiveGroupTurn("host", 4, 8, true)
    await Promise.resolve()
    chunks.get(7)?.({ type: "text", delta: "from seven" })
    chunks.get(8)?.({ type: "text", delta: "from eight" })
    expect(chat().replying).toEqual([7, 8])
    expect(chat().live.get(7)).toEqual([{ type: "text", text: "from seven" }])
    expect(chat().live.get(8)).toEqual([{ type: "text", text: "from eight" }])
    receiveGroupMessage("host", 4, reply(2, 7, "from seven"))
    expect(chat().live.has(7)).toBe(false)
    expect(chat().messages.at(-1)?.id).toBe(2)
    receiveGroupTurn("host", 4, 7, false)
    chunks.get(7)?.({ type: "finished" })
    expect(chat().live.has(7)).toBe(false)
    expect(chat().replying).toEqual([8])
    expect(chat().live.get(8)).toEqual([{ type: "text", text: "from eight" }])
  })

  it("flags the first agent reply in a known group unseen until the group is viewed", async () => {
    vi.mocked(botOrganization).mockResolvedValue({ folders: [], groups: [{ group: { id: 4, spec: { name: "Launch", members: [] }, folder: null }, replying: [] }] })
    vi.mocked(listBots).mockResolvedValue([])
    vi.setSystemTime(50)
    await refreshBots("host")
    expect(isUnseen(KEY, false)).toBe(false)
    receiveGroupMessage("host", 4, { ...reply(2, 7, "done"), sentAtMs: 60 })
    expect(isUnseen(KEY, false)).toBe(true)
    expect(isUnseen(KEY, true)).toBe(false)
    showGroup("host", 4)
    expect(isUnseen(KEY, false)).toBe(false)
    expect(shownBotStore.get()).toBeNull()
    vi.useRealTimers()
  })

  it("reloads the conversation when a reply stream drops", async () => {
    const chunks = new Map<number, (chunk: ChunkDto) => void>()
    vi.mocked(subscribeBotGroup).mockImplementation((_place, _group, bot, onChunk) => {
      chunks.set(bot, onChunk)
      return Promise.resolve(true)
    })
    receiveGroupTurn("host", 4, 7, true)
    await Promise.resolve()
    vi.mocked(botGroupHistory).mockResolvedValue({ messages: [{ id: 1, role: "user", parts: [{ type: "text", text: "hi" }], sentAtMs: 1 }, reply(2, 7, "missed")], replying: [] })
    chunks.get(7)?.({ type: "disconnected" })
    await vi.waitFor(() => {
      expect(chat().messages.map((message) => message.id)).toEqual([1, 2])
    })
    expect(chat().replying).toEqual([])
  })

  it("sends text and reports a failed send without losing the conversation", async () => {
    await sendGroupChat("host", 4, "[@Ada](agent:studio:7) go")
    expect(sendToBotGroup).toHaveBeenCalledWith("host", 4, "[@Ada](agent:studio:7) go", undefined)
    vi.mocked(sendToBotGroup).mockRejectedValueOnce(new Error("offline"))
    await expect(sendGroupChat("host", 4, "again")).rejects.toThrow("offline")
    expect(chat().error).toBe("Could not send: Error: offline")
    expect(chat().messages).toHaveLength(1)
  })
})
