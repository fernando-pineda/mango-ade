import { isTauri, type PluginListener } from "@tauri-apps/api/core"

import { outgoingFrom } from "@/bots/chat-model"
import { chatsStore, deliverChat, loadChat } from "@/bots/chat-store"
import { botActivityStore, botSeenStore, botsStore, organizationStore } from "@/bots/store"
import { endVoiceMode, startVoiceMode, voiceCallStore } from "@/bots/voice-store"
import { IS_ANDROID, IS_IOS } from "@/lib/platform"
import { report } from "@/lib/report"
import { subscribeMobileForeground } from "@/mobile/mobile-lifecycle"
import { placesStore } from "@/state/places"
import { workspaceStore } from "@/state/workspace"

import { ackCarActions, onCarAction, pendingCarActions, syncCar, type CarAction } from "./ipc"
import { carSnapshot, type CarInput } from "./snapshot"

export const APPROVE_TEXT = "Approved from the car. Go ahead."
export const HOLD_TEXT = "Hold from the car. Wait until I am back before you continue."
export const ACTION_TTL_MS = 2 * 60 * 1000
export const VOICE_TTL_MS = 15 * 1000
const SYNC_DELAY_MS = 400
const ANSWERS: readonly CarAction["kind"][] = ["approve", "hold"]

export function carInput(): CarInput {
  return {
    places: placesStore.get().places,
    bots: botsStore.get(),
    organization: organizationStore.get(),
    pinned: workspaceStore.get().pinnedBots,
    activity: botActivityStore.get(),
    seen: botSeenStore.get(),
    chats: chatsStore.get(),
    voice: voiceCallStore.get(),
  }
}

function stillNeedsYou({ place, bot }: CarAction): boolean {
  return carSnapshot(carInput(), Date.now()).agents.some((agent) => agent.place === place && agent.bot === bot && agent.status === "needsYou")
}

function answer(action: CarAction, text: string): void {
  if (stillNeedsYou(action)) void deliverChat(action.place, action.bot, outgoingFrom(text, [])).catch(report)
}

export async function runCarAction(action: CarAction): Promise<void> {
  const { place, bot } = action
  switch (action.kind) {
    case "voice":
      startVoiceMode(place, bot)
      return
    case "endVoice": {
      const call = voiceCallStore.get()
      if (call?.place === place && call.bot === bot) endVoiceMode()
      return
    }
    case "approve":
      answer(action, APPROVE_TEXT)
      return
    case "hold":
      answer(action, HOLD_TEXT)
      return
    case "refresh":
      await loadChat(place, bot)
      return
  }
}

function superseded(action: CarAction, later: readonly CarAction[]): boolean {
  const same = later.filter((other) => other.place === action.place && other.bot === action.bot)
  if (action.kind === "voice") return same.some((other) => other.kind === "endVoice")
  return ANSWERS.includes(action.kind) && same.some((other) => ANSWERS.includes(other.kind))
}

export async function replayCarActions(pending: readonly CarAction[], nowMs: number, ack: (id: string) => Promise<void>): Promise<void> {
  for (const [index, action] of pending.entries()) {
    const ttl = action.kind === "voice" ? VOICE_TTL_MS : ACTION_TTL_MS
    if (nowMs - action.atMs <= ttl && !superseded(action, pending.slice(index + 1))) await runCarAction(action).catch(report)
    await ack(action.id)
  }
}

export function startCarBridge(mobile = IS_IOS || IS_ANDROID): () => void {
  if (!mobile || !isTauri()) return () => undefined
  const stops: (() => void)[] = []
  let timer: ReturnType<typeof setTimeout> | null = null
  let chain: Promise<void> = Promise.resolve()
  let written = ""
  let stopped = false

  const stop = () => {
    stopped = true
    if (timer !== null) clearTimeout(timer)
    for (const release of stops.splice(0)) release()
  }

  const drain = () => {
    chain = chain
      .then(async () => {
        if (stopped) return
        await replayCarActions(await pendingCarActions(), Date.now(), (id) => ackCarActions([id]))
      })
      .catch(report)
    return chain
  }

  const push = async () => {
    const snapshot = carSnapshot(carInput(), Date.now())
    const body = JSON.stringify({ ...snapshot, updatedAtMs: 0 })
    if (stopped || body === written) return
    if ((await syncCar(snapshot)) === "unavailable") {
      stop()
      return
    }
    written = body
  }

  const sync = () => {
    if (timer !== null) return
    timer = setTimeout(() => {
      timer = null
      void push().catch(report)
    }, SYNC_DELAY_MS)
  }

  for (const store of [placesStore, botsStore, organizationStore, workspaceStore, botActivityStore, botSeenStore, chatsStore, voiceCallStore]) {
    stops.push(store.subscribe(sync))
  }
  stops.push(
    subscribeMobileForeground((active) => {
      if (active) void drain()
    }),
  )
  const listener: Promise<PluginListener> = onCarAction(() => {
    void drain()
  })
  stops.push(() => {
    void listener.then((registered) => registered.unregister())
  })
  void push()
    .then(() => {
      if (!stopped) return drain()
    })
    .catch(report)
  return stop
}
