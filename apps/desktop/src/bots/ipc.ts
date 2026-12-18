import { Channel, invoke } from "@tauri-apps/api/core"
import { listen, type UnlistenFn } from "@tauri-apps/api/event"
import * as v from "valibot"

import type { AttachmentKind } from "@/components/ai-elements/prompt-attachments"
import { placeIdSchema, type PlaceId } from "@/lib/ipc"

const avatarSchema = v.object({ shape: v.string(), color: v.string(), eyes: v.optional(v.nullable(v.string())) })

const specSchema = v.object({
  name: v.string(),
  avatar: avatarSchema,
  provider: v.string(),
  model: v.optional(v.nullable(v.string()), null),
  effort: v.nullable(v.string()),
  soul: v.string(),
  instructions: v.string(),
  workspace: v.optional(v.nullable(v.string())),
  extra_args: v.string(),
})

const botSchema = v.object({ id: v.number(), spec: specSchema })

const listedSchema = v.object({ bot: botSchema, replying: v.boolean(), folder: v.optional(v.nullable(v.number())) })

const folderSchema = v.object({ id: v.number(), name: v.string() })

const groupMemberSchema = v.object({ bot: v.number(), reply_without_mention: v.boolean() })

const groupSpecSchema = v.object({ name: v.string(), members: v.array(groupMemberSchema) })

const groupSchema = v.object({ id: v.number(), spec: groupSpecSchema, folder: v.nullable(v.number()) })

const listedGroupSchema = v.object({ group: groupSchema, replying: v.array(v.number()) })

const organizationSchema = v.object({ folders: v.array(folderSchema), groups: v.array(listedGroupSchema) })

const aggregatedBotSchema = v.object({
  place: placeIdSchema,
  placeLabel: v.string(),
  bot: botSchema,
  replying: v.boolean(),
})

const peerBotSchema = v.object({
  place: v.string(),
  bot: v.number(),
  name: v.string(),
  replying: v.boolean(),
  local: v.boolean(),
  avatar: v.nullable(avatarSchema),
})

const loginSchema = v.object({ name: v.string(), description: v.string(), command: v.array(v.string()) })

const providerStatusSchema = v.variant("state", [
  v.object({ state: v.literal("ready") }),
  v.object({ state: v.literal("turned-off") }),
  v.object({ state: v.literal("not-found"), command: v.string(), install: v.nullable(v.string()) }),
  v.object({ state: v.literal("needs-vault-entry"), entry: v.string() }),
  v.object({ state: v.literal("vault-unreadable"), error: v.string() }),
  v.object({ state: v.literal("needs-login"), logins: v.array(loginSchema) }),
  v.object({ state: v.literal("cannot-start"), error: v.string() }),
])

const providerSchema = v.object({
  id: v.string(),
  label: v.string(),
  status: providerStatusSchema,
  imageGeneration: v.optional(v.boolean(), false),
})

const choiceSchema = v.object({ id: v.string(), name: v.string(), description: v.optional(v.nullable(v.string()), null) })

const sessionOptionsSchema = v.object({
  models: v.array(choiceSchema),
  model: v.nullable(v.string()),
  efforts: v.array(choiceSchema),
  effort: v.nullable(v.string()),
})

const actionSchema = v.variant("name", [
  v.object({ name: v.literal("agents") }),
  v.object({ name: v.literal("prompt_agent"), agent: v.number(), text: v.string() }),
  v.object({ name: v.literal("read_agent"), agent: v.number(), lines: v.number() }),
  v.object({ name: v.literal("wait_agent"), agent: v.number(), seconds: v.number() }),
  v.object({ name: v.literal("remember"), text: v.string() }),
  v.object({ name: v.literal("forget"), number: v.number() }),
  v.object({ name: v.literal("browser_open"), url: v.string() }),
  v.object({ name: v.literal("browser_snapshot"), diff: v.boolean() }),
  v.object({ name: v.literal("browser_act"), summary: v.string() }),
  v.object({ name: v.literal("browser_flow"), summary: v.string() }),
  v.object({ name: v.literal("browser_fetch"), method: v.string(), url: v.string() }),
  v.object({ name: v.literal("browser_network"), filter: v.nullable(v.string()) }),
  v.object({ name: v.literal("browser_page_tools"), tool: v.nullable(v.string()) }),
  v.object({ name: v.literal("screenshot") }),
  v.object({ name: v.literal("computer"), summary: v.string() }),
  v.object({ name: v.literal("web_search"), query: v.string(), max_results: v.number() }),
  v.object({ name: v.literal("web_fetch"), url: v.string() }),
  v.object({ name: v.literal("tool_call"), tool: v.string(), input: v.string() }),
  v.object({
    name: v.literal("create_agent"),
    agent_name: v.string(),
    program: v.string(),
    args: v.array(v.string()),
    cwd: v.nullable(v.string()),
    parent: v.nullable(v.number()),
    prompt: v.nullable(v.string()),
  }),
  v.object({ name: v.literal("message_bot"), target: v.string(), text: v.string() }),
])

const outcomeSchema = v.variant("type", [
  v.object({ type: v.literal("text"), text: v.string() }),
  v.object({ type: v.literal("image"), data: v.string() }),
  v.object({ type: v.literal("failed"), reason: v.string() }),
])

const mediaSourceSchema = v.variant("type", [
  v.object({ type: v.literal("url"), url: v.string() }),
  v.object({ type: v.literal("attachment"), id: v.string(), mimeType: v.string(), size: v.number() }),
])

const toneSchema = v.picklist(["neutral", "info", "success", "warning", "danger"])

const uiMediaSchema = v.object({
  kind: v.picklist(["image", "video"]),
  source: mediaSourceSchema,
  alt: v.string(),
  title: v.optional(v.string()),
  caption: v.optional(v.string()),
})

const uiComponentSchema = v.variant("kind", [
  v.object({ kind: v.literal("image"), media: uiMediaSchema }),
  v.object({ kind: v.literal("carousel"), title: v.optional(v.string()), items: v.array(uiMediaSchema) }),
  v.object({ kind: v.literal("video"), media: uiMediaSchema, poster: v.optional(mediaSourceSchema) }),
  v.object({
    kind: v.literal("metrics"),
    title: v.optional(v.string()),
    items: v.array(
      v.object({ label: v.string(), value: v.string(), delta: v.optional(v.string()), tone: v.optional(toneSchema) }),
    ),
  }),
  v.object({
    kind: v.literal("table"),
    title: v.optional(v.string()),
    columns: v.array(v.string()),
    rows: v.array(v.array(v.string())),
  }),
  v.object({ kind: v.literal("callout"), tone: toneSchema, title: v.string(), body: v.string() }),
  v.object({
    kind: v.literal("weather"),
    forecast: v.object({
      sky: v.picklist(["sunny", "cloudy", "rain", "snow", "storm", "fog"]),
      place: v.string(),
      time: v.string(),
      temperature: v.number(),
      summary: v.string(),
      high: v.number(),
      low: v.number(),
      precipitation: v.number(),
      humidity: v.number(),
      wind: v.number(),
      days: v.array(
        v.object({
          day: v.string(),
          name: v.string(),
          condition: v.picklist(["sunny", "partly-cloudy", "cloudy", "rain", "storm", "snow", "fog"]),
          high: v.number(),
          low: v.number(),
        }),
      ),
      hours: v.array(v.object({ hour: v.number(), temperature: v.number(), precipitation: v.number(), wind: v.number() })),
    }),
  }),
  v.object({
    kind: v.literal("places_map"),
    title: v.optional(v.string()),
    places: v.array(
      v.object({
        name: v.string(),
        lat: v.number(),
        lng: v.number(),
        address: v.optional(v.string()),
        category: v.optional(v.string()),
        rating: v.optional(v.number()),
        description: v.optional(v.string()),
        url: v.optional(v.string()),
        photo: v.optional(mediaSourceSchema),
      }),
    ),
  }),
  v.object({
    kind: v.literal("questionnaire"),
    title: v.optional(v.string()),
    questions: v.array(
      v.object({
        id: v.string(),
        question: v.string(),
        select: v.picklist(["single", "multiple"]),
        options: v.array(v.object({ value: v.string(), label: v.string(), description: v.optional(v.string()) })),
        other: v.boolean(),
      }),
    ),
  }),
  v.object({
    kind: v.literal("chart"),
    chart: v.picklist(["area", "bar", "ranked"]),
    title: v.optional(v.string()),
    labels: v.array(v.string()),
    series: v.array(v.object({ label: v.string(), values: v.array(v.number()) })),
  }),
  v.object({ kind: v.literal("progress"), title: v.optional(v.string()), steps: v.array(v.string()), completed: v.number() }),
  v.object({ kind: v.literal("custom"), slug: v.string(), name: v.string(), format: v.number(), template: v.string(), data: v.string() }),
  v.object({ kind: v.literal("widget"), slug: v.string(), title: v.string(), size: v.optional(v.picklist(["small", "medium", "large"])) }),
  v.object({
    kind: v.literal("ui_options"),
    title: v.optional(v.string()),
    prompt: v.optional(v.string()),
    options: v.array(
      v.object({
        id: v.string(),
        title: v.string(),
        description: v.optional(v.string()),
        preview: v.variant("type", [
          v.object({ type: v.literal("html"), html: v.string(), height: v.optional(v.number()) }),
          v.object({ type: v.literal("image"), media: uiMediaSchema }),
        ]),
      }),
    ),
  }),
])

const generationSchema = v.object({
  id: v.number(),
  prompt: v.string(),
  revisedPrompt: v.optional(v.string()),
  tool: v.string(),
  status: v.picklist(["generating", "done", "failed"]),
  error: v.optional(v.string()),
  image: v.optional(
    v.object({ attachmentId: v.string(), mimeType: v.string(), size: v.number(), width: v.number(), height: v.number() }),
  ),
  feedback: v.optional(v.picklist(["good", "bad"])),
  startedAtMs: v.number(),
  finishedAtMs: v.optional(v.number()),
})

const chunkSchema = v.variant("type", [
  v.object({ type: v.literal("text"), delta: v.string() }),
  v.object({ type: v.literal("reasoning"), delta: v.string() }),
  v.object({ type: v.literal("tool-started"), call: v.number(), action: actionSchema }),
  v.object({ type: v.literal("tool-ended"), call: v.number(), outcome: outcomeSchema }),
  v.object({ type: v.literal("ui"), component: uiComponentSchema }),
  v.object({ type: v.literal("generation"), generation: generationSchema }),
  v.object({ type: v.literal("finished") }),
  v.object({ type: v.literal("failed"), message: v.string() }),
  v.object({ type: v.literal("disconnected") }),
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
    attachmentId: v.optional(v.string()),
    size: v.optional(v.number()),
  }),
  v.object({
    type: v.literal("video"),
    mimeType: v.string(),
    name: v.optional(v.string()),
    size: v.number(),
    attachmentId: v.string(),
  }),
  v.object({
    type: v.literal("file"),
    mimeType: v.string(),
    name: v.optional(v.string()),
    size: v.number(),
    attachmentId: v.string(),
  }),
  v.object({ type: v.literal("ui"), component: uiComponentSchema }),
  v.object({ type: v.literal("generation"), generation: generationSchema }),
  v.object({ type: v.literal("reply"), messageId: v.number(), author: v.string(), bot: v.optional(v.number()), excerpt: v.string() }),
])

const messageSchema = v.object({
  id: v.optional(v.number()),
  role: v.picklist(["user", "assistant", "system"]),
  parts: v.array(partSchema),
  sentAtMs: v.number(),
  agent: v.optional(v.object({ session: v.number(), name: v.string(), program: v.nullable(v.string()) })),
  peer: v.optional(
    v.object({ place: v.string(), botId: v.number(), name: v.string(), avatar: v.nullable(avatarSchema) }),
  ),
  member: v.optional(v.object({ botId: v.number(), name: v.string(), avatar: v.nullable(avatarSchema) })),
  kind: v.optional(v.picklist(["agent-report", "compaction", "clear", "scheduled-task", "bot-message", "notice"])),
  side: v.optional(v.boolean()),
})

const queuedSchema = v.object({ id: v.number(), text: v.string(), attachments: v.array(v.string()), queuedAtMs: v.number() })

const historySchema = v.object({
  messages: v.array(messageSchema),
  replying: v.nullable(v.array(partSchema)),
  queue: v.array(queuedSchema),
  side: v.array(queuedSchema),
})

const groupHistorySchema = v.object({ messages: v.array(messageSchema), replying: v.array(v.number()) })

const settingsSchema = v.object({ generativeUiEnabled: v.boolean() })

const propKindSchema = v.picklist(["text", "number", "boolean", "list", "object"])

const componentPropSchema = v.object({ name: v.string(), kind: propKindSchema, required: v.boolean(), description: v.string() })

const customComponentSpecSchema = v.object({
  slug: v.string(),
  name: v.string(),
  description: v.string(),
  props: v.array(componentPropSchema),
  template: v.string(),
  sampleData: v.string(),
  enabled: v.boolean(),
})

const customComponentSchema = v.object({
  ...customComponentSpecSchema.entries,
  createdByBot: v.nullable(v.number()),
  createdAtMs: v.number(),
  updatedAtMs: v.number(),
})

const customComponentsEventSchema = v.object({ type: v.literal("custom-components"), place: placeIdSchema })

const reportSchema = v.object({ place: placeIdSchema, bot: v.number(), message: messageSchema })

const liveSchema = v.variant("type", [
  v.object({ type: v.literal("message"), place: placeIdSchema, bot: v.number(), message: messageSchema }),
  v.object({ type: v.literal("turn"), place: placeIdSchema, bot: v.number(), replying: v.boolean() }),
  v.object({ type: v.literal("queue"), place: placeIdSchema, bot: v.number(), queue: v.array(queuedSchema) }),
  v.object({ type: v.literal("rewound"), place: placeIdSchema, bot: v.number(), fromId: v.number() }),
  v.object({ type: v.literal("generation"), place: placeIdSchema, bot: v.number(), generation: generationSchema }),
  v.object({ type: v.literal("generation-removed"), place: placeIdSchema, bot: v.number(), id: v.number() }),
  v.object({ type: v.literal("side"), place: placeIdSchema, bot: v.number(), pending: v.array(queuedSchema) }),
  v.object({ type: v.literal("notified"), place: placeIdSchema, bot: v.number(), outcome: v.picklist(["finished", "failed"]), detail: v.nullable(v.string()) }),
  v.object({ type: v.literal("organization"), place: placeIdSchema }),
  v.object({ type: v.literal("group-message"), place: placeIdSchema, group: v.number(), message: messageSchema }),
  v.object({ type: v.literal("group-turn"), place: placeIdSchema, group: v.number(), bot: v.number(), replying: v.boolean() }),
  v.object({ type: v.literal("group-cleared"), place: placeIdSchema, group: v.number() }),
])

export type Avatar = v.InferOutput<typeof avatarSchema>
export type BotSpec = v.InferOutput<typeof specSchema>
export type Bot = v.InferOutput<typeof botSchema>
export type ListedBot = v.InferOutput<typeof listedSchema>
export type Folder = v.InferOutput<typeof folderSchema>
export type GroupMember = v.InferOutput<typeof groupMemberSchema>
export type GroupSpec = v.InferOutput<typeof groupSpecSchema>
export type Group = v.InferOutput<typeof groupSchema>
export type ListedGroup = v.InferOutput<typeof listedGroupSchema>
export type Organization = v.InferOutput<typeof organizationSchema>
export type GroupHistoryDto = v.InferOutput<typeof groupHistorySchema>
export type AggregatedBot = v.InferOutput<typeof aggregatedBotSchema>
export type PeerBot = v.InferOutput<typeof peerBotSchema>
export type Provider = v.InferOutput<typeof providerSchema>
export type ProviderStatus = v.InferOutput<typeof providerStatusSchema>
export type SessionOptions = v.InferOutput<typeof sessionOptionsSchema>
export type ActionDto = v.InferOutput<typeof actionSchema>
export type OutcomeDto = v.InferOutput<typeof outcomeSchema>
export type MediaSource = v.InferOutput<typeof mediaSourceSchema>
export type Tone = v.InferOutput<typeof toneSchema>
export type UiMedia = v.InferOutput<typeof uiMediaSchema>
export type UiComponent = v.InferOutput<typeof uiComponentSchema>
export type GenerationDto = v.InferOutput<typeof generationSchema>
export type Feedback = NonNullable<GenerationDto["feedback"]>
export type ChunkDto = v.InferOutput<typeof chunkSchema>
export type PartDto = v.InferOutput<typeof partSchema>
export type MessageDto = v.InferOutput<typeof messageSchema>
export type QueuedDto = v.InferOutput<typeof queuedSchema>
export type HistoryDto = v.InferOutput<typeof historySchema>
export type BotSettings = v.InferOutput<typeof settingsSchema>
export type PropKind = v.InferOutput<typeof propKindSchema>
export type ComponentProp = v.InferOutput<typeof componentPropSchema>
export type CustomComponentSpec = v.InferOutput<typeof customComponentSpecSchema>
export type CustomComponent = v.InferOutput<typeof customComponentSchema>
export type BotReport = v.InferOutput<typeof reportSchema>
export type BotLiveEvent = v.InferOutput<typeof liveSchema>
export type MediaInput = { mimeType: string; name?: string } & ({ dataBase64: string } | { upload: string; size: number })
export type ReplyTarget = { messageId: number; author: string; bot?: number; excerpt: string }
export type Outgoing = { text: string; images: MediaInput[]; videos: MediaInput[]; files: MediaInput[]; reply?: ReplyTarget }

export async function listBots(place: PlaceId): Promise<ListedBot[]> {
  return v.parse(v.array(listedSchema), await invoke("bots", { place }))
}

export async function listAllBots(): Promise<AggregatedBot[]> {
  return v.parse(v.array(aggregatedBotSchema), await invoke("all_bots"))
}

export async function peerBots(place: PlaceId): Promise<PeerBot[]> {
  return v.parse(v.array(peerBotSchema), await invoke("peer_bots", { place }))
}

export async function messageBot(
  place: PlaceId,
  bot: number,
  fromPlace: string,
  fromBot: number,
  fromName: string,
  fromAvatar: Avatar | null,
  message: string,
): Promise<void> {
  await invoke("message_bot", { place, bot, fromPlace, fromBot, fromName, fromAvatar, message })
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

export async function botOrganization(place: PlaceId): Promise<Organization> {
  return v.parse(organizationSchema, await invoke("bot_organization", { place }))
}

export async function createBotFolder(place: PlaceId, name: string): Promise<Folder> {
  return v.parse(folderSchema, await invoke("create_bot_folder", { place, name }))
}

export async function renameBotFolder(place: PlaceId, folder: number, name: string): Promise<Folder> {
  return v.parse(folderSchema, await invoke("rename_bot_folder", { place, folder, name }))
}

export async function deleteBotFolder(place: PlaceId, folder: number): Promise<void> {
  await invoke("delete_bot_folder", { place, folder })
}

export async function moveBotToFolder(place: PlaceId, bot: number, folder: number | null): Promise<void> {
  await invoke("move_bot", { place, bot, folder })
}

export async function saveBotGroup(place: PlaceId, group: number | null, spec: GroupSpec): Promise<Group> {
  return v.parse(groupSchema, await invoke("save_bot_group", { place, group, spec }))
}

export async function deleteBotGroup(place: PlaceId, group: number): Promise<void> {
  await invoke("delete_bot_group", { place, group })
}

export async function moveBotGroupToFolder(place: PlaceId, group: number, folder: number | null): Promise<void> {
  await invoke("move_bot_group", { place, group, folder })
}

export async function botGroupHistory(place: PlaceId, group: number): Promise<GroupHistoryDto> {
  return v.parse(groupHistorySchema, await invoke("bot_group_history", { place, group }))
}

export async function sendToBotGroup(place: PlaceId, group: number, text: string, replyTo?: number): Promise<void> {
  await invoke("send_to_bot_group", { place, group, text, replyTo })
}

export async function subscribeBotGroup(place: PlaceId, group: number, bot: number, onChunk: (chunk: ChunkDto) => void): Promise<boolean> {
  return v.parse(v.boolean(), await invoke("subscribe_bot_group", { place, group, bot, chunks: chunkChannel(onChunk) }))
}

export async function stopBotGroup(place: PlaceId, group: number): Promise<void> {
  await invoke("stop_bot_group", { place, group })
}

export async function clearBotGroup(place: PlaceId, group: number): Promise<void> {
  await invoke("clear_bot_group", { place, group })
}

export async function botHistory(place: PlaceId, bot: number): Promise<HistoryDto> {
  return v.parse(historySchema, await invoke("bot_history", { place, bot }))
}

function chunkChannel(onChunk: (chunk: ChunkDto) => void): Channel {
  return new Channel((raw) => {
    const parsed = v.safeParse(chunkSchema, raw)
    onChunk(parsed.success ? parsed.output : { type: "failed", message: "The reply sent something this app cannot read." })
  })
}

export async function sendToBot(
  place: PlaceId,
  bot: number,
  outgoing: Outgoing,
  onChunk: (chunk: ChunkDto) => void,
): Promise<void> {
  await invoke("send_to_bot", { place, bot, ...outgoing, replyTo: outgoing.reply?.messageId, chunks: chunkChannel(onChunk) })
}

export async function editBotMessage(
  place: PlaceId,
  bot: number,
  messageId: number,
  text: string,
  onChunk: (chunk: ChunkDto) => void,
): Promise<void> {
  await invoke("edit_bot_message", { place, bot, messageId, text, chunks: chunkChannel(onChunk) })
}

export async function queueBotMessage(place: PlaceId, bot: number, outgoing: Outgoing, steer: boolean): Promise<void> {
  await invoke("queue_bot_message", { place, bot, ...outgoing, replyTo: outgoing.reply?.messageId, steer })
}

export async function unqueueBotMessage(place: PlaceId, bot: number, id: number): Promise<void> {
  await invoke("unqueue_bot_message", { place, bot, id })
}

export async function steerQueuedBotMessage(place: PlaceId, bot: number, id: number): Promise<void> {
  await invoke("steer_queued_bot_message", { place, bot, id })
}

export async function subscribeBot(place: PlaceId, bot: number, onChunk: (chunk: ChunkDto) => void): Promise<boolean> {
  return v.parse(v.boolean(), await invoke("subscribe_bot", { place, bot, chunks: chunkChannel(onChunk) }))
}

export async function stopBot(place: PlaceId, bot: number): Promise<void> {
  await invoke("stop_bot", { place, bot })
}

export async function clearBot(place: PlaceId, bot: number): Promise<void> {
  await invoke("clear_bot", { place, bot })
}

export async function botBeginUpload(place: PlaceId, bot: number, kind: AttachmentKind, size: number): Promise<string> {
  return v.parse(v.string(), await invoke("bot_begin_upload", { place, bot, kind, size }))
}

export async function botDiscardUploads(place: PlaceId, bot: number, uploads: string[]): Promise<void> {
  await invoke("bot_discard_uploads", { place, bot, uploads })
}

export async function botUploadChunk(place: PlaceId, bot: number, upload: string, offset: number, chunk: Uint8Array): Promise<void> {
  await invoke("bot_upload_chunk", chunk, {
    headers: { "mango-place": place, "mango-bot": String(bot), "mango-upload": upload, "mango-offset": String(offset) },
  })
}

export async function botAttachmentRange(place: PlaceId, bot: number, id: string, offset: number, length: number): Promise<unknown> {
  return invoke("bot_attachment_range", { place, bot, id, offset, length })
}

export async function botGallery(place: PlaceId, bot: number): Promise<GenerationDto[]> {
  return v.parse(v.array(generationSchema), await invoke("bot_gallery", { place, bot }))
}

export async function rateBotGeneration(place: PlaceId, bot: number, id: number, feedback: Feedback | null): Promise<void> {
  await invoke("rate_bot_generation", { place, bot, id, feedback })
}

export async function deleteBotGeneration(place: PlaceId, bot: number, id: number): Promise<void> {
  await invoke("delete_bot_generation", { place, bot, id })
}

export async function botSessionOptions(place: PlaceId, bot: number): Promise<SessionOptions> {
  return v.parse(sessionOptionsSchema, await invoke("bot_session_options", { place, bot }))
}

export async function setBotModel(place: PlaceId, bot: number, model: string): Promise<SessionOptions> {
  return v.parse(sessionOptionsSchema, await invoke("set_bot_model", { place, bot, model }))
}

export async function setBotEffort(place: PlaceId, bot: number, effort: string): Promise<SessionOptions> {
  return v.parse(sessionOptionsSchema, await invoke("set_bot_effort", { place, bot, effort }))
}

export async function botSettings(place: PlaceId): Promise<BotSettings> {
  return v.parse(settingsSchema, await invoke("bot_settings", { place }))
}

export async function setBotSettings(place: PlaceId, settings: BotSettings): Promise<BotSettings> {
  return v.parse(settingsSchema, await invoke("set_bot_settings", { place, settings }))
}

export async function customComponents(place: PlaceId): Promise<CustomComponent[]> {
  return v.parse(v.array(customComponentSchema), await invoke("custom_components", { place }))
}

export async function saveCustomComponent(place: PlaceId, spec: CustomComponentSpec, baseUpdatedAtMs: number | null): Promise<CustomComponent> {
  return v.parse(customComponentSchema, await invoke("save_custom_component", { place, spec, baseUpdatedAtMs }))
}

export async function setCustomComponentEnabled(place: PlaceId, slug: string, enabled: boolean): Promise<CustomComponent> {
  return v.parse(customComponentSchema, await invoke("set_custom_component_enabled", { place, slug, enabled }))
}

export async function deleteCustomComponent(place: PlaceId, slug: string): Promise<void> {
  await invoke("delete_custom_component", { place, slug })
}

export function onCustomComponentsChanged(handler: (place: PlaceId) => void): Promise<UnlistenFn> {
  return listen("bot-report", (event) => {
    const parsed = v.safeParse(customComponentsEventSchema, event.payload)
    if (parsed.success) handler(parsed.output.place)
  })
}

export function onBotReport(handler: (report: BotReport | BotLiveEvent) => void): Promise<UnlistenFn> {
  return listen("bot-report", (event) => {
    const live = v.safeParse(liveSchema, event.payload)
    if (live.success) {
      handler(live.output)
      return
    }
    const parsed = v.safeParse(reportSchema, event.payload)
    if (parsed.success) handler(parsed.output)
  })
}
