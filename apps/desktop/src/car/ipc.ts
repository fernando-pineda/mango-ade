import { addPluginListener, invoke, type PluginListener } from "@tauri-apps/api/core"
import * as v from "valibot"

import type { CarSnapshot } from "./snapshot"

const PLUGIN = "mango-car"

const syncSchema = v.object({ status: v.picklist(["written", "unavailable"]) })

const actionSchema = v.object({
  id: v.string(),
  kind: v.picklist(["voice", "endVoice", "approve", "hold", "refresh"]),
  place: v.string(),
  bot: v.number(),
  atMs: v.number(),
})

export type CarAction = v.InferOutput<typeof actionSchema>
export type CarSyncStatus = v.InferOutput<typeof syncSchema>["status"]

export async function syncCar(snapshot: CarSnapshot): Promise<CarSyncStatus> {
  return v.parse(syncSchema, await invoke(`plugin:${PLUGIN}|sync_car`, { snapshot })).status
}

export async function pendingCarActions(): Promise<CarAction[]> {
  return v.parse(v.array(actionSchema), await invoke(`plugin:${PLUGIN}|pending_car_actions`))
}

export async function ackCarActions(ids: readonly string[]): Promise<void> {
  await invoke(`plugin:${PLUGIN}|ack_car_actions`, { ids })
}

export function onCarAction(listener: () => void): Promise<PluginListener> {
  return addPluginListener(PLUGIN, "carAction", listener)
}
