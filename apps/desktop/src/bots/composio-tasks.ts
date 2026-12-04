import { invoke } from "@tauri-apps/api/core"
import * as v from "valibot"

import { addVaultEntry, updateVaultEntry, vaultEntries, type PlaceId } from "@/lib/ipc"

const discoveredMcpSchema = v.object({
  name: v.string(),
  source: v.string(),
  path: v.string(),
  transport: v.string(),
  target: v.string(),
  enabled: v.boolean(),
  tools: v.nullable(v.number()),
  error: v.nullable(v.string()),
})

const connectionStateSchema = v.picklist(["connected", "pending", "disconnected"])

const integrationSchema = v.object({
  toolkit: v.string(),
  label: v.string(),
  logo: v.nullable(v.string()),
  description: v.nullable(v.string()),
  category: v.nullable(v.string()),
  state: connectionStateSchema,
  connectedAccountId: v.nullable(v.string()),
  authConfigId: v.nullable(v.string()),
})

const overviewSchema = v.object({
  configured: v.boolean(),
  vaultEntry: v.string(),
  detectedMcps: v.array(discoveredMcpSchema),
  integrations: v.array(integrationSchema),
  error: v.nullable(v.string()),
})

const authLinkSchema = v.object({
  toolkit: v.string(),
  redirectUrl: v.string(),
  connectedAccountId: v.nullable(v.string()),
})

const actionInfoSchema = v.object({
  slug: v.string(),
  name: v.string(),
  description: v.string(),
  toolkit: v.string(),
})

const taskRunStatusSchema = v.picklist(["idle", "running", "succeeded", "failed"])

const automatedTaskSchema = v.object({
  id: v.number(),
  botId: v.number(),
  name: v.string(),
  toolkit: v.string(),
  action: v.string(),
  paramsJson: v.string(),
  scheduleSecs: v.number(),
  enabled: v.boolean(),
  lastRunMs: v.nullable(v.number()),
  lastStatus: taskRunStatusSchema,
  lastOutput: v.nullable(v.string()),
})

export type DiscoveredMcp = v.InferOutput<typeof discoveredMcpSchema>
export type ComposioConnectionState = v.InferOutput<typeof connectionStateSchema>
export type ComposioIntegration = v.InferOutput<typeof integrationSchema>
export type ComposioOverview = v.InferOutput<typeof overviewSchema>
export type ComposioAuthLink = v.InferOutput<typeof authLinkSchema>
export type ComposioActionInfo = v.InferOutput<typeof actionInfoSchema>
export type TaskRunStatus = v.InferOutput<typeof taskRunStatusSchema>
export type AutomatedTask = v.InferOutput<typeof automatedTaskSchema>

export type AutomatedTaskSpec = {
  name: string
  toolkit: string
  action: string
  paramsJson: string
  scheduleSecs: number
  enabled: boolean
}

export const SCHEDULE_PRESETS = [
  { value: "0", label: "Manual only" },
  { value: "300", label: "Every 5 min" },
  { value: "900", label: "Every 15 min" },
  { value: "3600", label: "Hourly" },
  { value: "21600", label: "Every 6 hours" },
  { value: "86400", label: "Every 24 hours" },
] as const

export function formatSchedule(seconds: number): string {
  if (seconds <= 0) return "Manual"
  if (seconds < 60) return `Every ${String(seconds)} s`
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

export function formatRunTimestamp(ms: number | null): string {
  if (ms === null) return "Never"
  return new Date(ms).toLocaleString(undefined, {
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  })
}

export function sortIntegrations(items: readonly ComposioIntegration[]): ComposioIntegration[] {
  const rank = (state: ComposioConnectionState): number => {
    switch (state) {
      case "connected":
        return 2
      case "pending":
        return 1
      case "disconnected":
        return 0
    }
  }
  return [...items].sort((left, right) => {
    const stateDiff = rank(right.state) - rank(left.state)
    if (stateDiff !== 0) return stateDiff
    const labelDiff = left.label.toLowerCase().localeCompare(right.label.toLowerCase())
    if (labelDiff !== 0) return labelDiff
    return left.toolkit.localeCompare(right.toolkit)
  })
}

export function validateParamsJson(raw: string): string | null {
  const trimmed = raw.trim()
  if (trimmed === "") return null
  try {
    const parsed: unknown = JSON.parse(trimmed)
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
      return "Parameters must be a JSON object, for example {}"
    }
    return null
  } catch (failure) {
    return `Invalid JSON: ${String(failure)}`
  }
}

export async function botComposioStatus(place: PlaceId, bot: number): Promise<ComposioOverview> {
  return v.parse(overviewSchema, await invoke("bot_composio_status", { place, bot }))
}

export async function botComposioConnect(place: PlaceId, bot: number, toolkit: string): Promise<ComposioAuthLink> {
  return v.parse(authLinkSchema, await invoke("bot_composio_connect", { place, bot, toolkit }))
}

export async function botLocalMcpSet(
  place: PlaceId,
  bot: number,
  mcp: Pick<DiscoveredMcp, "name" | "path">,
  enabled: boolean,
): Promise<ComposioOverview> {
  return v.parse(
    overviewSchema,
    await invoke("bot_local_mcp_set", { place, bot, name: mcp.name, path: mcp.path, enabled }),
  )
}

export async function botComposioDisconnect(place: PlaceId, bot: number, toolkit: string): Promise<void> {
  await invoke("bot_composio_disconnect", { place, bot, toolkit })
}

export async function botComposioActions(place: PlaceId, bot: number, toolkit: string): Promise<ComposioActionInfo[]> {
  return v.parse(v.array(actionInfoSchema), await invoke("bot_composio_actions", { place, bot, toolkit }))
}

export async function botTasks(place: PlaceId, bot: number): Promise<AutomatedTask[]> {
  return v.parse(v.array(automatedTaskSchema), await invoke("bot_tasks", { place, bot }))
}

export async function botCreateTask(place: PlaceId, bot: number, spec: AutomatedTaskSpec): Promise<AutomatedTask> {
  return v.parse(automatedTaskSchema, await invoke("bot_create_task", { place, bot, spec }))
}

export async function botUpdateTask(place: PlaceId, bot: number, task: number, spec: AutomatedTaskSpec): Promise<AutomatedTask> {
  return v.parse(automatedTaskSchema, await invoke("bot_update_task", { place, bot, task, spec }))
}

export async function botDeleteTask(place: PlaceId, bot: number, task: number): Promise<void> {
  await invoke("bot_delete_task", { place, bot, task })
}

export async function botRunTask(place: PlaceId, bot: number, task: number): Promise<AutomatedTask> {
  return v.parse(automatedTaskSchema, await invoke("bot_run_task", { place, bot, task }))
}

export async function saveComposioVaultKey(place: PlaceId, entryName: string, apiKey: string): Promise<void> {
  const trimmed = apiKey.trim()
  if (trimmed === "") throw new Error("Enter your Composio API key")
  const existing = await vaultEntries(place)
  const found = existing.find((entry) => entry.name === entryName)
  if (found !== undefined) {
    await updateVaultEntry(place, entryName, {
      name: found.name,
      user: found.user,
      note: found.note,
      password: trimmed,
    })
    return
  }
  await addVaultEntry(place, {
    name: entryName,
    user: "composio",
    note: "Composio API key for bot automated tasks",
    password: trimmed,
  })
}