import * as v from "valibot"

import type { Contributions, ModApi, UsageProvider } from "../../api"

import { UsageFooter } from "./footer"
import { GENERIC, KINDS } from "./providers"

const configSchema = v.object({
  providers: v.optional(
    v.array(
      v.object({
        id: v.pipe(v.string(), v.nonEmpty()),
        place: v.picklist(["host", "local"]),
        command: v.optional(v.pipe(v.array(v.string()), v.nonEmpty())),
        name: v.optional(v.string()),
      }),
    ),
    [],
  ),
})

type Entry = v.InferOutput<typeof configSchema>["providers"][number]

function failure(stderr: string, code: number | null): string {
  return stderr.trim().split("\n").at(-1) || (code === null ? "stopped by a signal" : `exit code ${String(code)}`)
}

function provider(mango: ModApi, entry: Entry): UsageProvider {
  const kind = Object.hasOwn(KINDS, entry.id) ? KINDS[entry.id] : undefined
  const [program, ...args] = entry.command ?? kind?.command ?? []
  if (program === undefined) throw new Error(`provider ${entry.id} needs a command`)
  const parse = kind?.parse ?? GENERIC.parse
  return {
    id: entry.id,
    name: entry.name ?? kind?.name ?? entry.id,
    icon: kind?.icon ?? GENERIC.icon,
    read: async () => {
      const output = await mango.run(entry.place, program, args)
      if (output.code !== 0) throw new Error(failure(output.stderr, output.code))
      return parse(output.stdout)
    },
  }
}

export default function subscriptionUsageMod(mango: ModApi): Contributions {
  const result = v.safeParse(configSchema, mango.config)
  if (!result.success) throw new Error(`[mods.subscription-usage] ${v.summarize(result.issues)}`)
  return { footer: UsageFooter, usage: result.output.providers.map((entry) => provider(mango, entry)) }
}
