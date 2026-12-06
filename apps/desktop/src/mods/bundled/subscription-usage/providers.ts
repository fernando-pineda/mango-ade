import { RiDashboard3Line } from "@remixicon/react"
import * as v from "valibot"

import type { Icon, UsageItem } from "../../api"


import { ClaudeMark, GeminiMark } from "../program-icons/marks"
import { FalMark, MistralMark, ZaiMark } from "./marks"

type Standard = {
  command: readonly string[]
  programs: readonly string[]
  vault?: string
}

export type Kind = {
  name: string
  icon: Icon
  standard?: Standard
  parse: (stdout: string) => UsageItem[]
}

const CLAUDE_SCRIPT = `
request='{"type":"control_request","request_id":"mango-usage","request":{"subtype":"get_usage","skip_behaviors":true}}'
command -v claude >/dev/null || { echo "claude is not installed" >&2; exit 127; }
dir=$(mktemp -d) || exit 1
trap 'rm -rf "$dir"' EXIT
printf '%s\\n' "$request" >"$dir/in"
claude -p --safe-mode --no-session-persistence --input-format stream-json --output-format stream-json --verbose <"$dir/in" >"$dir/out" 2>/dev/null &
pid=$!
i=0
while [ "$i" -lt 75 ] && ! grep -q '"control_response"' "$dir/out" && kill -0 "$pid" 2>/dev/null; do
  sleep 0.2
  i=$((i + 1))
done
kill "$pid" 2>/dev/null
grep -m1 '"control_response"' "$dir/out" || { echo "no reply from the claude CLI" >&2; exit 1; }
`

const ANTIGRAVITY_SCRIPT = `mkdir -p "$HOME/.cache/mango-usage/agy" && cd "$HOME/.cache/mango-usage/agy" && exec agy -p /usage --output-format json`

const FAL_SCRIPT = `printf 'header = "Authorization: Key %s"\\n' "$FAL_KEY" | curl -sS -m 15 -K - "https://api.fal.ai/v1/account/billing?expand=credits"`

const DAYTONA_SCRIPT = `printf 'sandboxes '; printf 'header = "Authorization: Bearer %s"\\n' "$DAYTONA_KEY" | curl -sS -m 15 -K - "https://app.daytona.io/api/sandbox?states=started"; echo; printf 'wallet '; daytona billing wallet -o json 2>&1 | tr -d '\\n'; echo`

const ZAI_SCRIPT = `printf 'header = "Authorization: %s"\\n' "$ZAI_KEY" | curl -sS -m 15 -K - "https://api.z.ai/api/monitor/usage/quota/limit"`

const VIBE_SCRIPT = `printf 'header = "Authorization: Bearer %s"\\n' "$MISTRAL_KEY" | curl -sS -m 15 -K - "https://api.mistral.ai/v1/billing/budget"`

const resetSchema = v.nullish(v.union([v.number(), v.string()]))

function reading<T>(schema: v.GenericSchema<string, T>, text: string, what: string): T {
  const result = v.safeParse(schema, text.trim())
  if (!result.success) throw new Error(`unexpected reply from ${what}: ${v.summarize(result.issues)}`)
  return result.output
}

const jsonOf = <S extends v.GenericSchema>(schema: S) => v.pipe(v.string(), v.parseJson(), schema)

function resets(at: v.InferOutput<typeof resetSchema>): string | undefined {
  const ms = typeof at === "number" ? at * 1000 : typeof at === "string" ? Date.parse(at) : Number.NaN
  if (!Number.isFinite(ms) || ms <= 0) return undefined
  return `resets ${new Date(ms).toLocaleString([], { weekday: "short", hour: "2-digit", minute: "2-digit" })}`
}

function percentItem(label: string, long: string, percent: number, resetsAt?: v.InferOutput<typeof resetSchema>): UsageItem {
  const rounded = Math.round(percent)
  const reset = resets(resetsAt)
  return { label, text: `${String(rounded)}%`, percent: rounded, detail: reset ? `${long}, ${reset}` : long }
}

function money(amount: number, currency = "USD"): string {
  return currency === "USD" ? `$${amount.toFixed(2)}` : `${amount.toFixed(2)} ${currency}`
}

const claudeLimitSchema = v.object({
  kind: v.nullish(v.string()),
  percent: v.nullish(v.number()),
  resets_at: resetSchema,
  scope: v.nullish(
    v.object({ model: v.nullish(v.object({ display_name: v.nullish(v.string()) })), surface: v.nullish(v.string()) }),
  ),
})

const claudeWindowSchema = v.nullish(v.object({ utilization: v.nullish(v.number()), resets_at: resetSchema }))

const claudeRateLimitsSchema = v.nullish(
  v.object({
    limits: v.nullish(v.array(claudeLimitSchema)),
    five_hour: claudeWindowSchema,
    seven_day: claudeWindowSchema,
  }),
)

const claudeReplySchema = jsonOf(
  v.object({
    type: v.literal("control_response"),
    response: v.object({
      subtype: v.string(),
      error: v.nullish(v.string()),
      response: v.nullish(
        v.object({
          rate_limits: claudeRateLimitsSchema,
        }),
      ),
    }),
  }),
)

function claudeLimit(limit: v.InferOutput<typeof claudeLimitSchema>, percent: number): UsageItem {
  const kind = limit.kind ?? "limit"
  const scopeName = limit.scope?.model?.display_name ?? limit.scope?.surface ?? null
  if (kind === "session") return percentItem("5h", "5-hour", percent, limit.resets_at)
  if (kind === "weekly_all") return percentItem("wk", "Weekly", percent, limit.resets_at)
  if (kind === "weekly_scoped" && scopeName) return percentItem(scopeName, `Weekly, ${scopeName}`, percent, limit.resets_at)
  const name = scopeName ?? kind.replaceAll("_", " ")
  return percentItem(name, name, percent, limit.resets_at)
}

function claudeItems(limits: v.InferOutput<typeof claudeRateLimitsSchema>): UsageItem[] {
  if (limits?.limits) {
    return limits.limits.flatMap((limit) => (limit.percent == null ? [] : [claudeLimit(limit, limit.percent)]))
  }
  const { five_hour: fiveHour, seven_day: sevenDay } = limits ?? {}
  return [
    ...(fiveHour?.utilization == null ? [] : [percentItem("5h", "5-hour", fiveHour.utilization, fiveHour.resets_at)]),
    ...(sevenDay?.utilization == null ? [] : [percentItem("wk", "Weekly", sevenDay.utilization, sevenDay.resets_at)]),
  ]
}

export function parseClaude(stdout: string): UsageItem[] {
  const line = stdout.split("\n").find((candidate) => candidate.includes('"control_response"'))
  if (line === undefined) throw new Error("no reply from the claude CLI")
  const { response } = reading(claudeReplySchema, line, "the claude CLI")
  if (response.subtype !== "success") throw new Error(response.error ?? "the claude CLI could not read usage")
  const items = claudeItems(response.response?.rate_limits)
  if (items.length === 0) throw new Error("no subscription limits")
  return items
}

const AGY_WINDOWS = [
  { window: "5h", short: "5h", long: "5-hour" },
  { window: "weekly", short: "wk", long: "Weekly" },
] as const

const agyReplySchema = jsonOf(
  v.object({
    status: v.string(),
    error: v.nullish(v.string()),
    command: v.nullish(
      v.object({
        data: v.nullish(
          v.object({
            groups: v.nullish(
              v.array(
                v.object({
                  name: v.nullish(v.string()),
                  buckets: v.nullish(
                    v.array(
                      v.object({ window: v.nullish(v.string()), remaining_fraction: v.nullish(v.number()), reset_time: resetSchema }),
                    ),
                  ),
                }),
              ),
            ),
          }),
        ),
      }),
    ),
  }),
)

function agyGroup(name: string): { short: string; long: string } {
  if (/gemini/i.test(name)) return { short: "", long: "Gemini" }
  if (/claude|gpt/i.test(name)) return { short: "3P ", long: "Claude & GPT" }
  return { short: `${name} `, long: name }
}

export function parseAntigravity(stdout: string): UsageItem[] {
  const data = reading(agyReplySchema, stdout, "agy (is it signed in?)")
  if (data.status !== "SUCCESS") throw new Error(data.error ?? `agy answered ${data.status}`)
  return (data.command?.data?.groups ?? []).flatMap((group) => {
    const prefix = agyGroup(group.name ?? "")
    return AGY_WINDOWS.flatMap(({ window, short, long }) => {
      const bucket = group.buckets?.find((candidate) => candidate.window === window && candidate.remaining_fraction != null)
      if (bucket?.remaining_fraction == null) return []
      return [percentItem(`${prefix.short}${short}`, `${prefix.long}, ${long}`, (1 - bucket.remaining_fraction) * 100, bucket.reset_time)]
    })
  })
}

const mistralReplySchema = jsonOf(v.object({ spend: v.object({ today: v.number(), week: v.number(), month: v.number() }) }))

export function parseMistral(stdout: string): UsageItem[] {
  const { spend } = reading(mistralReplySchema, stdout, "the Mistral spend command")
  return [
    { label: "day", text: money(spend.today), detail: "Today" },
    { label: "7d", text: money(spend.week), detail: "Last 7 days" },
    { label: "mo", text: money(spend.month), detail: "This month" },
  ]
}

const vibeReplySchema = jsonOf(
  v.object({
    detail: v.nullish(v.string()),
    vibe_budget: v.nullish(
      v.object({
        usage_percentage: v.number(),
        initial_budget: v.nullish(v.number()),
        currency: v.nullish(v.string()),
        reset_at: resetSchema,
        payg_enabled: v.nullish(v.boolean()),
      }),
    ),
  }),
)

export function parseVibe(stdout: string): UsageItem[] {
  const { detail, vibe_budget: budget } = reading(vibeReplySchema, stdout, "the Mistral billing API")
  if (detail != null) throw new Error(detail)
  if (budget == null || (budget.initial_budget ?? 0) <= 0) throw new Error("no Vibe plan in the Mistral billing API reply")
  return [percentItem("vibe", "Vibe plan", budget.usage_percentage, budget.reset_at)]
}

const falReplySchema = jsonOf(
  v.union([
    v.object({ error: v.union([v.string(), v.object({ message: v.string() })]) }),
    v.object({
      username: v.nullish(v.string()),
      credits: v.object({ current_balance: v.number(), currency: v.nullish(v.string()) }),
    }),
  ]),
)

export function parseFal(stdout: string): UsageItem[] {
  const data = reading(falReplySchema, stdout, "fal")
  if ("error" in data) throw new Error(typeof data.error === "string" ? data.error : data.error.message)
  const balance = money(data.credits.current_balance, data.credits.currency ?? "USD")
  return [{ label: "bal", text: balance, detail: data.username ? `Balance of ${data.username}` : "Balance" }]
}

const NO_READING = "—"

const sandboxesSchema = jsonOf(v.object({ items: v.array(v.object({ state: v.nullish(v.string()) })) }))

const walletSchema = jsonOf(
  v.union([
    v.object({ error: v.object({ message: v.string() }) }),
    v.object({
      free_credits_balance_cents: v.number(),
      paid_credits_balance_cents: v.nullish(v.number()),
      total_spent_this_month_cents: v.nullish(v.number()),
    }),
  ]),
)

function prefixed<T>(stdout: string, prefix: string, schema: v.GenericSchema<string, T>): T | null {
  const line = stdout.split("\n").find((candidate) => candidate.startsWith(`${prefix} `))
  if (line === undefined) return null
  const result = v.safeParse(schema, line.slice(prefix.length + 1).trim())
  return result.success ? result.output : null
}

function walletItem(wallet: v.InferOutput<typeof walletSchema> | null): UsageItem {
  if (wallet === null) return { label: "bal", text: NO_READING, detail: "Balance (no reading)" }
  if ("error" in wallet) return { label: "bal", text: NO_READING, detail: `Balance (${wallet.error.message})` }
  const cents = wallet.free_credits_balance_cents + (wallet.paid_credits_balance_cents ?? 0)
  const spent = money((wallet.total_spent_this_month_cents ?? 0) / 100)
  return { label: "bal", text: money(cents / 100), detail: `Balance (${spent} spent this month)` }
}

export function parseDaytona(stdout: string): UsageItem[] {
  const sandboxes = prefixed(stdout, "sandboxes", sandboxesSchema)
  const wallet = prefixed(stdout, "wallet", walletSchema)
  if (sandboxes === null && wallet === null) throw new Error("no reply from Daytona")
  if (sandboxes === null && wallet !== null && "error" in wallet) throw new Error(wallet.error.message)
  const running = sandboxes?.items.filter((item) => item.state === "started").length
  return [
    { label: "workers", text: running === undefined ? NO_READING : String(running), detail: "Workers running" },
    walletItem(wallet),
  ]
}

const zaiLimitSchema = v.object({
  type: v.nullish(v.string()),
  percentage: v.nullish(v.number()),
  nextResetTime: resetSchema,
})

const zaiReplySchema = jsonOf(
  v.object({
    code: v.number(),
    msg: v.nullish(v.string()),
    data: v.nullish(v.object({ limits: v.nullish(v.array(zaiLimitSchema)) })),
  }),
)

const ZAI_LABELS: Record<string, { short: string; long: string }> = {
  TIME_LIMIT: { short: "5h", long: "5-hour" },
  TOKENS_LIMIT: { short: "tok", long: "Tokens" },
}

export function parseZai(stdout: string): UsageItem[] {
  const reply = reading(zaiReplySchema, stdout, "z.ai (is it a coding plan key?)")
  if (reply.data == null) throw new Error(reply.msg ?? `z.ai answered ${String(reply.code)}`)
  const items = (reply.data.limits ?? []).flatMap((limit) => {
    if (limit.percentage == null) return []
    const label = ZAI_LABELS[limit.type ?? ""] ?? { short: "use", long: "Usage" }
    const resetsAt = typeof limit.nextResetTime === "number" ? limit.nextResetTime / 1000 : limit.nextResetTime
    return [percentItem(label.short, label.long, limit.percentage, resetsAt)]
  })
  if (items.length === 0) throw new Error("no usage limits from z.ai")
  return items
}

const genericReplySchema = jsonOf(
  v.object({
    items: v.array(
      v.object({ label: v.string(), text: v.optional(v.string()), percent: v.optional(v.number()), detail: v.optional(v.string()) }),
    ),
  }),
)

export function parseGeneric(stdout: string): UsageItem[] {
  const { items } = reading(genericReplySchema, stdout, 'the usage command (it must print {"items": [...]})')
  return items.map(({ text, percent, ...item }) => {
    if (percent === undefined) return { ...item, text: text ?? "" }
    const rounded = Math.round(percent)
    return { ...item, text: text ?? `${String(rounded)}%`, percent: rounded }
  })
}

const sh = (script: string) => ["sh", "-c", script]

export const KINDS: Readonly<Record<string, Kind>> = {
  claude: { name: "Claude", icon: ClaudeMark, standard: { command: sh(CLAUDE_SCRIPT), programs: ["claude"] }, parse: parseClaude },
  antigravity: {
    name: "Antigravity",
    icon: GeminiMark,
    standard: { command: sh(ANTIGRAVITY_SCRIPT), programs: ["agy"] },
    parse: parseAntigravity,
  },
  mistral: { name: "Mistral", icon: MistralMark, parse: parseMistral },
  vibe: {
    name: "Vibe",
    icon: MistralMark,
    standard: {
      command: ["mango", "secret", "run", "--env", "MISTRAL_KEY=mistral-api-key", "--", ...sh(VIBE_SCRIPT)],
      programs: ["vibe"],
      vault: "mistral-api-key",
    },
    parse: parseVibe,
  },
  fal: {
    name: "fal",
    icon: FalMark,
    standard: { command: ["mango", "secret", "run", "--env", "FAL_KEY=fal", "--", ...sh(FAL_SCRIPT)], programs: ["curl"], vault: "fal" },
    parse: parseFal,
  },
  daytona: {
    name: "Daytona",
    icon: RiDashboard3Line,
    standard: {
      command: ["mango", "secret", "run", "--env", "DAYTONA_KEY=daytona", "--", ...sh(DAYTONA_SCRIPT)],
      programs: ["curl"],
      vault: "daytona",
    },
    parse: parseDaytona,
  },
  zai: {
    name: "Z.ai",
    icon: ZaiMark,
    standard: {
      command: ["mango", "secret", "run", "--env", "ZAI_KEY=zai-api-key", "--", ...sh(ZAI_SCRIPT)],
      programs: ["curl"],
      vault: "zai-api-key",
    },
    parse: parseZai,
  },
}

export const GENERIC: Omit<Kind, "name"> = { icon: RiDashboard3Line, parse: parseGeneric }
