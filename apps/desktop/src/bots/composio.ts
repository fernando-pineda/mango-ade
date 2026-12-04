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

export type DiscoveredMcp = v.InferOutput<typeof discoveredMcpSchema>
export type ComposioConnectionState = v.InferOutput<typeof connectionStateSchema>
export type ComposioIntegration = v.InferOutput<typeof integrationSchema>
export type ComposioOverview = v.InferOutput<typeof overviewSchema>
export type ComposioAuthLink = v.InferOutput<typeof authLinkSchema>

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
    note: "Composio API key for bots",
    password: trimmed,
  })
}