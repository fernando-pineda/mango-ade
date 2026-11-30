import * as v from "valibot"

import type { PlaceId } from "@/lib/ipc"

import type { Contributions, ModApi, UsageItem, UsageProvider } from "../../api"

import { UsageFooter } from "./footer"
import { GENERIC, KINDS, type Kind } from "./providers"
import { recordSettings, recordSource, setupStore, statusOf, watchPlaces } from "./setup"

const placeSchema = v.picklist(["host", "local"])

const configSchema = v.object({
  providers: v.optional(
    v.array(
      v.object({
        id: v.pipe(v.string(), v.nonEmpty()),
        place: placeSchema,
        command: v.optional(v.pipe(v.array(v.string()), v.nonEmpty())),
        name: v.optional(v.string()),
      }),
    ),
    [],
  ),
  hidden: v.optional(v.array(v.string()), []),
  commands: v.optional(v.record(v.string(), v.object({ place: placeSchema, command: v.pipe(v.string(), v.nonEmpty()) })), {}),
})

type Config = v.InferOutput<typeof configSchema>

type Entry = Config["providers"][number]

function failure(stderr: string, code: number | null): string {
  return stderr.trim().split("\n").at(-1) || (code === null ? "stopped by a signal" : `exit code ${String(code)}`)
}

function kindOf(id: string): Kind | undefined {
  return Object.hasOwn(KINDS, id) ? KINDS[id] : undefined
}

function reader(mango: ModApi, id: string, command: readonly string[], parse: Kind["parse"]) {
  const [program, ...args] = command
  if (program === undefined) throw new Error(`provider ${id} needs a command`)
  return async (place: PlaceId): Promise<UsageItem[]> => {
    const output = await mango.run(place, program, args)
    if (output.code !== 0) throw new Error(failure(output.stderr, output.code))
    const items = parse(output.stdout)
    recordSource(id, place)
    return items
  }
}

function provider(id: string, name: string | undefined, places: readonly PlaceId[], readOn: (place: PlaceId) => Promise<UsageItem[]>): UsageProvider {
  const kind = kindOf(id)
  return {
    id,
    name: name ?? kind?.name ?? id,
    icon: kind?.icon ?? GENERIC.icon,
    read: async () => {
      const failures: unknown[] = []
      for (const place of places) {
        try {
          return await readOn(place)
        } catch (error) {
          failures.push(error)
        }
      }
      throw failures[0]
    },
  }
}

function written(mango: ModApi, entry: Entry): UsageProvider {
  const kind = kindOf(entry.id)
  const command = entry.command ?? kind?.standard?.command ?? []
  return provider(entry.id, entry.name, [entry.place], reader(mango, entry.id, command, kind?.parse ?? GENERIC.parse))
}

function custom(mango: ModApi, name: string, { place, command }: Config["commands"][string]): UsageProvider {
  const parse = kindOf(name)?.parse ?? GENERIC.parse
  return provider(name, name, [place], reader(mango, name, ["sh", "-c", command], parse))
}

function detected(mango: ModApi, taken: ReadonlySet<string>): UsageProvider[] {
  const { scans } = setupStore.get()
  return Object.entries(KINDS).flatMap(([id, kind]) => {
    if (taken.has(id) || kind.standard === undefined) return []
    const status = statusOf(kind.standard, scans)
    if (status.kind !== "ready") return []
    return [provider(id, undefined, status.places, reader(mango, id, kind.standard.command, kind.parse))]
  })
}

export default function subscriptionUsageMod(mango: ModApi): Contributions {
  const result = v.safeParse(configSchema, mango.config)
  if (!result.success) throw new Error(`[mods.subscription-usage] ${v.summarize(result.issues)}`)
  const { providers: entries, hidden, commands } = result.output
  recordSettings({ hidden, commands, written: entries })
  watchPlaces(mango.reload)
  const fromFile = entries.map((entry) => written(mango, entry))
  const fromCommands = Object.entries(commands)
    .filter(([name]) => !entries.some((entry) => entry.id === name))
    .map(([name, command]) => custom(mango, name, command))
  const taken = new Set([...fromFile, ...fromCommands].map((usage) => usage.id))
  const usage = [...fromFile, ...fromCommands, ...detected(mango, taken)].filter((usage) => !hidden.includes(usage.id))
  return { footer: UsageFooter, usage }
}
