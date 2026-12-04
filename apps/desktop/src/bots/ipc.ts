import { Channel, invoke } from "@tauri-apps/api/core"
import { listen, type UnlistenFn } from "@tauri-apps/api/event"
import * as v from "valibot"

import { placeIdSchema, type PlaceId } from "@/lib/ipc"

const avatarSchema = v.object({ shape: v.string(), color: v.string() })

const promptKindSchema = v.picklist(["trust", "permission", "login"])

export type PromptKind = v.InferOutput<typeof promptKindSchema>

const specSchema = v.object({
  name: v.string(),
  avatar: avatarSchema,
  provider: v.string(),
  model: v.nullable(v.string()),
  effort: v.nullable(v.string()),
  soul: v.string(),
  instructions: v.string(),
  calls_enabled: v.optional(v.boolean()),
  call_rules: v.optional(v.string()),
  voice_id: v.optional(v.nullable(v.string())),
  call_cooldown_secs: v.optional(v.nullable(v.number())),
  workspace: v.optional(v.nullable(v.string())),
  answer_prompts: v.optional(v.array(promptKindSchema)),
  trust_worker_dirs: v.optional(v.boolean()),
})

const botSchema = v.object({ id: v.number(), spec: specSchema })

const listedSchema = v.object({ bot: botSchema, replying: v.boolean() })

const aggregatedBotSchema = v.object({
  place: placeIdSchema,
  placeLabel: v.string(),
  bot: botSchema,
  replying: v.boolean(),
})

const providerStatusSchema = v.variant("state", [
  v.object({ state: v.literal("ready") }),
  v.object({ state: v.literal("turned-off") }),
  v.object({ state: v.literal("not-found"), command: v.string(), install: v.nullable(v.string()) }),
  v.object({ state: v.literal("needs-vault-entry"), entry: v.string() }),
  v.object({ state: v.literal("vault-unreadable"), error: v.string() }),
  v.object({
    state: v.literal("needs-login"),
    logins: v.array(v.object({ name: v.string(), description: v.string(), command: v.array(v.string()) })),
  }),
  v.object({ state: v.literal("cannot-start"), error: v.string() }),
])

const effortSchema = v.object({ id: v.string(), name: v.string() })

const providerSchema = v.object({
  id: v.string(),
  label: v.string(),
  restricted: v.boolean(),
  status: providerStatusSchema,
  efforts: v.array(effortSchema),
})

const modelSchema = v.object({ id: v.string(), name: v.string() })

export const actionSchema = v.variant("name", [
  v.object({ name: v.literal("agents") }),
  v.object({ name: v.literal("prompt_agent"), agent: v.number(), text: v.string() }),
  v.object({ name: v.literal("read_agent"), agent: v.number(), lines: v.number() }),
  v.object({ name: v.literal("wait_agent"), agent: v.number(), seconds: v.number() }),
  v.object({
    name: v.literal("show_artifact"),
    title: v.string(),
    kind: v.picklist(["markdown", "html", "code"]),
    language: v.nullable(v.string()),
    content: v.string(),
  }),
  v.object({ name: v.literal("remember"), text: v.string() }),
  v.object({ name: v.literal("forget"), number: v.number() }),
  v.object({ name: v.literal("browser_open"), url: v.string() }),
  v.object({ name: v.literal("screenshot") }),
  v.object({ name: v.literal("computer"), summary: v.string() }),
  v.object({ name: v.literal("web_search"), query: v.string(), max_results: v.number() }),
  v.object({ name: v.literal("web_fetch"), url: v.string() }),
  v.object({ name: v.literal("tool_call"), tool: v.string(), input: v.string() }),
  v.object({ name: v.literal("composio_list") }),
  v.object({
    name: v.literal("composio_execute"),
    toolkit: v.string(),
    action: v.string(),
    params_json: v.string(),
  }),
  v.object({
    name: v.literal("call_user"),
    reason: v.string(),
    opening_line: v.string(),
  }),
  v.object({
    name: v.literal("create_agent"),
    agent_name: v.string(),
    program: v.string(),
    args: v.array(v.string()),
    cwd: v.nullable(v.string()),
    parent: v.nullable(v.number()),
    prompt: v.nullable(v.string()),
  }),
])

export const outcomeSchema = v.variant("type", [
  v.object({ type: v.literal("text"), text: v.string() }),
  v.object({ type: v.literal("image"), data: v.string() }),
  v.object({ type: v.literal("failed"), reason: v.string() }),
])

const partSchema = v.variant("type", [
  v.object({ type: v.literal("text"), text: v.string() }),
  v.object({ type: v.literal("reasoning"), text: v.string() }),
  v.object({ type: v.literal("tool"), call: v.number(), action: actionSchema, outcome: v.nullable(outcomeSchema) }),
  v.object({
    type: v.literal("image"),
    mimeType: v.string(),
    name: v.optional(v.string()),
    data: v.string(),
  }),
  v.object({
    type: v.literal("video"),
    mimeType: v.string(),
    name: v.optional(v.string()),
    size: v.number(),
    attachmentId: v.optional(v.string()),
    data: v.optional(v.string()),
    place: v.optional(placeIdSchema),
    bot: v.optional(v.number()),
  }),
  v.object({
    type: v.literal("file"),
    mimeType: v.string(),
    name: v.optional(v.string()),
    size: v.number(),
    attachmentId: v.optional(v.string()),
    data: v.optional(v.string()),
    place: v.optional(placeIdSchema),
    bot: v.optional(v.number()),
  }),
])

export type BotImageInput = {
  mimeType: string
  name?: string
  dataBase64: string
}

export type BotVideoInput = BotImageInput

export type BotFileInput = BotImageInput

const agentOriginSchema = v.object({
  session: v.number(),
  name: v.string(),
  program: v.nullable(v.string()),
})

const eventKindSchema = v.picklist(["agent-report", "compaction"])

const messageSchema = v.object({
  role: v.picklist(["user", "assistant", "system"]),
  parts: v.array(partSchema),
  sentAtMs: v.number(),
  agent: v.optional(agentOriginSchema),
  kind: v.optional(eventKindSchema),
})

const botReportSchema = v.object({
  place: placeIdSchema,
  bot: v.number(),
  message: messageSchema,
})

const historySchema = v.object({
  messages: v.array(messageSchema),
  replying: v.nullable(v.array(partSchema)),
})

const chunkSchema = v.variant("type", [
  v.object({ type: v.literal("text"), delta: v.string() }),
  v.object({ type: v.literal("reasoning"), delta: v.string() }),
  v.object({ type: v.literal("tool-started"), call: v.number(), action: actionSchema }),
  v.object({ type: v.literal("tool-ended"), call: v.number(), outcome: outcomeSchema }),
  v.object({ type: v.literal("finished") }),
  v.object({ type: v.literal("failed"), message: v.string() }),
])

export type BotSpec = v.InferOutput<typeof specSchema>
export type Bot = v.InferOutput<typeof botSchema>
export type ListedBot = v.InferOutput<typeof listedSchema>
export type AggregatedBot = v.InferOutput<typeof aggregatedBotSchema>
export type Provider = v.InferOutput<typeof providerSchema>
export type ProviderStatus = v.InferOutput<typeof providerStatusSchema>
export type Effort = v.InferOutput<typeof effortSchema>
export type Model = v.InferOutput<typeof modelSchema>
export type BotAction = v.InferOutput<typeof actionSchema>
export type BotOutcome = v.InferOutput<typeof outcomeSchema>
export type AgentOrigin = v.InferOutput<typeof agentOriginSchema>
export type BotEventKind = v.InferOutput<typeof eventKindSchema>
export type StoredMessage = v.InferOutput<typeof messageSchema>
export type StoredHistory = v.InferOutput<typeof historySchema>
export type BotChunk = v.InferOutput<typeof chunkSchema>
export type BotReportEvent = v.InferOutput<typeof botReportSchema>

export function onBotReport(handler: (report: BotReportEvent) => void): Promise<UnlistenFn> {
  return listen("bot-report", (event) => {
    handler(v.parse(botReportSchema, event.payload))
  })
}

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

export async function botModels(place: PlaceId, provider: string): Promise<Model[]> {
  return v.parse(v.array(modelSchema), await invoke("bot_models", { place, provider }))
}

export async function saveBot(place: PlaceId, bot: number | null, spec: BotSpec): Promise<Bot> {
  return v.parse(botSchema, await invoke("save_bot", { place, bot, spec }))
}

export async function deleteBot(place: PlaceId, bot: number): Promise<void> {
  await invoke("delete_bot", { place, bot })
}

function withAttachmentOrigin(parts: StoredMessage["parts"], place: PlaceId, bot: number): StoredMessage["parts"] {
  return parts.map((part) =>
    part.type === "video" || part.type === "file" ? { ...part, place, bot } : part,
  )
}

export async function botHistory(place: PlaceId, bot: number): Promise<StoredHistory> {
  const parsed = v.parse(historySchema, await invoke("bot_history", { place, bot }))
  return {
    messages: parsed.messages.map((message) => ({
      ...message,
      parts: withAttachmentOrigin(message.parts, place, bot),
    })),
    replying: parsed.replying === null ? null : withAttachmentOrigin(parsed.replying, place, bot),
  }
}

export async function readBotAttachment(place: PlaceId, bot: number, id: string): Promise<ArrayBuffer> {
  return v.parse(v.instance(ArrayBuffer), await invoke("bot_attachment", { place, bot, id }))
}

export async function sendToBot(
  place: PlaceId,
  bot: number,
  text: string,
  images: readonly BotImageInput[],
  onChunk: (chunk: BotChunk) => void,
  videos: readonly BotVideoInput[] = [],
  files: readonly BotFileInput[] = [],
): Promise<void> {
  const chunks = new Channel<BotChunk>()
  chunks.onmessage = (chunk) => {
    onChunk(v.parse(chunkSchema, chunk))
  }
  await invoke("send_to_bot", { place, bot, text, images, videos, files, chunks })
}

export async function subscribeToBot(place: PlaceId, bot: number, onChunk: (chunk: BotChunk) => void): Promise<boolean> {
  const chunks = new Channel<BotChunk>()
  chunks.onmessage = (chunk) => {
    onChunk(v.parse(chunkSchema, chunk))
  }
  return v.parse(v.boolean(), await invoke("subscribe_bot", { place, bot, chunks }))
}

export async function stopBot(place: PlaceId, bot: number): Promise<void> {
  await invoke("stop_bot", { place, bot })
}

export async function refreshBot(place: PlaceId, bot: number): Promise<void> {
  await invoke("refresh_bot", { place, bot })
}

export async function botMemory(place: PlaceId, bot: number): Promise<string[]> {
  return v.parse(v.array(v.string()), await invoke("bot_memory", { place, bot }))
}

export async function setBotMemory(place: PlaceId, bot: number, memory: string[]): Promise<void> {
  await invoke("set_bot_memory", { place, bot, memory })
}

export async function botScreen(place: PlaceId, bot: number): Promise<string> {
  return v.parse(v.string(), await invoke("bot_screen", { place, bot }))
}
