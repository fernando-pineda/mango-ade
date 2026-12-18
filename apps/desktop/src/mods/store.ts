import { convertFileSrc } from "@tauri-apps/api/core"
import type { ComponentType } from "react"

import { loadModsListing, onModsChanged, type ConfigTable, type ModsListing } from "@/lib/ipc"
import { report } from "@/lib/report"
import { createStore } from "@/lib/store"

import { modApi, type Contributions, type Icon, type UsageProvider } from "./api"
import { BUNDLED } from "./bundled"
import { loadMods, withUserMods, type LoadedMod, type ModSource } from "./loader"

const RELOAD_DELAY_MS = 150

export type Filler<P> = { name: string; component: ComponentType<P> }

type ZoneProps<K extends "footer" | "machines"> = NonNullable<Contributions[K]> extends ComponentType<infer P> ? P : never

type Listed = Pick<ModsListing, "folder" | "configError">

type ModsState = Listed & {
  mods: readonly LoadedMod[]
  failed: number
  footer: readonly Filler<ZoneProps<"footer">>[]
  machines: readonly Filler<ZoneProps<"machines">>[]
  usage: readonly UsageProvider[]
  programIcons: ReadonlyMap<string, Icon>
}

function fillers<P>(mods: readonly LoadedMod[], zone: (contributions: Contributions) => ComponentType<P> | undefined): Filler<P>[] {
  return mods.flatMap((mod) => {
    const component = zone(mod.contributions)
    return component ? [{ name: mod.name, component }] : []
  })
}

export function derive(mods: readonly LoadedMod[], { folder, configError }: Listed = { folder: "", configError: null }): ModsState {
  const usage = new Map<string, UsageProvider>()
  const programIcons = new Map<string, Icon>()
  for (const { contributions } of mods) {
    for (const provider of contributions.usage ?? []) usage.set(provider.id, provider)
    for (const [program, icon] of Object.entries(contributions.programIcons ?? {})) programIcons.set(program, icon)
  }
  return {
    mods,
    folder,
    configError,
    failed: mods.filter((mod) => mod.error !== null).length,
    footer: fillers(mods, (contributions) => contributions.footer),
    machines: fillers(mods, (contributions) => contributions.machines),
    usage: [...usage.values()],
    programIcons,
  }
}

export const modsStore = createStore<ModsState>(derive([]))

export function markFailed(name: string, error: string) {
  const state = modsStore.get()
  modsStore.set(derive(state.mods.map((mod) => (mod.name === name && mod.error === null ? { ...mod, error, contributions: {} } : mod)), state))
}

function configFor(configs: ModsListing["configs"], name: string): ConfigTable {
  const config = configs[name]
  if (config === undefined) return {}
  if (typeof config !== "object" || Array.isArray(config)) throw new Error(`[mods.${name}] in config.toml must be a table`)
  return config
}

function userSource(folder: string, entry: ModsListing["entries"][number], generation: number): ModSource {
  return {
    name: entry.name,
    origin: "user",
    location: `${folder}/${entry.name}`,
    error: entry.error,
    load: () => import(/* @vite-ignore */ `${convertFileSrc("", "mod")}${String(generation)}/${entry.name}/index.js`),
  }
}

let generation = 0

async function listingOrProblem(): Promise<ModsListing> {
  try {
    return await loadModsListing()
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error)
    return { folder: "", entries: [], configs: {}, configError: `cannot list the mods: ${reason}` }
  }
}

async function reload() {
  generation += 1
  const current = generation
  const listing = await listingOrProblem()
  const apiFor = (name: string) => modApi(configFor(listing.configs, name), scheduleReload)
  const bundled = await loadMods(BUNDLED, apiFor)
  if (current !== generation) return
  if (listing.entries.length > 0) modsStore.set(derive(bundled, listing))
  const users = await loadMods(
    listing.entries.map((entry) => userSource(listing.folder, entry, current)),
    apiFor,
  )
  if (current === generation) modsStore.set(derive(withUserMods(bundled, users), listing))
}

let timer: ReturnType<typeof setTimeout> | undefined

function scheduleReload() {
  clearTimeout(timer)
  timer = setTimeout(() => {
    reload().catch(report)
  }, RELOAD_DELAY_MS)
}

export async function startMods(): Promise<void> {
  await onModsChanged(scheduleReload)
  await reload()
}
