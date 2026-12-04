import { invoke } from "@tauri-apps/api/core"
import * as v from "valibot"

import type { PlaceId } from "@/lib/ipc"

const scheduleSchema = v.variant("kind", [
  v.object({ kind: v.literal("manual") }),
  v.object({ kind: v.literal("every"), secs: v.number() }),
  v.object({ kind: v.literal("cron"), expression: v.string() }),
])

const taskRunStatusSchema = v.picklist(["idle", "queued", "running", "succeeded", "failed", "skipped"])

const scheduledTaskSchema = v.object({
  id: v.number(),
  botId: v.number(),
  name: v.string(),
  prompt: v.string(),
  schedule: scheduleSchema,
  enabled: v.boolean(),
  lastRunMs: v.nullable(v.number()),
  nextRunMs: v.nullable(v.number()),
  lastStatus: taskRunStatusSchema,
  lastOutput: v.nullable(v.string()),
})

export type Schedule = v.InferOutput<typeof scheduleSchema>
export type TaskRunStatus = v.InferOutput<typeof taskRunStatusSchema>
export type ScheduledTask = v.InferOutput<typeof scheduledTaskSchema>
export type ScheduledTaskSpec = Pick<ScheduledTask, "name" | "prompt" | "schedule" | "enabled">

export const CUSTOM_CRON = "cron"

export const SCHEDULE_CHOICES = [
  { value: "manual", label: "Manual only" },
  { value: "every:900", label: "Every 15 min" },
  { value: "every:3600", label: "Hourly" },
  { value: "every:21600", label: "Every 6 hours" },
  { value: "every:86400", label: "Every 24 hours" },
  { value: CUSTOM_CRON, label: "Custom cron" },
] as const

export function scheduleChoice(schedule: Schedule): string {
  switch (schedule.kind) {
    case "manual":
      return "manual"
    case "every":
      return `every:${String(schedule.secs)}`
    case "cron":
      return CUSTOM_CRON
  }
}

export function scheduleFromChoice(choice: string, expression: string): Schedule {
  if (choice === CUSTOM_CRON) return { kind: "cron", expression: expression.trim() }
  if (choice.startsWith("every:")) return { kind: "every", secs: Number(choice.slice("every:".length)) }
  return { kind: "manual" }
}

export function isPending(task: ScheduledTask): boolean {
  return task.lastStatus === "queued" || task.lastStatus === "running"
}

export function taskSpec(task: ScheduledTask): ScheduledTaskSpec {
  return { name: task.name, prompt: task.prompt, schedule: task.schedule, enabled: task.enabled }
}

function formatInterval(seconds: number): string {
  if (seconds % 86400 === 0) {
    const days = seconds / 86400
    return days === 1 ? "Daily" : `Every ${String(days)} d`
  }
  if (seconds % 3600 === 0) {
    const hours = seconds / 3600
    return hours === 1 ? "Hourly" : `Every ${String(hours)} h`
  }
  if (seconds % 60 === 0) {
    return `Every ${String(seconds / 60)} min`
  }
  return `Every ${String(seconds)} s`
}

export function formatSchedule(schedule: Schedule): string {
  switch (schedule.kind) {
    case "manual":
      return "Manual"
    case "every":
      return formatInterval(schedule.secs)
    case "cron":
      return `Cron ${schedule.expression}`
  }
}

export function formatRunTimestamp(ms: number | null): string {
  if (ms === null) return "Never"
  return new Date(ms).toLocaleString(undefined, {
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  })
}

export async function botTasks(place: PlaceId, bot: number): Promise<ScheduledTask[]> {
  return v.parse(v.array(scheduledTaskSchema), await invoke("bot_tasks", { place, bot }))
}

export async function botCreateTask(place: PlaceId, bot: number, spec: ScheduledTaskSpec): Promise<ScheduledTask> {
  return v.parse(scheduledTaskSchema, await invoke("bot_create_task", { place, bot, spec }))
}

export async function botUpdateTask(
  place: PlaceId,
  bot: number,
  task: number,
  spec: ScheduledTaskSpec,
): Promise<ScheduledTask> {
  return v.parse(scheduledTaskSchema, await invoke("bot_update_task", { place, bot, task, spec }))
}

export async function botDeleteTask(place: PlaceId, bot: number, task: number): Promise<void> {
  await invoke("bot_delete_task", { place, bot, task })
}

export async function botRunTask(place: PlaceId, bot: number, task: number): Promise<ScheduledTask> {
  return v.parse(scheduledTaskSchema, await invoke("bot_run_task", { place, bot, task }))
}
