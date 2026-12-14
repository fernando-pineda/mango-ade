import { useEffect } from "react"

import { BotAvatar } from "@/bots/bot-avatar"
import type { ListedBot } from "@/bots/ipc"
import { botsStore, refreshBots } from "@/bots/store"

import { designStore } from "./store"

const EMPTY: readonly ListedBot[] = []

export function useAgents(): readonly ListedBot[] {
  const place = designStore.use((state) => state.place)
  const bots = botsStore.use((state) => (place === null ? undefined : state.get(place)?.bots))
  useEffect(() => {
    if (place !== null) void refreshBots(place)
  }, [place])
  return bots ?? EMPTY
}

export function agentOf(agents: readonly ListedBot[], id: number | null): ListedBot | undefined {
  return id === null ? undefined : agents.find((item) => item.bot.id === id)
}

export function useAuthor(): ListedBot | undefined {
  const agents = useAgents()
  const author = designStore.use((state) => state.journey?.authorBotId ?? null)
  return agentOf(agents, author)
}

export function AgentChip({ agent, size = 18 }: { agent: ListedBot; size?: number }) {
  return (
    <span className="ujr-agent" data-agent={agent.bot.id}>
      <BotAvatar avatar={agent.bot.spec.avatar} size={size} still />
      <span className="truncate">{agent.bot.spec.name}</span>
    </span>
  )
}
