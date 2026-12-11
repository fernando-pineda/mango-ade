import * as React from "react"
import * as v from "valibot"

import {
  hostDetails,
  hostStats,
  loadSettings,
  runCommand,
  type ConfigTable,
  type HostDetails,
  type HostStats,
  type PlaceId,
  type PlaceSnapshot,
  type RunOutput,
  type Settings,
} from "@/lib/ipc"

export type Icon = React.JSXElementConstructor<{ size: number }>

const usageItemsSchema = v.array(
  v.object({
    label: v.string(),
    text: v.string(),
    percent: v.optional(v.number()),
    detail: v.optional(v.string()),
    title: v.optional(v.string()),
    resets: v.optional(v.string()),
  }),
)

export type UsageItem = v.InferOutput<typeof usageItemsSchema>[number]

const callable = <T>(message: string) => v.custom<T>((value) => typeof value === "function", message)

const usageProviderSchema = v.object({
  id: v.pipe(v.string(), v.nonEmpty()),
  name: v.string(),
  icon: callable<Icon>("icon must be a component"),
  read: v.pipe(
    callable<() => Promise<UsageItem[]>>("read must be a function"),
    v.transform((read) => async () => {
      const items = v.safeParse(usageItemsSchema, await read())
      if (!items.success) throw new Error(`read returned ${v.summarize(items.issues)}`)
      return items.output
    }),
  ),
})

export type UsageProvider = v.InferOutput<typeof usageProviderSchema>

export const contributionsSchema = v.strictObject({
  footer: v.optional(callable<React.ComponentType<{ providers: readonly UsageProvider[] }>>("footer must be a component")),
  machines: v.optional(callable<React.ComponentType<{ places: readonly PlaceSnapshot[] }>>("machines must be a component")),
  usage: v.optional(v.array(usageProviderSchema)),
  programIcons: v.optional(v.record(v.string(), callable<Icon>("program icons must be components"))),
})

export type Contributions = v.InferOutput<typeof contributionsSchema>

export type ModApi = {
  React: typeof React
  config: ConfigTable
  run: (place: PlaceId, program: string, args: readonly string[]) => Promise<RunOutput>
  hostStats: (place: PlaceId) => Promise<HostStats>
  hostDetails: (place: PlaceId) => Promise<HostDetails>
  settings: () => Promise<Settings>
  reload: () => void
}

export function modApi(config: ConfigTable, reload: () => void): ModApi {
  return { React, config, run: runCommand, hostStats, hostDetails, settings: loadSettings, reload }
}
