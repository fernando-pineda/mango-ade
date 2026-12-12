import { downloadBlob } from "@/design/files"
import type { PlaceId } from "@/lib/ipc"

import { acquireAttachmentUrl, releaseAttachmentUrl } from "./attachment-url"
import { outgoingFrom, withFeedback } from "./chat-model"
import { applyGeneration, applyGenerationRemoved, queueChat, queuesNext, sendChat, showChatError } from "./chat-store"
import { deleteBotGeneration, rateBotGeneration, type Feedback, type GenerationDto } from "./ipc"
import { followTranscript } from "./stick-to-bottom"
import { botKey } from "./store"

const EXTENSIONS: ReadonlyMap<string, string> = new Map([
  ["image/png", "png"],
  ["image/jpeg", "jpg"],
  ["image/webp", "webp"],
  ["image/gif", "gif"],
])

export function generatePrompt(prompt: string): string {
  return `Generate an image: ${prompt.trim()}`
}

export function regeneratePrompt(generation: GenerationDto): string {
  return `Generate a new take on this image: ${generation.prompt.trim()}`
}

export function imageFileName(generation: GenerationDto): string {
  const stem = generation.prompt
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "")
    .slice(0, 48)
    .replace(/-$/, "")
  return `${stem === "" ? "image" : stem}.${EXTENSIONS.get(generation.image?.mimeType ?? "") ?? "png"}`
}

export function sendImagePrompt(place: PlaceId, bot: number, text: string): Promise<void> {
  followTranscript(botKey(place, bot))
  const outgoing = outgoingFrom(text, [])
  return (queuesNext(place, bot) ? queueChat(place, bot, outgoing, false) : sendChat(place, bot, outgoing)).catch(() => undefined)
}

export async function rateGeneration(place: PlaceId, bot: number, generation: GenerationDto, feedback: Feedback | null): Promise<void> {
  applyGeneration(place, bot, withFeedback(generation, feedback))
  try {
    await rateBotGeneration(place, bot, generation.id, feedback)
  } catch (failure) {
    applyGeneration(place, bot, generation)
    showChatError(place, bot, `Could not save the feedback: ${String(failure)}`)
  }
}

export async function deleteGeneration(place: PlaceId, bot: number, generation: GenerationDto): Promise<void> {
  applyGenerationRemoved(place, bot, generation.id)
  try {
    await deleteBotGeneration(place, bot, generation.id)
  } catch (failure) {
    applyGeneration(place, bot, generation)
    showChatError(place, bot, `Could not delete the image: ${String(failure)}`)
  }
}

export async function downloadGeneration(place: PlaceId, bot: number, generation: GenerationDto): Promise<void> {
  const image = generation.image
  if (image === undefined) return
  const url = await acquireAttachmentUrl(place, bot, image.attachmentId)
  try {
    downloadBlob(imageFileName(generation), await (await fetch(url)).blob())
  } catch (failure) {
    showChatError(place, bot, `Could not download the image: ${String(failure)}`)
  } finally {
    releaseAttachmentUrl(place, bot, image.attachmentId)
  }
}
