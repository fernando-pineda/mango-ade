import { beforeEach, describe, expect, it, vi } from "vitest"

import { botsStore } from "@/bots/store"
import type { Bot } from "@/bots/ipc"
import type { PlaceSnapshot, Session } from "@/lib/ipc"
import { placesStore, type SessionEntry } from "@/state/places"

const mocks = vi.hoisted(() => ({
  createSession: vi.fn<(request: { parent: number | null }) => Promise<{ id: number }>>(),
}))

vi.mock("@/lib/ipc", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/ipc")>()),
  createSession: mocks.createSession,
}))

import { newTerminalTab } from "./actions"

const BOT: Bot = {
  id: 1,
  spec: {
    name: "Ops",
    avatar: { shape: "circle", color: "#ff6a1a" },
    provider: "demo",
    effort: null,
    soul: "",
    instructions: "",
    extra_args: "",
  },
}

function entry(id: number, ownerBot: number | null): SessionEntry {
  return {
    key: `host:${String(id)}`,
    place: "host",
    placeLabel: "vps",
    parentKey: null,
    agentKey: `host:${String(id)}`,
    session: {
      id,
      parent: null,
      name: `agent-${String(id)}`,
      cwd: "/srv",
      state: "waiting",
      statusText: null,
      lastActivityMs: 0,
      program: null,
      running: true,
      mobileViewing: false,
      ownerBot,
    } satisfies Session,
  }
}

describe("new terminal under an agent", () => {
  beforeEach(() => {
    mocks.createSession.mockReset()
    mocks.createSession.mockResolvedValue({ id: 99 })
    const entries = [entry(10, 1), entry(11, 1), entry(12, null)]
    const snapshot: PlaceSnapshot = {
      place: "host",
      label: "vps",
      status: { kind: "connected", daemonVersion: "1.10.0", display: false },
      sessions: entries.map((each) => each.session),
    }
    placesStore.set({ places: [snapshot], sessions: new Map(entries.map((each) => [each.key, each])), displays: new Set() })
    botsStore.set(new Map([["host", { bots: [{ bot: BOT, terminal: 10 }], providers: null, error: null, providersError: null }]]))
  })

  it("never asks the daemon to split the terminal of a bot", async () => {
    await newTerminalTab("host:10")
    expect(mocks.createSession).not.toHaveBeenCalled()
  })

  it("splits the workers of a bot and plain sessions", async () => {
    await newTerminalTab("host:11")
    await newTerminalTab("host:12")
    expect(mocks.createSession.mock.calls.map(([request]) => request.parent)).toEqual([11, 12])
  })
})
