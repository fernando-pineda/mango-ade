import type { ComponentType } from "react"

import { loadModsListing, onModsChanged, type ConfigTable, type ModsListing } from "@/lib/ipc"
import { report } from "@/lib/report"
import { createStore } from "@/lib/store"

import { modApi, type Contributions, type Icon, type UsageProvider } from "./api"
import { BUNDLED } from "./bundled"
import { loadMods, type LoadedMod, type ModSource } from "./loader"

const RELOAD_DELAY_MS = 150

export type Filler<P> = { name: string; component: ComponentType<P> }

type ZoneProps<K extends "footer" | "machines"> = NonNullable<Contributions[K]> extends ComponentType<infer P> ? P : never

export type ModsState = {
  mods: readonly LoadedMod[]
  configError: string | null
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

export function derive(mods: readonly LoadedMod[], configError: string | null = null): ModsState {
  const usage = new Map<string, UsageProvider>()
  const programIcons = new Map<string, Icon>()
  for (const { contributions } of mods) {
    for (const provider of contributions.usage ?? []) usage.set(provider.id, provider)
    for (const [program, icon] of Object.entries(contributions.programIcons ?? {})) programIcons.set(program, icon)
  }
  return {
    mods,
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
  const { mods, configError } = modsStore.get()
  modsStore.set(derive(mods.map((mod) => (mod.name === name ? { ...mod, error, contributions: {} } : mod)), configError))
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
    load: () => import(/* @vite-ignore */ `mod://localhost/${String(generation)}/${entry.name}/index.js`),
  }
}

let generation = 0

async function reload() {
  generation += 1
  const current = generation
  const listing = await loadModsListing()
  const sources = [...BUNDLED, ...listing.entries.map((entry) => userSource(listing.folder, entry, current))]
  const mods = await loadMods(sources, (name) => modApi(configFor(listing.configs, name)))
  if (current === generation) modsStore.set(derive(mods, listing.configError))
}

export async function startMods(): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | undefined
  await onModsChanged(() => {
    clearTimeout(timer)
    timer = setTimeout(() => {
      reload().catch(report)
    }, RELOAD_DELAY_MS)
  })
  await reload()
}
