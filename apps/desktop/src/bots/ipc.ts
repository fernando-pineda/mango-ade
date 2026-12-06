import { invoke } from "@tauri-apps/api/core"
import * as v from "valibot"

import { placeIdSchema, sessionSchema, type PlaceId, type Session } from "@/lib/ipc"

const avatarSchema = v.object({ shape: v.string(), color: v.string() })

const promptKindSchema = v.picklist(["trust", "permission", "login"])

export type PromptKind = v.InferOutput<typeof promptKindSchema>

const specSchema = v.object({
  name: v.string(),
  avatar: avatarSchema,
  provider: v.string(),
  effort: v.nullable(v.string()),
  soul: v.string(),
  instructions: v.string(),
  workspace: v.optional(v.nullable(v.string())),
  answer_prompts: v.optional(v.array(promptKindSchema)),
  trust_worker_dirs: v.optional(v.boolean()),
})

const botSchema = v.object({ id: v.number(), spec: specSchema })

const listedSchema = v.object({ bot: botSchema, terminal: v.nullable(v.number()) })

const aggregatedBotSchema = v.object({
  place: placeIdSchema,
  placeLabel: v.string(),
  bot: botSchema,
  terminal: v.nullable(v.number()),
})

const providerStatusSchema = v.variant("state", [
  v.object({ state: v.literal("ready") }),
  v.object({ state: v.literal("turned-off") }),
  v.object({ state: v.literal("not-found"), command: v.string(), install: v.nullable(v.string()) }),
  v.object({ state: v.literal("needs-vault-entry"), entry: v.string() }),
  v.object({ state: v.literal("vault-unreadable"), error: v.string() }),
])

const effortSchema = v.object({ id: v.string(), name: v.string() })

const providerSchema = v.object({
  id: v.string(),
  label: v.string(),
  status: providerStatusSchema,
  efforts: v.array(effortSchema),
})

const messageSchema = v.object({
  role: v.picklist(["user", "assistant", "system"]),
  from: v.nullable(v.string()),
  text: v.string(),
  sentAtMs: v.number(),
})

export type BotSpec = v.InferOutput<typeof specSchema>
export type Bot = v.InferOutput<typeof botSchema>
export type ListedBot = v.InferOutput<typeof listedSchema>
export type AggregatedBot = v.InferOutput<typeof aggregatedBotSchema>
export type Provider = v.InferOutput<typeof providerSchema>
export type ProviderStatus = v.InferOutput<typeof providerStatusSchema>
export type Effort = v.InferOutput<typeof effortSchema>
export type StoredMessage = v.InferOutput<typeof messageSchema>

export async function listBots(place: PlaceId): Promise<ListedBot[]> {
  return v.parse(v.array(listedSchema), await invoke("bots", { place }))
}

export async function listAllBots(): Promise<AggregatedBot[]> {
  return v.parse(v.array(aggregatedBotSchema), await invoke("all_bots"))
}

export async function messageBot(
  place: PlaceId,
  bot: number,
  fromPlace: string,
  fromBot: number,
  fromName: string,
  message: string,
): Promise<void> {
  await invoke("message_bot", {
    place,
    bot,
    fromPlace,
    fromBot,
    fromName,
    message,
  })
}

export async function botProviders(place: PlaceId): Promise<Provider[]> {
  return v.parse(v.array(providerSchema), await invoke("bot_providers", { place }))
}

export async function checkBotProviders(place: PlaceId): Promise<Provider[]> {
  return v.parse(v.array(providerSchema), await invoke("check_bot_providers", { place }))
}

export async function setBotProviderEnabled(place: PlaceId, provider: string, enabled: boolean): Promise<Provider[]> {
  return v.parse(v.array(providerSchema), await invoke("set_bot_provider_enabled", { place, provider, enabled }))
}

export async function saveBot(place: PlaceId, bot: number | null, spec: BotSpec): Promise<Bot> {
  return v.parse(botSchema, await invoke("save_bot", { place, bot, spec }))
}

export async function deleteBot(place: PlaceId, bot: number): Promise<void> {
  await invoke("delete_bot", { place, bot })
}

export async function botHistory(place: PlaceId, bot: number): Promise<StoredMessage[]> {
  return v.parse(v.array(messageSchema), await invoke("bot_history", { place, bot }))
}

export async function botTerminal(place: PlaceId, bot: number): Promise<Session> {
  return v.parse(sessionSchema, await invoke("bot_terminal", { place, bot }))
}

export async function refreshBot(place: PlaceId, bot: number): Promise<Session> {
  return v.parse(sessionSchema, await invoke("refresh_bot", { place, bot }))
}

export async function botMemory(place: PlaceId, bot: number): Promise<string[]> {
  return v.parse(v.array(v.string()), await invoke("bot_memory", { place, bot }))
}

export async function setBotMemory(place: PlaceId, bot: number, memory: string[]): Promise<void> {
  await invoke("set_bot_memory", { place, bot, memory })
}
