import { invoke } from "@tauri-apps/api/core"
import * as v from "valibot"

import type { PlaceId } from "@/lib/ipc"

export const TASK_STATUSES = ["backlog", "in_progress", "review", "done"] as const
export const TASK_PRIORITIES = ["low", "medium", "high"] as const

const statusSchema = v.picklist(TASK_STATUSES)
const prioritySchema = v.picklist(TASK_PRIORITIES)

const workTaskSchema = v.object({
  id: v.number(),
  title: v.string(),
  description: v.string(),
  status: statusSchema,
  priority: prioritySchema,
  botId: v.nullable(v.number()),
  workerSessionId: v.nullable(v.number()),
  workerName: v.nullable(v.string()),
  position: v.number(),
  createdAtMs: v.number(),
  updatedAtMs: v.number(),
})

export type WorkTaskStatus = v.InferOutput<typeof statusSchema>
export type WorkTaskPriority = v.InferOutput<typeof prioritySchema>
export type WorkTask = v.InferOutput<typeof workTaskSchema>
export type WorkTaskSpec = Pick<WorkTask, "title" | "description" | "status" | "priority" | "botId" | "workerSessionId" | "workerName">
export type WorkTaskPatch = Partial<WorkTaskSpec>

export async function listWorkTasks(place: PlaceId): Promise<WorkTask[]> {
  return v.parse(v.array(workTaskSchema), await invoke("work_tasks", { place }))
}

export async function createWorkTask(place: PlaceId, spec: WorkTaskSpec): Promise<WorkTask> {
  return v.parse(workTaskSchema, await invoke("create_work_task", { place, spec }))
}

export async function updateWorkTask(place: PlaceId, task: number, patch: WorkTaskPatch): Promise<WorkTask> {
  return v.parse(workTaskSchema, await invoke("update_work_task", { place, task, patch }))
}

export async function moveWorkTask(place: PlaceId, task: number, status: WorkTaskStatus, index: number): Promise<WorkTask> {
  return v.parse(workTaskSchema, await invoke("move_work_task", { place, task, status, index }))
}

export async function deleteWorkTask(place: PlaceId, task: number): Promise<void> {
  await invoke("delete_work_task", { place, task })
}
