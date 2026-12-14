import { RiDeleteBinLine, RiRouteLine } from "@remixicon/react"
import { useState } from "react"

import { BotAvatar } from "@/bots/bot-avatar"
import { cx } from "@/utils/cx"

import { agentOf, useAgents } from "./agent"
import { useDesignPlace } from "./session"
import { designStore, openJourney, removeJourney } from "./store"

function ago(ms: number): string {
  const minutes = Math.round((Date.now() - ms) / 60000)
  if (minutes < 1) return "now"
  if (minutes < 60) return `${String(minutes)}m`
  const hours = Math.round(minutes / 60)
  return hours < 24 ? `${String(hours)}h` : `${String(Math.round(hours / 24))}d`
}

export function DesignJourneyList({ mobile = false, onOpen }: { mobile?: boolean; onOpen?: () => void }) {
  useDesignPlace(mobile)
  const journeys = designStore.use((state) => state.journeys)
  const active = designStore.use((state) => state.journey?.id ?? null)
  const place = designStore.use((state) => state.place)
  const agents = useAgents()
  const [confirming, setConfirming] = useState<number | null>(null)
  return (
    <div className="flex min-h-0 flex-1 flex-col" data-design-journeys="">
      <div className="flex h-10 shrink-0 items-center px-3">
        <span className="text-body-medium text-text-primary">Journeys</span>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto px-[7px] pb-2">
        {place === null ? <p className="px-2 text-caption-1-regular text-text-tertiary">Connect a machine to see its journeys.</p> : null}
        {journeys?.length === 0 ? <p className="px-2 text-caption-1-regular text-text-tertiary">No journeys yet. Agents publish them when they show you UI they built.</p> : null}
        {(journeys ?? []).map((journey) => {
          const author = agentOf(agents, journey.authorBotId)
          return (
            <div
              key={journey.id}
              className={cx(
                "group flex min-h-11 w-full items-center gap-2 rounded-xl px-2 py-1.5",
                journey.id === active ? "bg-background-tertiary-default text-text-primary" : "text-text-secondary hover:bg-background-tertiary-default/60 hover:text-text-primary",
              )}
              data-sidebar-journey={journey.id}
            >
              <button
                className="flex min-w-0 flex-1 cursor-pointer items-center gap-2 text-start outline-none focus-visible:ring-2 focus-visible:ring-border-focus-ring"
                type="button"
                onClick={() => {
                  void openJourney(journey.id)
                  onOpen?.()
                }}
              >
                {author === undefined ? <RiRouteLine aria-hidden className="shrink-0 text-foreground-icon-secondary" size={16} /> : <BotAvatar avatar={author.bot.spec.avatar} className="shrink-0" size={18} still />}
                <span className="flex min-w-0 flex-1 flex-col">
                  <span className="truncate text-body-medium">{journey.title}</span>
                  <span className="truncate text-caption-2-regular text-text-tertiary tabular-nums">
                    {author === undefined ? "" : `${author.bot.spec.name} · `}
                    {journey.screenCount} {journey.screenCount === 1 ? "screen" : "screens"} · {ago(journey.updatedAtMs)}
                  </span>
                </span>
                {journey.openComments > 0 ? (
                  <span aria-label={`${String(journey.openComments)} open comments`} className="shrink-0 rounded-full bg-background-quaternary-default px-1.5 text-caption-2-semibold text-text-primary tabular-nums">
                    {journey.openComments}
                  </span>
                ) : null}
              </button>
              {confirming === journey.id ? (
                <button
                  className="shrink-0 cursor-pointer rounded-lg px-2 py-1 text-caption-1-semibold text-text-error-primary hover:bg-background-tertiary-default"
                  data-confirm-delete={journey.id}
                  type="button"
                  onBlur={() => {
                    setConfirming(null)
                  }}
                  onClick={() => {
                    setConfirming(null)
                    void removeJourney(journey.id)
                  }}
                >
                  Delete
                </button>
              ) : (
                <button
                  aria-label={`Delete ${journey.title}`}
                  className={cx("flex size-7 shrink-0 cursor-pointer items-center justify-center rounded-lg text-foreground-icon-secondary hover:bg-background-tertiary-default", mobile ? "" : "opacity-0 group-hover:opacity-100 focus-visible:opacity-100")}
                  data-delete-journey={journey.id}
                  type="button"
                  onClick={() => {
                    setConfirming(journey.id)
                  }}
                >
                  <RiDeleteBinLine aria-hidden size={14} />
                </button>
              )}
            </div>
          )
        })}
      </div>
    </div>
  )
}

export default function DesignSidebar() {
  return <DesignJourneyList />
}
