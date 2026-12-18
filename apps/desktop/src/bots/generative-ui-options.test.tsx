// @vitest-environment jsdom
import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

const mocks = vi.hoisted(() => ({ sendChat: vi.fn(), queueChat: vi.fn(), isChatBusy: vi.fn() }))

vi.mock("./ipc", () => ({ botAttachmentRange: vi.fn() }))
vi.mock("./chat-store", async () => {
  const { createStore } = await import("@/lib/store")
  return { chatsStore: createStore(new Map()), isChatBusy: mocks.isChatBusy, queueChat: mocks.queueChat, sendChat: mocks.sendChat }
})

import { chatsStore } from "./chat-store"
import { GenerativeUi } from "./generative-ui"
import type { MessageDto, UiComponent } from "./ipc"
import { botKey } from "./store"

const SAMPLE: Extract<UiComponent, { kind: "ui_options" }> = {
  kind: "ui_options",
  title: "Agent sidebar",
  prompt: "Pick a direction",
  options: [
    {
      id: "compact",
      title: "Compact",
      description: "Dense rows",
      preview: { type: "html", html: '<nav class="flex gap-2 rounded-xl bg-mango-surface p-4 dark:bg-zinc-900" onclick="alert(1)"><script>alert(2)</script>A</nav>', height: 200 },
    },
    {
      id: "photo",
      title: "Photo",
      preview: { type: "image", media: { kind: "image", source: { type: "url", url: "https://example.com/photo.png" }, alt: "Airy sidebar" } },
    },
  ],
}

let root: Root
let host: HTMLDivElement
let OPTIONS: typeof SAMPLE

beforeEach(() => {
  Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true)
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      disconnect() {}
    },
  )
  mocks.sendChat.mockReset().mockResolvedValue(undefined)
  mocks.queueChat.mockReset()
  mocks.isChatBusy.mockReset().mockReturnValue(false)
  chatsStore.set(new Map())
  OPTIONS = { ...SAMPLE }
  host = document.createElement("div")
  document.body.append(host)
  root = createRoot(host)
})

afterEach(() => {
  act(() => {
    root.unmount()
  })
  vi.unstubAllGlobals()
  document.body.innerHTML = ""
})

function history(messages: MessageDto[]) {
  chatsStore.set(new Map([[botKey("host", 1), { messages } as never]]))
}

async function show() {
  act(() => {
    root.render(<GenerativeUi bot={1} component={OPTIONS} place="host" />)
  })
  await vi.waitFor(() => {
    expect(host.querySelector("iframe")).not.toBeNull()
  })
}

function chooseButtons() {
  return [...host.querySelectorAll<HTMLButtonElement>("[data-ui-option-choose]")]
}

describe("ui_options card", () => {
  it("renders every option side by side with a sandboxed, offline Tailwind mockup and an image", async () => {
    await show()
    const section = host.querySelector('[data-ui="ui_options"]')
    expect(section?.textContent).toContain("Agent sidebar")
    expect(section?.textContent).toContain("Pick a direction")
    expect([...host.querySelectorAll("[data-ui-option]")].map((card) => card.getAttribute("data-ui-option"))).toEqual(["compact", "photo"])
    const frame = host.querySelector("iframe")
    expect(frame?.getAttribute("sandbox")).toBe("")
    expect(frame?.style.height).toBe("200px")
    const document = frame?.getAttribute("srcdoc") ?? ""
    expect(document).toContain("Content-Security-Policy")
    expect(document).toMatch(/\.bg-mango-surface\s*\{\s*background-color: var\(--mango-surface\);/)
    expect(document).toMatch(/\.rounded-xl\s*\{/)
    expect(document).not.toMatch(/alert|onclick|<script/)
    expect(host.querySelector<HTMLImageElement>("[data-ui-option-image]")?.src).toBe("https://example.com/photo.png")
    expect(host.querySelectorAll('button[aria-label^="Expand"]')).toHaveLength(2)
  })

  it("sends the chosen option once, even on a double click, and locks the other choices", async () => {
    await show()
    act(() => {
      const [first] = chooseButtons()
      first?.click()
      first?.click()
    })
    act(() => {
      chooseButtons()[0]?.click()
    })
    expect(mocks.sendChat).toHaveBeenCalledTimes(1)
    expect(mocks.sendChat).toHaveBeenCalledWith("host", 1, { text: '[Selected UI option "Compact" (compact)]', images: [], videos: [], files: [] })
    expect(chooseButtons().map((button) => [button.closest("[data-ui-option]")?.getAttribute("data-ui-option"), button.disabled])).toEqual([["photo", true]])
    expect(host.querySelector('[data-chosen] [role="status"]')?.textContent).toBe("Chosen")
    expect(host.querySelector("[data-chosen]")?.getAttribute("data-ui-option")).toBe("compact")
  })

  it("queues the choice while the agent is busy", async () => {
    mocks.isChatBusy.mockReturnValue(true)
    mocks.queueChat.mockResolvedValue(undefined)
    history([{ role: "assistant", parts: [{ type: "ui", component: OPTIONS }], sentAtMs: 1 }])
    await show()
    act(() => {
      chooseButtons()[1]?.click()
    })
    expect(mocks.sendChat).not.toHaveBeenCalled()
    expect(mocks.queueChat).toHaveBeenCalledWith("host", 1, { text: '[Selected UI option "Photo" (photo)]', images: [], videos: [], files: [] }, false)
    const card = { role: "assistant" as const, parts: [{ type: "ui" as const, component: OPTIONS }], sentAtMs: 1 }
    await act(async () => {
      chatsStore.set(new Map([[botKey("host", 1), { messages: [card], queue: [{ id: 7, text: '[Selected UI option "Photo" (photo)]', attachments: [], queuedAtMs: 2 }] } as never]]))
      await Promise.resolve()
    })
    expect(host.querySelector("[data-chosen]")?.getAttribute("data-ui-option")).toBe("photo")
    act(() => {
      chatsStore.set(new Map([[botKey("host", 1), { messages: [card], queue: [] } as never]]))
    })
    expect(chooseButtons().every((button) => !button.disabled)).toBe(true)
  })

  it("follows a queued pick, and unlocks when the owner removes it from the queue", async () => {
    const queued = { id: 7, text: '[Selected UI option "Photo" (photo)]', attachments: [], queuedAtMs: 2 }
    const card = { role: "assistant" as const, parts: [{ type: "ui" as const, component: OPTIONS }], sentAtMs: 1 }
    chatsStore.set(new Map([[botKey("host", 1), { messages: [card], queue: [queued] } as never]]))
    await show()
    expect(host.querySelector("[data-chosen]")?.getAttribute("data-ui-option")).toBe("photo")
    expect(chooseButtons().every((button) => button.disabled)).toBe(true)
    act(() => {
      chatsStore.set(new Map([[botKey("host", 1), { messages: [card], queue: [] } as never]]))
    })
    expect(host.querySelector("[data-chosen]")).toBeNull()
    expect(chooseButtons().every((button) => !button.disabled)).toBe(true)
  })

  it("previews a mockup large with forced theme and mobile width", async () => {
    await show()
    act(() => {
      host.querySelector<HTMLButtonElement>('button[aria-label="Expand Compact"]')?.click()
    })
    const dialog = () => {
      const node = document.querySelector('[role="dialog"]')
      if (node === null) throw new Error("no dialog")
      return node
    }
    await vi.waitFor(() => {
      expect(dialog().querySelector("iframe")?.getAttribute("srcdoc")).toContain('<html class="light">')
    })
    expect(dialog().querySelector("iframe")?.getAttribute("sandbox")).toBe("")
    const toggle = (label: string) => {
      act(() => {
        ;[...dialog().querySelectorAll("button")].find((button) => button.textContent === label)?.click()
      })
    }
    toggle("Dark")
    toggle("Mobile")
    await vi.waitFor(() => {
      expect(dialog().querySelector("iframe")?.getAttribute("srcdoc")).toContain('<html class="dark">')
    })
    expect(dialog().querySelector("[data-ui-option-width]")?.getAttribute("data-ui-option-width")).toBe("mobile")
  })

  it("restores the pick from chat history, and a plain reply locks the card without a pick", async () => {
    history([
      { role: "assistant", parts: [{ type: "ui", component: OPTIONS }], sentAtMs: 1 },
      { role: "user", parts: [{ type: "text", text: '[Selected UI option "Photo" (photo)]' }], sentAtMs: 2 },
    ])
    await show()
    expect(host.querySelector("[data-chosen]")?.getAttribute("data-ui-option")).toBe("photo")
    expect(chooseButtons().every((button) => button.disabled)).toBe(true)

    act(() => {
      history([
        { role: "assistant", parts: [{ type: "ui", component: OPTIONS }], sentAtMs: 1 },
        { role: "user", parts: [{ type: "text", text: "Make the first one darker" }], sentAtMs: 2 },
      ])
    })
    expect(host.querySelector("[data-chosen]")).toBeNull()
    expect(chooseButtons().every((button) => button.disabled)).toBe(true)
    expect(host.textContent).toContain("You replied to these options in the chat.")
  })

  it("shows the send error and lets the owner choose again", async () => {
    mocks.sendChat.mockRejectedValue("daemon offline")
    await show()
    await act(async () => {
      chooseButtons()[0]?.click()
      await Promise.resolve()
    })
    expect(host.querySelector('[role="alert"]')?.textContent).toBe("Could not send your choice: daemon offline")
    expect(chooseButtons().every((button) => !button.disabled)).toBe(true)
    act(() => {
      root.unmount()
    })
    root = createRoot(host)
    await show()
    expect(chooseButtons().every((button) => !button.disabled)).toBe(true)
  })
})
