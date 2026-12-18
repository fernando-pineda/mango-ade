import { defaultCodec, type Token, type TokenCodec, type TokenInputValue } from "@/components/base/token-input/token-input"

import type { Avatar, PeerBot } from "./ipc"

export const AGENT_MENTION_TYPE = "agent"
export const GROUP_MENTION_TYPE = "group"

export type MentionKind = typeof GROUP_MENTION_TYPE

export type AgentMention = { label: string; target: string; kind?: MentionKind }

export type MentionSegment = string | AgentMention

export type AgentSuggestion = {
  id: string
  label: string
  description?: string
  avatar: Avatar | null
  group?: readonly Avatar[]
}

export type GroupSource = { place: string; id: number; name: string; avatars: readonly Avatar[] }

const MENTION_PATTERN = /\[@((?:\\[\s\S]|[^\\\]])*)\]\((agent|group):((?:\\[\s\S]|[^\\()])*)\)/g

const unescape = (text: string) => text.replace(/\\([\s\S])/g, "$1")

export function mentionTarget(place: string, bot: number): string {
  return `${place}:${String(bot)}`
}

export function parseMentions(text: string): MentionSegment[] {
  const segments: MentionSegment[] = []
  let index = 0
  for (const match of text.matchAll(MENTION_PATTERN)) {
    const label = unescape(match[1] ?? "")
    const target = unescape(match[3] ?? "")
    if (label === "" || target === "") continue
    if (match.index > index) segments.push(text.slice(index, match.index))
    segments.push(match[2] === GROUP_MENTION_TYPE ? { label, target, kind: GROUP_MENTION_TYPE } : { label, target })
    index = match.index + match[0].length
  }
  if (index < text.length) segments.push(text.slice(index))
  return segments
}

export function hasMentions(text: string): boolean {
  return parseMentions(text).some((segment) => typeof segment !== "string")
}

export function mentionLabels(text: string): string {
  return parseMentions(text)
    .map((segment) => (typeof segment === "string" ? segment : `@${segment.label}`))
    .join("")
}

export function mentionToken(mention: AgentMention): Omit<Token, "id"> {
  return { type: mention.kind ?? AGENT_MENTION_TYPE, value: mention.target, label: mention.label }
}

export const agentMentionCodec: TokenCodec = {
  format: (token) => defaultCodec.format(token),
  parse: (text): TokenInputValue =>
    parseMentions(text).map((segment) => (typeof segment === "string" ? segment : mentionToken(segment))),
}

export function agentSuggestions(peers: readonly PeerBot[], self: number, groups: readonly GroupSource[] = []): AgentSuggestion[] {
  const machines = new Set(peers.map((peer) => peer.place)).size
  const agents = peers
    .filter((peer) => !(peer.local && peer.bot === self))
    .map((peer) => ({
      id: mentionTarget(peer.place, peer.bot),
      label: peer.name,
      ...(machines > 1 ? { description: peer.place } : {}),
      avatar: peer.avatar,
    }))
  const groupItems = groups.map((group) => ({
    id: `${GROUP_MENTION_TYPE}:${mentionTarget(group.place, group.id)}`,
    label: group.name,
    description: "Group",
    avatar: null,
    group: group.avatars,
  }))
  return [...agents, ...groupItems]
}

export function suggestionToken(item: AgentSuggestion): Omit<Token, "id"> {
  return item.group === undefined
    ? { type: AGENT_MENTION_TYPE, value: item.id, label: item.label }
    : { type: GROUP_MENTION_TYPE, value: item.id.slice(GROUP_MENTION_TYPE.length + 1), label: item.label }
}

export function groupSuggestions(peers: readonly PeerBot[], members: readonly number[]): AgentSuggestion[] {
  return members.flatMap((bot) => {
    const peer = peers.find((candidate) => candidate.local && candidate.bot === bot)
    return peer === undefined ? [] : [{ id: mentionTarget(peer.place, peer.bot), label: peer.name, avatar: peer.avatar }]
  })
}

export function mentionAvatar(peers: readonly PeerBot[] | undefined, target: string): Avatar | null {
  const wanted = target.toLowerCase()
  return peers?.find((peer) => mentionTarget(peer.place, peer.bot).toLowerCase() === wanted)?.avatar ?? null
}
