import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

const STORAGE_KEY = "mango.bot-drafts.v1"

const mockClearBot = vi.fn<() => Promise<void>>()
const mockDeleteBot = vi.fn<() => Promise<void>>()
const mockListBots = vi.fn<() => Promise<unknown[]>>()

vi.mock("./ipc", () => ({
  botProviders: vi.fn(),
  checkBotProviders: vi.fn(),
  clearBot: mockClearBot,
  deleteBot: mockDeleteBot,
  listBots: mockListBots,
  setBotProviderEnabled: vi.fn(),
}))

async function loadDraftsModule() {
  vi.resetModules()
  return await import("./drafts")
}

describe("bot drafts store", () => {
  beforeEach(() => {
    localStorage.removeItem(STORAGE_KEY)
    mockClearBot.mockReset().mockResolvedValue(undefined)
    mockDeleteBot.mockReset().mockResolvedValue(undefined)
    mockListBots.mockReset().mockResolvedValue([])
  })

  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it("isolates drafts per place and bot and persists text and selection immediately", async () => {
    const drafts = await loadDraftsModule()

    drafts.setBotDraft("local", 1, { text: "Check agent logs", selectionStart: 6, selectionEnd: 11 })
    expect(drafts.getBotDraft("local", 1)).toEqual({ text: "Check agent logs", selectionStart: 6, selectionEnd: 11 })
    expect(drafts.getBotDraft("local", 2)).toEqual({ text: "" })
    expect(drafts.getBotDraft("host", 1)).toEqual({ text: "" })

    drafts.setBotDraft("local", 2, { text: "Draft for bot B", selectionStart: 15, selectionEnd: 15 })
    expect(drafts.getBotDraft("local", 1)).toEqual({ text: "Check agent logs", selectionStart: 6, selectionEnd: 11 })
    expect(drafts.getBotDraft("local", 2)).toEqual({ text: "Draft for bot B", selectionStart: 15, selectionEnd: 15 })

    drafts.updateBotDraftSelection("local", 1, 0, 5)
    expect(drafts.getBotDraft("local", 1)).toEqual({ text: "Check agent logs", selectionStart: 0, selectionEnd: 5 })

    const raw = localStorage.getItem(STORAGE_KEY)
    expect(raw).not.toBeNull()
    expect(JSON.parse(raw ?? "{}")).toEqual({
      "local:1": { text: "Check agent logs", selectionStart: 0, selectionEnd: 5 },
      "local:2": { text: "Draft for bot B", selectionStart: 15, selectionEnd: 15 },
    })
  })

  it("restores saved drafts and selection range across reloads from localStorage", async () => {
    const first = await loadDraftsModule()
    first.setBotDraft("local", 1, { text: "Resume this thought", selectionStart: 7, selectionEnd: 11 })
    first.setBotDraft("host", 3, { text: "Remote prompt", selectionStart: 3, selectionEnd: 3 })

    const reloaded = await loadDraftsModule()
    expect(reloaded.getBotDraft("local", 1)).toEqual({ text: "Resume this thought", selectionStart: 7, selectionEnd: 11 })
    expect(reloaded.getBotDraft("host", 3)).toEqual({ text: "Remote prompt", selectionStart: 3, selectionEnd: 3 })
    expect(reloaded.getBotDraft("local", 2)).toEqual({ text: "" })
  })

  it("clears only the targeted bot draft and ignores selection updates after clearing", async () => {
    const drafts = await loadDraftsModule()
    drafts.setBotDraft("local", 1, { text: "Bot A text", selectionStart: 4, selectionEnd: 4 })
    drafts.setBotDraft("local", 2, { text: "Bot B text", selectionStart: 10, selectionEnd: 10 })

    drafts.clearBotDraft("local", 1)
    drafts.updateBotDraftSelection("local", 1, 2, 2)

    expect(drafts.getBotDraft("local", 1)).toEqual({ text: "" })
    expect(drafts.getBotDraft("local", 2)).toEqual({ text: "Bot B text", selectionStart: 10, selectionEnd: 10 })

    const reloaded = await loadDraftsModule()
    expect(reloaded.getBotDraft("local", 1)).toEqual({ text: "" })
    expect(reloaded.getBotDraft("local", 2)).toEqual({ text: "Bot B text", selectionStart: 10, selectionEnd: 10 })

    reloaded.setBotDraft("local", 2, { text: "", selectionStart: 0, selectionEnd: 0 })
    expect(localStorage.getItem(STORAGE_KEY)).toBeNull()
  })

  it("handles corrupted and unavailable localStorage gracefully", async () => {
    localStorage.setItem(STORAGE_KEY, "{not-valid-json")
    const afterBadJson = await loadDraftsModule()
    expect(afterBadJson.getBotDraft("local", 1)).toEqual({ text: "" })

    localStorage.setItem(
      STORAGE_KEY,
      JSON.stringify({
        "local:1": { text: "Valid", selectionStart: 99, selectionEnd: 2 },
        "local:2": { text: 12345 },
      }),
    )
    const afterPartial = await loadDraftsModule()
    expect(afterPartial.getBotDraft("local", 1)).toEqual({ text: "Valid", selectionStart: 2, selectionEnd: 5 })
    expect(afterPartial.getBotDraft("local", 2)).toEqual({ text: "" })

    vi.stubGlobal("localStorage", {
      getItem: () => {
        throw new Error("storage blocked")
      },
      setItem: () => {
        throw new Error("quota exceeded")
      },
      removeItem: () => {
        throw new Error("storage blocked")
      },
    })
    const memoryOnly = await loadDraftsModule()
    expect(memoryOnly.getBotDraft("local", 1)).toEqual({ text: "" })
    memoryOnly.setBotDraft("local", 1, { text: "In-memory fallback", selectionStart: 2, selectionEnd: 9 })
    expect(memoryOnly.getBotDraft("local", 1)).toEqual({ text: "In-memory fallback", selectionStart: 2, selectionEnd: 9 })
  })

  it("restores textarea selection range cleanly", async () => {
    const drafts = await loadDraftsModule()
    const setSelectionRange = vi.fn()
    drafts.restoreDraftSelection({ setSelectionRange }, { text: "Hello world", selectionStart: 6, selectionEnd: 11 })
    expect(setSelectionRange).toHaveBeenCalledWith(6, 11)

    setSelectionRange.mockClear()
    drafts.restoreDraftSelection({ setSelectionRange }, { text: "" })
    expect(setSelectionRange).not.toHaveBeenCalled()
  })

  it("clears persisted draft on clearChat and removeBot in bots store", async () => {
    vi.resetModules()
    const drafts = await import("./drafts")
    const store = await import("./store")

    drafts.setBotDraft("local", 1, { text: "Keep until clear", selectionStart: 4, selectionEnd: 4 })
    drafts.setBotDraft("local", 2, { text: "Keep for bot B", selectionStart: 3, selectionEnd: 3 })

    await store.clearChat("local", 1)
    expect(drafts.getBotDraft("local", 1)).toEqual({ text: "" })
    expect(drafts.getBotDraft("local", 2)).toEqual({ text: "Keep for bot B", selectionStart: 3, selectionEnd: 3 })

    await store.removeBot("local", 2)
    expect(drafts.getBotDraft("local", 2)).toEqual({ text: "" })
  })
})
