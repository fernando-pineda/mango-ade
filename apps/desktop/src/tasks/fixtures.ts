import type { ListedBot } from "@/bots/ipc"
import type { ScheduledTask } from "@/bots/scheduled-tasks"
import type { PlaceId } from "@/lib/ipc"

import { placedKey, type PlacedScheduled } from "./placed"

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

export function placedScheduled(place: PlaceId, placeLabel: string, task: ScheduledTask): PlacedScheduled {
  return { key: placedKey(place, task.id), place, placeLabel, task }
}
