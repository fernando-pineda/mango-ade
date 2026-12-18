import { invoke } from "@tauri-apps/api/core"
import { describe, expect, it, vi } from "vitest"

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn(), Channel: vi.fn() }))

import { botHistory } from "./ipc"

const CARD = {
  kind: "ui_options",
  title: "Sidebar",
  options: [
    { id: "a", title: "Compact", description: "Dense", preview: { type: "html", html: '<p class="p-4">A</p>', height: 240 } },
    { id: "b", title: "Photo", preview: { type: "image", media: { kind: "image", source: { type: "url", url: "https://example.com/b.png" }, alt: "B" } } },
  ],
}

describe("ui_options over IPC", () => {
  it("parses the daemon's ui_options card and refuses a preview of an unknown type", async () => {
    const history = (component: unknown) => ({ messages: [{ role: "assistant", parts: [{ type: "ui", component }], sentAtMs: 1 }], replying: null, queue: [], side: [] })
    vi.mocked(invoke).mockResolvedValueOnce(history(CARD))
    const parsed = await botHistory("host", 1)
    expect(parsed.messages[0]?.parts[0]).toEqual({ type: "ui", component: CARD })

    vi.mocked(invoke).mockResolvedValueOnce(history({ ...CARD, options: [{ id: "a", title: "A", preview: { type: "script", code: "alert(1)" } }] }))
    await expect(botHistory("host", 1)).rejects.toThrow()
  })
})
