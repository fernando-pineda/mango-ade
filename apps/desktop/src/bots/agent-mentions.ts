import { defaultCodec, type Token, type TokenCodec, type TokenInputValue } from "@/components/base/token-input/token-input"

import type { Avatar, PeerBot } from "./ipc"

export const AGENT_MENTION_TYPE = "agent"

export type AgentMention = { label: string; target: string }

export type MentionSegment = string | AgentMention

export type AgentSuggestion = {
  id: string
  label: string
  description?: string
  avatar: Avatar | null
}

const MENTION_PATTERN = /\[@((?:\\[\s\S]|[^\\\]])*)\]\(agent:((?:\\[\s\S]|[^\\()])*)\)/g

const unescape = (text: string) => text.replace(/\\([\s\S])/g, "$1")

export function mentionTarget(place: string, bot: number): string {
  return `${place}:${String(bot)}`
}

export function parseMentions(text: string): MentionSegment[] {
  const segments: MentionSegment[] = []
  let index = 0
  for (const match of text.matchAll(MENTION_PATTERN)) {
    const label = unescape(match[1] ?? "")
    const target = unescape(match[2] ?? "")
    if (label === "" || target === "") continue
    if (match.index > index) segments.push(text.slice(index, match.index))
    segments.push({ label, target })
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
  return { type: AGENT_MENTION_TYPE, value: mention.target, label: mention.label }
}

export const agentMentionCodec: TokenCodec = {
  format: (token) => defaultCodec.format(token),
  parse: (text): TokenInputValue =>
    parseMentions(text).map((segment) => (typeof segment === "string" ? segment : mentionToken(segment))),
}

export function agentSuggestions(peers: readonly PeerBot[], self: number): AgentSuggestion[] {
  const machines = new Set(peers.map((peer) => peer.place)).size
  return peers
    .filter((peer) => !(peer.local && peer.bot === self))
    .map((peer) => ({
      id: mentionTarget(peer.place, peer.bot),
      label: peer.name,
      ...(machines > 1 ? { description: peer.place } : {}),
      avatar: peer.avatar,
    }))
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
