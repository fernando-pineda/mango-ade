// @vitest-environment jsdom
import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

vi.mock("./ipc", () => ({
  botAttachmentRange: vi.fn(),
  peerBots: vi.fn(() => Promise.resolve([])),
  botHistory: vi.fn(),
  steerBotMessage: vi.fn(),
  sendToBot: vi.fn(),
  stopBot: vi.fn(),
  subscribeBot: vi.fn(),
}))

import { ChatTranscript } from "./chat"
import { chatsStore, EMPTY_CHAT, type BotChatState } from "./chat-store"
import type { Bot, MessageDto, UiComponent } from "./ipc"
import { botKey } from "./store"

const BOT: Bot = {
  id: 1,
  spec: { name: "Keeper", avatar: { shape: "star", color: "#fff" }, provider: "demo", model: null, effort: null, soul: "", instructions: "", extra_args: "" },
}

const OPTIONS: Extract<UiComponent, { kind: "ui_options" }> = {
  kind: "ui_options",
  title: "Agent sidebar",
  prompt: "Pick a direction",
  options: [
    { id: "compact", title: "Compact", preview: { type: "html", html: "<p>A</p>", height: 200 } },
    { id: "photo", title: "Photo", preview: { type: "html", html: "<p>B</p>", height: 200 } },
  ],
}

const PICK = '[Selected UI option "Photo" (photo)]'

const messages: MessageDto[] = [
  { id: 1, role: "user", parts: [{ type: "text", text: "Design the sidebar" }], sentAtMs: 1 },
  { id: 2, role: "assistant", parts: [{ type: "ui", component: OPTIONS }], sentAtMs: 2 },
  { id: 3, role: "user", parts: [{ type: "text", text: PICK }], sentAtMs: 3 },
  { id: 4, role: "assistant", parts: [{ type: "text", text: "Going with Photo" }], sentAtMs: 4 },
  { id: 5, role: "user", parts: [{ type: "text", text: `I said ${PICK} but darker` }], sentAtMs: 5 },
]

let root: Root
let host: HTMLDivElement

function show(chat: BotChatState) {
  chatsStore.set(new Map([[botKey("host", 1), chat]]))
  act(() => {
    root.render(<ChatTranscript bot={BOT} chat={chat} place="host" />)
  })
}

beforeEach(() => {
  Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true)
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  )
  vi.stubGlobal(
    "IntersectionObserver",
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  )
  Reflect.set(HTMLElement.prototype, "scrollTo", () => {})
  Object.defineProperty(HTMLElement.prototype, "clientHeight", { configurable: true, value: 800 })
  Object.defineProperty(HTMLElement.prototype, "clientWidth", { configurable: true, value: 600 })
  host = document.createElement("div")
  document.body.append(host)
  root = createRoot(host)
})

afterEach(() => {
  act(() => {
    root.unmount()
  })
  host.remove()
  chatsStore.set(new Map())
  vi.unstubAllGlobals()
  Reflect.deleteProperty(HTMLElement.prototype, "scrollTo")
  Reflect.deleteProperty(HTMLElement.prototype, "clientHeight")
  Reflect.deleteProperty(HTMLElement.prototype, "clientWidth")
})

describe("ui option selections in the transcript", () => {
  it("hides the standalone pick, keeps the surrounding messages and still marks the chosen card", async () => {
    show({ ...EMPTY_CHAT, status: "idle", messages })
    await vi.waitFor(() => {
      expect(host.querySelector("[data-chosen]")?.getAttribute("data-ui-option")).toBe("photo")
    })
    expect(host.textContent.split(PICK)).toHaveLength(2)
    expect(host.textContent).toContain("Design the sidebar")
    expect(host.textContent).toContain("Going with Photo")
    expect(host.textContent).toContain(`I said ${PICK} but darker`)
    expect(host.querySelectorAll("[data-index]")).toHaveLength(4)
  })

  it("tells the editor of the message before a trailing hidden pick that saving rewinds the chat", () => {
    show({ ...EMPTY_CHAT, status: "idle", messages: [messages[0] as MessageDto, messages[2] as MessageDto] })
    act(() => {
      host.querySelector<HTMLButtonElement>('[aria-label="Edit message"]')?.click()
    })
    expect(host.textContent).toContain("Saving rewinds the chat to this message.")
  })

  it("shows the empty state, not a blank transcript, when nothing visible remains", () => {
    show({ ...EMPTY_CHAT, status: "idle", messages: [messages[2] as MessageDto] })
    expect(host.querySelector('[data-chat="empty"]')).not.toBeNull()
    expect(host.querySelector('[data-chat="messages"]')).toBeNull()
  })
})
