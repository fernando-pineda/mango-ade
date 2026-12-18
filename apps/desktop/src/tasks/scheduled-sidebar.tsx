import { RiGroupLine } from "@remixicon/react"

import { BotAvatar } from "@/bots/bot-avatar"
import { cx } from "@/utils/cx"

import type { AgentFilter, BotKey, PlacedAgent } from "./placed"
import { PlaceTag } from "./place-tag"
import { scheduledFilterStore } from "./scheduled"

function FilterRow({
  selected,
  label,
  count,
  icon,
  filter,
  placeLabel,
  onPick,
}: {
  selected: boolean
  label: string
  placeLabel?: string
  count: number
  icon: React.ReactNode
  filter: AgentFilter
  onPick?: () => void
}) {
  return (
    <button
      aria-pressed={selected}
      className={cx(
        "flex h-8 w-full min-w-0 items-center gap-2 rounded-xl px-2 text-start text-body-2-regular transition-colors",
        selected ? "bg-background-tertiary-default text-text-primary" : "text-text-secondary hover:bg-background-secondary-hover hover:text-text-primary",
      )}
      data-scheduled-filter={filter}
      type="button"
      onClick={() => {
        scheduledFilterStore.set(filter)
        onPick?.()
      }}
    >
      {icon}
      <span className="min-w-0 flex-1 truncate">{label}</span>
      {placeLabel === undefined ? null : <PlaceTag label={placeLabel} />}
      <span className="shrink-0 text-caption-1-regular text-text-tertiary tabular-nums">{count}</span>
    </button>
  )
}

export function ScheduledSidebar({
  agents,
  counts,
  total,
  agent,
  onPick,
}: {
  agents: readonly PlacedAgent[]
  counts: ReadonlyMap<BotKey, number>
  total: number
  agent: AgentFilter
  onPick?: () => void
}) {
  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-y-auto px-[7px] pb-2" data-scheduled-sidebar="">
      <div className="flex flex-col gap-0.5" role="group" aria-label="Filter by agent">
        <p className="px-2 pb-1 text-caption-1-medium text-text-secondary">Agents</p>
        <FilterRow
          count={total}
          filter="all"
          icon={<RiGroupLine aria-hidden className="size-5 shrink-0 p-0.5 text-foreground-icon-secondary" />}
          label="All agents"
          selected={agent === "all"}
          onPick={onPick}
        />
        {agents.map((entry) => (
          <FilterRow
            key={entry.key}
            count={counts.get(entry.key) ?? 0}
            filter={entry.key}
            icon={<BotAvatar avatar={entry.listed.bot.spec.avatar} size={20} still />}
            label={entry.listed.bot.spec.name}
            placeLabel={entry.placeLabel}
            selected={agent === entry.key}
            onPick={onPick}
          />
        ))}
      </div>
    </div>
  )
}
