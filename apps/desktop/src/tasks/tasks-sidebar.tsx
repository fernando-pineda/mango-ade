import { RiGroupLine, RiTimerLine } from "@remixicon/react"

import { BotAvatar } from "@/bots/bot-avatar"
import { cx } from "@/utils/cx"

import { scheduledOwner, sortScheduled, type AgentFilter, type BotKey, type PlacedAgent, type PlacedScheduled } from "./board"
import { PlaceTag } from "./place-tag"
import { scheduleLine } from "./scheduled-tasks-panel"
import { taskFilterStore } from "./store"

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
      data-task-filter={filter}
      type="button"
      onClick={() => {
        taskFilterStore.set({ ...taskFilterStore.get(), agent: filter })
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

export function TasksSidebar({
  agents,
  counts,
  agent,
  scheduled,
  onPick,
  onShowScheduled,
}: {
  agents: readonly PlacedAgent[]
  counts: ReadonlyMap<BotKey | null, number>
  agent: AgentFilter
  scheduled: readonly PlacedScheduled[]
  onPick?: () => void
  onShowScheduled: () => void
}) {
  const total = [...counts.values()].reduce((sum, count) => sum + count, 0)
  return (
    <div className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto px-[7px] pb-2" data-tasks-sidebar="">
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
        {(counts.get(null) ?? 0) > 0 ? (
          <FilterRow
            count={counts.get(null) ?? 0}
            filter="unassigned"
            icon={<span className="size-5 shrink-0 rounded-full border border-dashed border-foreground-icon-tertiary" />}
            label="No agent"
            selected={agent === "unassigned"}
            onPick={onPick}
          />
        ) : null}
      </div>
      <div className="flex flex-col gap-0.5" data-scheduled-summary="">
        <button
          className="flex h-8 items-center gap-1.5 rounded-xl px-2 text-start text-caption-1-medium text-text-secondary transition-colors hover:text-text-primary"
          type="button"
          onClick={onShowScheduled}
        >
          <RiTimerLine aria-hidden className="size-4 text-foreground-icon-secondary" />
          <span className="flex-1">Scheduled tasks</span>
          <span className="text-text-tertiary tabular-nums">{scheduled.length}</span>
        </button>
        {scheduled.length === 0 ? (
          <p className="px-2 text-caption-1-regular text-text-tertiary">No scheduled tasks.</p>
        ) : (
          sortScheduled(scheduled, agents).map((entry) => {
            const { task } = entry
            const owner = scheduledOwner(entry, agents)
            return (
              <button
                key={entry.key}
                className="flex min-h-10 w-full min-w-0 items-center gap-2 rounded-xl px-2 py-1 text-start transition-colors hover:bg-background-secondary-hover"
                data-scheduled-summary-task={task.id}
                type="button"
                onClick={onShowScheduled}
              >
                {owner === null ? null : <BotAvatar avatar={owner.listed.bot.spec.avatar} size={18} still />}
                <span className="flex min-w-0 flex-1 flex-col">
                  <span className={cx("truncate text-body-2-regular", task.enabled ? "text-text-primary" : "text-text-tertiary")}>
                    {task.name}
                  </span>
                  <span className="truncate text-caption-2-regular text-text-tertiary">{scheduleLine(task)}</span>
                </span>
                <PlaceTag label={entry.placeLabel} />
              </button>
            )
          })
        )}
      </div>
    </div>
  )
}
