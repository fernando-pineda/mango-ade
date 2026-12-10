import { describe, expect, it, vi } from "vitest"

describe("bot drafts", () => {
  it("keeps a draft per agent across reloads and forgets it once cleared", async () => {
    localStorage.clear()
    const first = await import("./drafts")
    first.setBotDraft("host", 1, "Ship it")
    first.setBotDraft("host", 2, "Other agent")
    expect(JSON.parse(localStorage.getItem(first.BOT_DRAFTS_STORAGE_KEY) ?? "{}")).toEqual({
      "host:1": { text: "Ship it" },
      "host:2": { text: "Other agent" },
    })

    vi.resetModules()
    const reloaded = await import("./drafts")
    expect(reloaded.getBotDraft("host", 1)).toBe("Ship it")
    reloaded.setBotDraft("host", 1, "")
    reloaded.setBotDraft("host", 2, "")
    expect(localStorage.getItem(reloaded.BOT_DRAFTS_STORAGE_KEY)).toBeNull()
  })

  it("ignores a corrupted store", async () => {
    localStorage.setItem("mango.bot-drafts.v1", "{not json")
    vi.resetModules()
    const drafts = await import("./drafts")
    expect(drafts.getBotDraft("host", 1)).toBe("")
  })
})
