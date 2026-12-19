import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

const mocks = vi.hoisted(() => ({
  syncCar: vi.fn(),
  pendingCarActions: vi.fn(),
  ackCarActions: vi.fn(),
  onCarAction: vi.fn(),
  deliverChat: vi.fn<(place: string, bot: number, outgoing: { text: string }) => Promise<void>>(),
  loadChat: vi.fn(),
  startVoiceMode: vi.fn(),
  endVoiceMode: vi.fn(),
}))

vi.mock("@tauri-apps/api/core", () => ({ isTauri: () => true, invoke: vi.fn(), addPluginListener: vi.fn() }))
vi.mock("@/mobile/mobile-lifecycle", () => ({ subscribeMobileForeground: () => () => undefined }))
vi.mock("./ipc", () => ({ syncCar: mocks.syncCar, pendingCarActions: mocks.pendingCarActions, ackCarActions: mocks.ackCarActions, onCarAction: mocks.onCarAction }))
vi.mock("@/bots/chat-store", async (original) => ({ ...(await original<typeof import("@/bots/chat-store")>()), deliverChat: mocks.deliverChat, loadChat: mocks.loadChat }))
vi.mock("@/bots/voice-store", async (original) => ({
  ...(await original<typeof import("@/bots/voice-store")>()),
  startVoiceMode: mocks.startVoiceMode,
  endVoiceMode: mocks.endVoiceMode,
}))

import { voiceCallStore, type VoiceCall } from "@/bots/voice-store"
import { botActivityStore, botsStore } from "@/bots/store"
import type { Session } from "@/lib/ipc"
import { placesStore } from "@/state/places"

import { ACTION_TTL_MS, APPROVE_TEXT, replayCarActions, startCarBridge, VOICE_TTL_MS } from "./car-bridge"
import type { CarAction } from "./ipc"

const NOW = 1_800_000_000_000

function action(id: string, kind: CarAction["kind"], bot: number, atMs = NOW): CarAction {
  return { id, kind, place: "studio", bot, atMs }
}

function seedStudio() {
  const listed = (id: number, name: string) => ({
    bot: { id, spec: { name, avatar: { shape: "cloud", color: "#7fd08a" }, provider: "claude", model: null, effort: null, soul: "", instructions: "", extra_args: "" } },
    replying: false,
    folder: null,
  })
  const waiting: Session = { id: 1, parent: null, name: "deploy", cwd: "/srv", state: "waiting", statusText: "Approve the deploy", lastActivityMs: 0, program: "claude", running: true, mobileViewing: false, ownerBot: 4 }
  placesStore.set({ places: [{ place: "studio", label: "Studio", status: { kind: "connected", daemonVersion: "2.10.0", display: false }, sessions: [waiting] }], sessions: new Map(), displays: new Set() })
  botsStore.set(new Map([["studio", { bots: [listed(4, "Launch"), listed(5, "Inbox"), listed(7, "Chief"), listed(9, "Research")], providers: null, error: null, providersError: null }]]))
}

describe("replayCarActions", () => {
  const acked: string[] = []
  const ack = (id: string) => {
    acked.push(id)
    return Promise.resolve()
  }

  beforeEach(() => {
    for (const mock of Object.values(mocks)) mock.mockReset()
    acked.length = 0
    mocks.deliverChat.mockResolvedValue(undefined)
    mocks.loadChat.mockResolvedValue(undefined)
    seedStudio()
    voiceCallStore.set({ place: "studio", bot: 7, phase: "live" } as VoiceCall)
  })

  it("runs each fresh action once, keeps the last answer per agent and acknowledges all", async () => {
    await replayCarActions([action("a", "hold", 4), action("b", "approve", 4), action("c", "refresh", 9), action("d", "voice", 9), action("e", "endVoice", 7)], NOW, ack)
    expect(acked).toEqual(["a", "b", "c", "d", "e"])
    expect(mocks.deliverChat.mock.calls.map(([place, bot, outgoing]) => [place, bot, outgoing.text])).toEqual([["studio", 4, APPROVE_TEXT]])
    expect(mocks.loadChat).toHaveBeenCalledWith("studio", 9)
    expect(mocks.startVoiceMode).toHaveBeenCalledWith("studio", 9)
    expect(mocks.endVoiceMode).toHaveBeenCalledTimes(1)
  })

  it("never answers late, answers an agent that no longer needs you, or opens a cancelled microphone", async () => {
    await replayCarActions(
      [
        action("stale", "hold", 4, NOW - ACTION_TTL_MS - 1),
        action("idle", "approve", 5),
        action("late-voice", "voice", 7, NOW - VOICE_TTL_MS - 1),
        action("cancelled", "voice", 9),
        action("end", "endVoice", 9),
      ],
      NOW,
      ack,
    )
    expect(acked).toEqual(["stale", "idle", "late-voice", "cancelled", "end"])
    expect(mocks.deliverChat).not.toHaveBeenCalled()
    expect(mocks.startVoiceMode).not.toHaveBeenCalled()
    expect(mocks.endVoiceMode).not.toHaveBeenCalled()
  })

  it("does not wait for the agent's reply before the next action", async () => {
    mocks.deliverChat.mockReturnValue(new Promise(() => undefined))
    await replayCarActions([action("a", "approve", 4), action("b", "endVoice", 7)], NOW, ack)
    expect(acked).toEqual(["a", "b"])
    expect(mocks.endVoiceMode).toHaveBeenCalledTimes(1)
  })
})

describe("startCarBridge", () => {
  let stop: () => void = () => undefined
  let carAction: () => void = () => undefined

  beforeEach(() => {
    vi.useFakeTimers()
    for (const mock of Object.values(mocks)) mock.mockReset()
    voiceCallStore.set(null)
    botActivityStore.set({})
    mocks.pendingCarActions.mockResolvedValue([])
    mocks.ackCarActions.mockResolvedValue(undefined)
    mocks.onCarAction.mockImplementation((listener: () => void) => {
      carAction = listener
      return Promise.resolve({ unregister: () => Promise.resolve() })
    })
  })

  afterEach(() => {
    stop()
    vi.useRealTimers()
  })

  it("stays idle on desktop", () => {
    stop = startCarBridge(false)
    expect(mocks.syncCar).not.toHaveBeenCalled()
  })

  it("stops listening once the build has no car support", async () => {
    mocks.syncCar.mockResolvedValue("unavailable")
    stop = startCarBridge(true)
    await vi.runAllTimersAsync()
    botActivityStore.set({ "studio:7": 1 })
    await vi.runAllTimersAsync()
    expect(mocks.syncCar).toHaveBeenCalledTimes(1)
    expect(mocks.pendingCarActions).not.toHaveBeenCalled()
  })

  it("keeps pushing while the stores change faster than the sync delay", async () => {
    mocks.syncCar.mockResolvedValue("written")
    stop = startCarBridge(true)
    await vi.runAllTimersAsync()
    const first = mocks.syncCar.mock.calls.length
    for (let tick = 0; tick < 10; tick += 1) {
      voiceCallStore.set({ place: "studio", bot: tick, phase: "live" } as VoiceCall)
      await vi.advanceTimersByTimeAsync(100)
    }
    expect(mocks.syncCar.mock.calls.length - first).toBeGreaterThanOrEqual(2)
  })

  it("writes only changed snapshots and drains actions when the car asks", async () => {
    mocks.syncCar.mockResolvedValue("written")
    stop = startCarBridge(true)
    await vi.runAllTimersAsync()
    expect(mocks.syncCar).toHaveBeenCalledTimes(1)
    expect(mocks.pendingCarActions).toHaveBeenCalledTimes(1)

    botActivityStore.set({ unrelated: 1 })
    await vi.runAllTimersAsync()
    expect(mocks.syncCar).toHaveBeenCalledTimes(1)

    voiceCallStore.set({ place: "studio", bot: 7, phase: "connecting" } as VoiceCall)
    await vi.runAllTimersAsync()
    expect(mocks.syncCar).toHaveBeenCalledTimes(2)
    expect(mocks.syncCar.mock.lastCall?.[0]).toMatchObject({ voice: { place: "studio", bot: 7, phase: "connecting" } })

    mocks.pendingCarActions.mockResolvedValue([action("a", "refresh", 9, Date.now())])
    carAction()
    await vi.runAllTimersAsync()
    expect(mocks.loadChat).toHaveBeenCalledWith("studio", 9)
    expect(mocks.ackCarActions).toHaveBeenCalledWith(["a"])
  })
})
