import { chatsStore, queueChat, queuesNext, sendChat } from "@/bots/chat-store"
import type { MediaInput, Outgoing } from "@/bots/ipc"
import { botKey } from "@/bots/store"
import type { PlaceId } from "@/lib/ipc"

import * as ipc from "./ipc"
import { applyComment, designStore, frameTitle, notify, reportError, update } from "./store"
import { allNodes, screenOf, variantFor } from "./view"
import type { DesignComment, Journey, NewComment, Theme } from "./types"

const MAX_IMAGES = 8
const EXTENSIONS: Readonly<Record<string, string>> = { "image/png": "png", "image/jpeg": "jpg", "image/webp": "webp" }

export type FrameShot = { nodeId: string; title: string; theme: Theme; missing: boolean; assetId: string; mime: string }

export function frameShots(journey: Journey, nodeIds: readonly string[], theme: Theme): FrameShot[] {
  const nodes = allNodes(journey)
  return nodeIds.flatMap((id) => {
    const node = nodes.find((item) => item.id === id)
    const screen = node === undefined ? undefined : screenOf(journey, node)
    const shown = screen === undefined ? null : variantFor(screen, theme)
    return node === undefined || shown === null ? [] : [{ nodeId: id, title: node.title, theme: shown.theme, missing: shown.missing, assetId: shown.variant.assetId, mime: shown.variant.mime }]
  })
}

function percent(value: number): string {
  return `${String(Math.round(value))}%`
}

function attachable(shots: readonly FrameShot[]): FrameShot[] {
  return shots.filter((shot, index) => shots.findIndex((other) => other.assetId === shot.assetId) === index).slice(0, MAX_IMAGES)
}

export function unattached(shots: readonly FrameShot[]): string[] {
  const kept = new Set(attachable(shots).map((shot) => shot.assetId))
  return shots.filter((shot) => !kept.has(shot.assetId)).map((shot) => shot.nodeId)
}

export function agentMessage(journey: Journey, comment: DesignComment, theme: Theme, missing: readonly string[] = []): string {
  const frames = comment.targetNodeIds.map((id) => `- "${frameTitle(journey, id)}" (node ${id})`)
  const lines = [`Mango Design review comment #${String(comment.number)} on journey "${journey.title}" (journey ${String(journey.id)}, comment ${String(comment.id)}).`]
  if (comment.pin !== null) {
    lines.push(`Frame: "${frameTitle(journey, comment.pin.nodeId)}" (node ${comment.pin.nodeId}), pin at x ${percent(comment.pin.xPct)}, y ${percent(comment.pin.yPct)} of the screenshot, ${comment.pin.theme} theme.`)
  } else {
    lines.push(`Frames (${String(frames.length)}, ${theme} theme):`, ...frames)
  }
  lines.push("", comment.body, "")
  if (missing.length > 0) lines.push(`Screenshots are attached for the first ${String(MAX_IMAGES)} captures only; ${String(missing.length)} more frames have none: ${missing.join(", ")}.`, "")
  lines.push(
    `The attached screenshots show the frames as the owner saw them. Change the real UI, re-capture the changed screens, publish them with design_update_journey {"journey": ${String(journey.id)}} and then resolve it with design_resolve_comment {"journey": ${String(journey.id)}, "comment": ${String(comment.id)}} (or reply with design_reply_comment if something is unclear).`,
  )
  return lines.join("\n")
}

export async function frameImages(place: PlaceId, journey: Journey, shots: readonly FrameShot[]): Promise<MediaInput[]> {
  return Promise.all(
    attachable(shots).map(async (shot) => {
      const data = await ipc.getAsset(place, journey.id, shot.assetId)
      return { mimeType: data.asset.mime, name: `${shot.nodeId}-${shot.theme}.${EXTENSIONS[data.asset.mime] ?? "png"}`, dataBase64: data.bytes }
    }),
  )
}

function accepted(place: PlaceId, bot: number, turn: Promise<void>): Promise<void> {
  const key = botKey(place, bot)
  return new Promise((resolve, reject) => {
    const stop = chatsStore.subscribe(() => {
      if (chatsStore.get().get(key)?.status === "streaming") resolve()
    })
    void turn.then(resolve, reject).finally(stop)
  })
}

export async function sendToAgent(place: PlaceId, bot: number, outgoing: Outgoing): Promise<void> {
  if (queuesNext(place, bot)) return queueChat(place, bot, outgoing, false)
  return accepted(place, bot, sendChat(place, bot, outgoing))
}

async function deliver(place: PlaceId, journey: Journey, comment: DesignComment, theme: Theme, bot: number, agentName: string | null) {
  const shots = frameShots(journey, comment.targetNodeIds, theme)
  const images = await frameImages(place, journey, shots)
  await sendToAgent(place, bot, { text: agentMessage(journey, comment, theme, unattached(shots)), images, videos: [], files: [] })
  applyComment(await ipc.markDelivered(place, journey.id, comment.id))
  notify(`Sent to ${agentName ?? "the agent"}`)
}

export async function resendComment(comment: DesignComment, theme: Theme, bot: number, agentName: string | null): Promise<void> {
  const { place, journey } = designStore.get()
  if (place === null || journey === null) return
  update(() => ({ busy: true }))
  try {
    await deliver(place, journey, comment, comment.pin?.theme ?? theme, bot, agentName)
  } catch (error) {
    reportError(error)
  } finally {
    update(() => ({ busy: false }))
  }
}

export async function submitComment(input: NewComment, theme: Theme, bot: number | null, agentName: string | null): Promise<DesignComment | null> {
  const { place, journey } = designStore.get()
  if (place === null || journey === null) return null
  update(() => ({ busy: true }))
  try {
    let current = journey
    if (bot !== null && journey.authorBotId !== bot) {
      current = await ipc.updateJourney(place, journey.id, { authorBotId: bot })
      update(() => ({ journey: current }))
    }
    const comment = await ipc.addComment(place, journey.id, input)
    applyComment(comment)
    update(() => ({ draft: null, selection: input.pin === null ? [] : designStore.get().selection }))
    if (bot === null) {
      notify("Comment saved. Pick an agent to send it to.")
      return comment
    }
    await deliver(place, current, comment, theme, bot, agentName)
    return comment
  } catch (error) {
    reportError(error)
    return null
  } finally {
    update(() => ({ busy: false }))
  }
}
