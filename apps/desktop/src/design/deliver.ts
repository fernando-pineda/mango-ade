import { chatsStore, steerChat, steersNext, sendChat } from "@/bots/chat-store"
import { MAX_IMAGES, reviewMessageText, type ReviewComment } from "@/bots/design-review-message"
import type { MediaInput, Outgoing } from "@/bots/ipc"
import { botKey } from "@/bots/store"
import type { PlaceId } from "@/lib/ipc"

import * as ipc from "./ipc"
import { applyComment, designStore, frameTitle, notify, reportError, update } from "./store"
import { allNodes, screenOf, variantFor } from "./view"
import type { DesignComment, Journey, NewComment, Theme } from "./types"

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

function extension(shot: FrameShot): string {
  return EXTENSIONS[shot.mime] ?? "png"
}

function fileOf(shot: FrameShot): string {
  return `${shot.nodeId}-${shot.theme}.${extension(shot)}`
}

function commentTheme(comment: DesignComment, theme: Theme): Theme {
  return comment.pin?.theme ?? comment.theme ?? theme
}

function reviewComment(journey: Journey, comment: DesignComment, theme: Theme): ReviewComment {
  const pin = comment.pin
  return {
    number: comment.number,
    id: comment.id,
    theme: commentTheme(comment, theme),
    frames: comment.targetNodeIds.map((nodeId) => ({ nodeId, title: frameTitle(journey, nodeId) })),
    pin: pin === null ? null : { nodeId: pin.nodeId, title: frameTitle(journey, pin.nodeId), xPct: pin.xPct, yPct: pin.yPct },
    body: comment.body,
  }
}

export type Review = { text: string; shots: FrameShot[] }

export function buildReview(journey: Journey, comments: readonly DesignComment[], theme: Theme): Review {
  const groups = new Map<string, { shot: FrameShot; comments: number[] }>()
  for (const comment of comments) {
    for (const shot of frameShots(journey, comment.targetNodeIds, commentTheme(comment, theme))) {
      const group = groups.get(shot.assetId) ?? { shot, comments: [] }
      if (!group.comments.includes(comment.number)) group.comments.push(comment.number)
      groups.set(shot.assetId, group)
    }
  }
  const ordered = [...groups.values()]
  const kept = ordered.slice(0, MAX_IMAGES)
  const label = ({ shot, comments: numbers }: { shot: FrameShot; comments: number[] }) => ({ nodeId: shot.nodeId, title: shot.title, theme: shot.theme, comments: numbers })
  const text = reviewMessageText({
    journey: { id: journey.id, title: journey.title },
    comments: comments.map((comment) => reviewComment(journey, comment, theme)),
    attached: kept.map((group) => ({ ...label(group), file: fileOf(group.shot) })),
    notAttached: ordered.slice(MAX_IMAGES).map(label),
  })
  return { text, shots: kept.map((group) => group.shot) }
}

export async function frameImages(place: PlaceId, journey: Journey, shots: readonly FrameShot[]): Promise<MediaInput[]> {
  return Promise.all(
    shots.map(async (shot) => {
      const data = await ipc.getAsset(place, journey.id, shot.assetId)
      return { mimeType: data.asset.mime, name: fileOf(shot), dataBase64: data.bytes }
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
  if (steersNext(place, bot)) return steerChat(place, bot, outgoing)
  return accepted(place, bot, sendChat(place, bot, outgoing))
}

export function pendingUpdates(comments: readonly DesignComment[]): DesignComment[] {
  return comments.filter((comment) => comment.status === "open" && comment.author === "owner" && comment.deliveredAtMs === null).sort((a, b) => a.number - b.number)
}

async function deliver(place: PlaceId, journey: Journey, comments: readonly DesignComment[], theme: Theme, bot: number, agentName: string | null) {
  const { text, shots } = buildReview(journey, comments, theme)
  const images = await frameImages(place, journey, shots)
  await sendToAgent(place, bot, { text, images, videos: [], files: [] })
  await Promise.all(comments.map(async (comment) => { applyComment(await ipc.markDelivered(place, journey.id, comment.id)) }))
  notify(comments.length === 1 ? `Sent to ${agentName ?? "the agent"}` : `Sent ${String(comments.length)} updates to ${agentName ?? "the agent"}`)
}

export async function sendUpdates(comments: readonly DesignComment[], theme: Theme, bot: number | null, agentName: string | null): Promise<void> {
  const { place, journey } = designStore.get()
  if (place === null || journey === null || comments.length === 0) return
  if (bot === null) {
    reportError(new Error("Pick an agent in a comment before sending updates."))
    return
  }
  update(() => ({ busy: true }))
  try {
    await deliver(place, journey, comments, theme, bot, agentName)
  } catch (error) {
    reportError(error)
  } finally {
    update(() => ({ busy: false }))
  }
}

export async function submitComment(input: NewComment, bot: number | null): Promise<DesignComment | null> {
  const { place, journey } = designStore.get()
  if (place === null || journey === null) return null
  update(() => ({ busy: true }))
  try {
    if (bot !== null && journey.authorBotId !== bot) {
      const current = await ipc.updateJourney(place, journey.id, { authorBotId: bot })
      update(() => ({ journey: current }))
    }
    const comment = await ipc.addComment(place, journey.id, input)
    applyComment(comment)
    update(() => ({ draft: null, selection: input.pin === null ? [] : designStore.get().selection }))
    notify(bot === null ? "Comment saved. Pick an agent, then send updates." : "Comment saved. Send updates to share it.")
    return comment
  } catch (error) {
    reportError(error)
    return null
  } finally {
    update(() => ({ busy: false }))
  }
}

export function resendComment(comment: DesignComment, theme: Theme, bot: number, agentName: string | null): Promise<void> {
  return sendUpdates([comment], theme, bot, agentName)
}
