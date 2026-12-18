import { RiAddLine, RiDeleteBinLine, RiPencilLine, RiPlayLine } from "@remixicon/react"
import { useState } from "react"

import { BotAvatar } from "@/bots/bot-avatar"
import {
  botDeleteTask,
  botRunTask,
  botUpdateTask,
  formatRunTimestamp,
  formatSchedule,
  isPending,
  taskSpec,
  type ScheduledTask,
} from "@/bots/scheduled-tasks"
import { TaskForm, TaskStatus } from "@/bots/tasks-dialog"
import { Button } from "@/components/base/buttons/button"
import { Select, SelectItem } from "@/components/base/select/select"
import { Switch } from "@/components/base/switch/switch"
import { cx } from "@/utils/cx"

import { scheduledOwner, sortScheduled, type AgentFilter, type BotKey, type PlacedAgent, type PlacedScheduled } from "./placed"
import { PlaceTag } from "./place-tag"
import { dropScheduled, replaceScheduled } from "./scheduled"

type Editing = { kind: "none" } | { kind: "new"; agent: BotKey | null } | { kind: "edit"; entry: PlacedScheduled }

export function scheduleLine(task: ScheduledTask): string {
  const when = task.nextRunMs === null ? `Last ${formatRunTimestamp(task.lastRunMs)}` : `Next ${formatRunTimestamp(task.nextRunMs)}`
  return `${formatSchedule(task.schedule)} · ${when}`
}

export function ScheduledTaskRow({
  entry,
  owner,
  busy,
  compact = false,
  onToggle,
  onRun,
  onEdit,
  onDelete,
}: {
  entry: PlacedScheduled
  owner: PlacedAgent | null
  busy: boolean
  compact?: boolean
  onToggle: (enabled: boolean) => void
  onRun: () => void
  onEdit: () => void
  onDelete: () => void
}) {
  const { task } = entry
  return (
    <li
      className={cx(
        "flex gap-3 rounded-2xl border border-separator-border bg-background-full p-3",
        compact ? "flex-col" : "items-center",
      )}
      data-scheduled-task={task.id}
    >
      <div className="flex min-w-0 flex-1 items-center gap-3">
        {owner === null ? null : <BotAvatar avatar={owner.listed.bot.spec.avatar} size={28} still />}
        <div className="flex min-w-0 flex-1 flex-col gap-0.5">
          <div className="flex min-w-0 items-center gap-2">
            <span className="min-w-0 flex-1 truncate text-body-2-medium text-text-primary">{task.name}</span>
            <PlaceTag label={entry.placeLabel} />
          </div>
          <span className="truncate text-caption-1-regular text-text-secondary">
            {owner?.listed.bot.spec.name ?? "Agent"} · {scheduleLine(task)}
          </span>
        </div>
        <TaskStatus status={task.lastStatus} />
      </div>
      <div className="flex shrink-0 items-center justify-end gap-1">
        <Switch
          aria-label={`Enable ${task.name}`}
          isDisabled={busy}
          isSelected={task.enabled}
          size="sm"
          onChange={onToggle}
        />
        <Button disabled={busy || isPending(task)} leadingIcon={RiPlayLine} size="xs" variant="secondary" onClick={onRun}>
          Run now
        </Button>
        <Button aria-label={`Edit ${task.name}`} disabled={busy} iconOnly leadingIcon={RiPencilLine} size="xs" variant="quiet" onClick={onEdit} />
        <Button
          aria-label={`Delete ${task.name}`}
          className="text-text-secondary hover:text-text-destructive"
          disabled={busy}
          iconOnly
          leadingIcon={RiDeleteBinLine}
          size="xs"
          variant="quiet"
          onClick={onDelete}
        />
      </div>
    </li>
  )
}

export function ScheduledTasksPanel({
  agents,
  tasks,
  error,
  filter = "all",
  compact = false,
}: {
  agents: readonly PlacedAgent[]
  tasks: readonly PlacedScheduled[]
  error: string | null
  filter?: AgentFilter
  compact?: boolean
}) {
  const [editing, setEditing] = useState<Editing>({ kind: "none" })
  const [busy, setBusy] = useState<ReadonlySet<string>>(() => new Set())
  const [actionError, setActionError] = useState<string | null>(null)
  const sorted = sortScheduled(tasks, agents)

  const act = <T,>({ key, task }: PlacedScheduled, verb: string, work: Promise<T>, done: (result: T) => void) => {
    setBusy((previous) => new Set(previous).add(key))
    setActionError(null)
    const release = () => {
      setBusy((previous) => {
        const next = new Set(previous)
        next.delete(key)
        return next
      })
    }
    work.then(
      (result) => {
        release()
        done(result)
      },
      (failure: unknown) => {
        release()
        setActionError(`Failed to ${verb} ${task.name}: ${String(failure)}`)
      },
    )
  }

  const closeForm = () => {
    setEditing({ kind: "none" })
  }
  const formAgent = editing.kind === "new" ? (agents.find((agent) => agent.key === editing.agent) ?? null) : null
  const form =
    editing.kind === "edit"
      ? { key: editing.entry.key, place: editing.entry.place, botId: editing.entry.task.botId }
      : formAgent === null
        ? null
        : { key: `new-${formAgent.key}`, place: formAgent.place, botId: formAgent.listed.bot.id }

  return (
    <section aria-label="Scheduled tasks" className="flex min-h-0 flex-col gap-3" data-scheduled-panel="">
      <div className="flex items-center gap-2">
        <h2 className="text-body-medium text-text-primary">Scheduled tasks</h2>
        <span className="text-caption-1-regular text-text-tertiary tabular-nums">{tasks.length}</span>
        {editing.kind === "none" ? (
          <Button
            className="ms-auto"
            disabled={agents.length === 0}
            leadingIcon={RiAddLine}
            size="xs"
            variant="secondary"
            onClick={() => {
              setEditing({ kind: "new", agent: filter === "all" ? (agents[0]?.key ?? null) : filter })
            }}
          >
            New scheduled task
          </Button>
        ) : null}
      </div>
      {error !== null || actionError !== null ? (
        <p className="rounded-xl bg-notification-error-background px-3 py-2 text-body-2-regular text-notification-error-foreground" role="alert">
          {actionError ?? error}
        </p>
      ) : null}
      {editing.kind === "none" ? null : (
        <div className="flex flex-col gap-2" data-scheduled-form="">
          {editing.kind === "new" ? (
            <Select
              label="Agent"
              size="sm"
              value={editing.agent}
              onChange={(next) => {
                if (typeof next === "string") setEditing({ kind: "new", agent: next })
              }}
            >
              {agents.map((agent) => (
                <SelectItem key={agent.key} id={agent.key} textValue={`${agent.listed.bot.spec.name} ${agent.placeLabel}`}>
                  <span className="flex min-w-0 items-center gap-2">
                    <BotAvatar avatar={agent.listed.bot.spec.avatar} size={18} still />
                    <span className="min-w-0 flex-1 truncate">{agent.listed.bot.spec.name}</span>
                    <PlaceTag label={agent.placeLabel} />
                  </span>
                </SelectItem>
              ))}
            </Select>
          ) : null}
          {form === null ? null : (
            <TaskForm
              key={form.key}
              botId={form.botId}
              place={form.place}
              task={editing.kind === "edit" ? editing.entry.task : undefined}
              onCancel={closeForm}
              onSaved={(saved) => {
                replaceScheduled(form.place, saved)
                closeForm()
              }}
            />
          )}
        </div>
      )}
      {sorted.length === 0 ? (
        <p className="rounded-2xl border border-dashed border-separator-border px-3 py-6 text-center text-body-2-regular text-text-secondary">
          {agents.length === 0 ? "Create an agent to schedule prompts." : "No scheduled tasks yet. Agents run a scheduled prompt on a cron, an interval or on demand."}
        </p>
      ) : (
        <ul className={cx("grid gap-2", compact ? "grid-cols-1" : "grid-cols-1 xl:grid-cols-2")}>
          {sorted.map((entry) => {
            const { place, task } = entry
            return (
              <ScheduledTaskRow
                key={entry.key}
                busy={busy.has(entry.key)}
                compact={compact}
                entry={entry}
                owner={scheduledOwner(entry, agents)}
                onDelete={() => {
                  act(entry, "delete", botDeleteTask(place, task.botId, task.id), () => {
                    dropScheduled(place, task.id)
                  })
                }}
                onEdit={() => {
                  setEditing({ kind: "edit", entry })
                }}
                onRun={() => {
                  act(entry, "run", botRunTask(place, task.botId, task.id), (updated) => {
                    replaceScheduled(place, updated)
                  })
                }}
                onToggle={(enabled) => {
                  act(entry, "update", botUpdateTask(place, task.botId, task.id, { ...taskSpec(task), enabled }), (updated) => {
                    replaceScheduled(place, updated)
                  })
                }}
              />
            )
          })}
        </ul>
      )}
    </section>
  )
}
