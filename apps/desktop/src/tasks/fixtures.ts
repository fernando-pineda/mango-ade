import type { ListedBot } from "@/bots/ipc"
import type { ScheduledTask } from "@/bots/scheduled-tasks"
import { botKey } from "@/bots/store"
import type { PlaceId, Session } from "@/lib/ipc"
import type { SessionEntry } from "@/state/places"

import { placedKey, type PlacedAgent, type PlacedScheduled, type PlacedTask } from "./board"
import type { WorkTask } from "./ipc"

export function workTask(id: number, patch: Partial<WorkTask> = {}): WorkTask {
  return {
    id,
    title: `Task ${String(id)}`,
    description: "",
    status: "backlog",
    priority: "medium",
    botId: null,
    workerSessionId: null,
    workerName: null,
    position: id,
    createdAtMs: 1,
    updatedAtMs: 1,
    ...patch,
  }
}

export function session(id: number, name: string, state: Session["state"] = "working"): SessionEntry {
  return {
    key: `host:${String(id)}`,
    place: "host",
    placeLabel: "vps",
    parentKey: null,
    agentKey: `host:${String(id)}`,
    session: {
      id,
      parent: null,
      name,
      cwd: "/repo",
      state,
      statusText: null,
      lastActivityMs: 1,
      program: "claude",
      running: true,
      mobileViewing: false,
      ownerBot: 1,
    },
  }
}

export function listedBot(id: number, name: string, color = "#ff6a1a"): ListedBot {
  return {
    bot: {
      id,
      spec: {
        name,
        avatar: { shape: "circle", color },
        provider: "demo",
        model: null,
        effort: null,
        soul: "",
        instructions: "",
        extra_args: "",
      },
    },
    replying: false,
  }
}

export function placedTask(place: PlaceId, placeLabel: string, id: number, patch: Partial<WorkTask> = {}): PlacedTask {
  return { key: placedKey(place, id), place, placeLabel, task: workTask(id, patch) }
}

export function placedAgent(place: PlaceId, placeLabel: string, id: number, name: string, color?: string): PlacedAgent {
  return { key: botKey(place, id), place, placeLabel, listed: listedBot(id, name, color) }
}

export function placedScheduled(place: PlaceId, placeLabel: string, task: ScheduledTask): PlacedScheduled {
  return { key: placedKey(place, task.id), place, placeLabel, task }
}
