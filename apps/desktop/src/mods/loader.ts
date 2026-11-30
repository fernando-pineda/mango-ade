import * as v from "valibot"

import { contributionsSchema, type Contributions, type ModApi } from "./api"

export type ModSource = {
  name: string
  origin: "bundled" | "user"
  location: string
  load: () => Promise<object>
  error?: string | null
}

export type LoadedMod = {
  name: string
  origin: "bundled" | "user"
  location: string
  error: string | null
  contributions: Contributions
}

const moduleSchema = v.object({
  default: v.custom<(api: ModApi) => object>((value) => typeof value === "function"),
})

async function contributionsOf(source: ModSource, api: () => ModApi): Promise<Contributions> {
  if (source.error) throw new Error(source.error)
  const module = v.safeParse(moduleSchema, await source.load())
  if (!module.success) throw new Error("index.js must export a default function")
  const contributions = v.safeParse(contributionsSchema, module.output.default(api()))
  if (!contributions.success) throw new Error(v.summarize(contributions.issues))
  return contributions.output
}

export async function loadMods(sources: readonly ModSource[], apiFor: (name: string) => ModApi): Promise<LoadedMod[]> {
  return Promise.all(
    sources.map(async (source) => {
      const { name, origin, location } = source
      try {
        const contributions = await contributionsOf(source, () => apiFor(name))
        return { name, origin, location, error: null, contributions }
      } catch (error) {
        console.error(`mod ${name} failed`, error)
        return { name, origin, location, error: error instanceof Error ? error.message : String(error), contributions: {} }
      }
    }),
  )
}

export function withUserMods(bundled: readonly LoadedMod[], users: readonly LoadedMod[]): LoadedMod[] {
  const replaced = new Set(users.filter((mod) => mod.error === null).map((mod) => mod.name))
  return [...bundled.filter((mod) => !replaced.has(mod.name)), ...users]
}
