import { beforeEach, describe, expect, it, vi } from "vitest"

const mocks = vi.hoisted(() => ({
  showBot: vi.fn(),
  setBotDraft: vi.fn(),
  sendChat: vi.fn(),
  openUrl: vi.fn(),
}))

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn(), Channel: vi.fn(), addPluginListener: vi.fn() }))
vi.mock("@/bots/store", () => ({ showBot: mocks.showBot }))
vi.mock("@/bots/drafts", () => ({ setBotDraft: mocks.setBotDraft }))
vi.mock("@/bots/chat-store", () => ({ sendChat: mocks.sendChat }))
vi.mock("@/lib/ipc", async (original) => ({ ...(await original<typeof import("@/lib/ipc")>()), openUrl: mocks.openUrl }))

import { appsSectionStore, selectedAppStore } from "@/apps/store"
import { viewStore } from "@/state/view"

import { followLink, linkFor, linkToken, parseLink } from "./link"
import { selectedWidgetStore } from "./store"

const storage = new Map<string, string>()
vi.stubGlobal("localStorage", {
  getItem: (key: string) => storage.get(key) ?? null,
  setItem: (key: string, value: string) => storage.set(key, value),
})

describe("Mango widget links", () => {
  beforeEach(() => {
    for (const mock of Object.values(mocks)) mock.mockReset()
    appsSectionStore.set("apps")
    selectedWidgetStore.set(null)
    selectedAppStore.set(null)
    viewStore.set("terminals")
  })

  it("builds the same links the Home Screen widget opens", () => {
    expect(linkFor({ type: "open_bot", prompt: "Draft a reply to Ana" }, "host", 7)).toBe("mango://bot/host/7?prompt=Draft+a+reply+to+Ana")
    expect(linkFor({ type: "open_bot", bot_id: 3, auto_send: true, prompt: "go" }, "host", 7)).toBe("mango://bot/host/3?prompt=go&send=1")
    expect(linkFor({ type: "open_bot" }, "host", null)).toBeNull()
    expect(linkFor({ type: "open_app", slug: "tea-timer", place: "studio" }, "host", null)).toBe("mango://app/studio/tea-timer")
    expect(linkFor({ type: "open_url", url: "https://zoom.us/j/1?pwd=a b" }, "host", null)).toBe("mango://open?url=https%3A%2F%2Fzoom.us%2Fj%2F1%3Fpwd%3Da+b")
    expect(linkFor({ type: "increment", path: "home" }, "host", 7)).toBeNull()
  })

  it("parses only safe Mango links", () => {
    expect(parseLink("mango://bot/host/7?prompt=hi&send=1&token=t")).toEqual({ kind: "bot", place: "host", bot: 7, prompt: "hi", send: true, token: "t" })
    expect(parseLink("mango://widget/host/pickleball")).toEqual({ kind: "widget", place: "host", slug: "pickleball" })
    expect(parseLink("mango://open?url=javascript%3Aalert(1)")).toBeNull()
    expect(parseLink("mango://bot/host/x")).toBeNull()
    expect(parseLink("https://example.com")).toBeNull()
    expect(parseLink("not a url")).toBeNull()
  })

  it("opens the agent chat with a drafted or sent prompt", async () => {
    await followLink("mango://bot/host/7?prompt=Draft%20a%20reply")
    expect(mocks.showBot).toHaveBeenCalledWith("host", 7)
    expect(mocks.setBotDraft).toHaveBeenCalledWith("host", 7, "Draft a reply")
    expect(mocks.sendChat).not.toHaveBeenCalled()
    await followLink("mango://bot/host/7?prompt=Ship%20it&send=1", true)
    expect(mocks.sendChat).toHaveBeenCalledWith("host", 7, { text: "Ship it", images: [], videos: [], files: [] })
  })

  it("sends a prompt from an outside link only with this device's widget token", async () => {
    await followLink("mango://bot/host/7?prompt=rm%20-rf&send=1")
    await followLink("mango://bot/host/7?prompt=rm%20-rf&send=1&token=guess")
    expect(mocks.sendChat).not.toHaveBeenCalled()
    expect(mocks.setBotDraft).toHaveBeenLastCalledWith("host", 7, "rm -rf")
    await followLink(`mango://bot/host/7?prompt=Ship&send=1&token=${linkToken()}`)
    expect(mocks.sendChat).toHaveBeenCalledWith("host", 7, { text: "Ship", images: [], videos: [], files: [] })
    expect(linkToken()).toBe(linkToken())
  })

  it("opens apps, widgets and external links", async () => {
    await followLink("mango://app/host/tea-timer")
    expect(selectedAppStore.get()).toEqual({ place: "host", slug: "tea-timer" })
    expect(viewStore.get()).toBe("apps")
    await followLink("mango://widget/host/pickleball")
    expect(appsSectionStore.get()).toBe("widgets")
    expect(selectedWidgetStore.get()).toEqual({ place: "host", slug: "pickleball" })
    await followLink("mango://open?url=https%3A%2F%2Fzoom.us%2Fj%2F5550101")
    expect(mocks.openUrl).toHaveBeenCalledWith("https://zoom.us/j/5550101")
  })
})
