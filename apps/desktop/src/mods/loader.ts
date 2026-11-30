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

function parsed<S extends v.GenericSchema>(schema: S, value: unknown): v.InferOutput<S> {
  const result = v.safeParse(schema, value)
  if (!result.success) throw new Error(v.summarize(result.issues))
  return result.output
}

async function contributionsOf(source: ModSource, api: () => ModApi): Promise<Contributions> {
  if (source.error) throw new Error(source.error)
  const module = v.safeParse(moduleSchema, await source.load())
  if (!module.success) throw new Error("index.js must export a default function")
  return parsed(contributionsSchema, module.output.default(api()))
}

export function effective(sources: readonly ModSource[]): ModSource[] {
  const users = new Set(sources.filter((source) => source.origin === "user").map((source) => source.name))
  return sources.filter((source) => source.origin === "user" || !users.has(source.name))
}

export async function loadMods(sources: readonly ModSource[], apiFor: (name: string) => ModApi): Promise<LoadedMod[]> {
  return Promise.all(
    effective(sources).map(async (source) => {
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
