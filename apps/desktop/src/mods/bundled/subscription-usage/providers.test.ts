import { afterEach, describe, expect, it, vi } from "vitest"

import { parseAntigravity, parseClaude, parseDaytona, parseFal, parseGeneric, parseVibe, parseZai } from "./providers"

const shown = (items: { label: string; text: string }[]) => items.map((item) => `${item.label} ${item.text}`)

const claudeReply = (rateLimits: object) =>
  `{"type":"system","subtype":"init"}\n${JSON.stringify({
    type: "control_response",
    response: { subtype: "success", response: { subscription_type: "max", rate_limits: rateLimits } },
  })}\n`

describe("subscription usage parsers", () => {
  afterEach(() => {
    vi.useRealTimers()
  })

  it("reads the claude CLI limits list and its legacy windows", () => {
    const limits = claudeReply({
      five_hour: null,
      limits: [
        { kind: "weekly_all", percent: 95, resets_at: "2026-12-01T16:59:59.734087+00:00", scope: null },
        { kind: "weekly_scoped", percent: 70.4, resets_at: "2026-12-01T16:59:59Z", scope: { model: { id: null, display_name: "Fable" }, surface: null } },
        { kind: "session", percent: null },
      ],
    })
    expect(shown(parseClaude(limits))).toEqual(["wk 95%", "Fable 70%"])
    expect(parseClaude(limits)[0]).toMatchObject({ title: "Weekly" })
    expect(parseClaude(limits)[0]?.resets).toMatch(/^Resets /)
    expect(parseClaude(limits)[1]?.title).toBe("Weekly · Fable")
    const legacy = claudeReply({ five_hour: { utilization: 12, resets_at: null }, seven_day: { utilization: 95, resets_at: "2026-12-01T16:59:59Z" } })
    expect(shown(parseClaude(legacy))).toEqual(["5h 12%", "wk 95%"])
  })

  it("turns claude CLI failures into errors", () => {
    const failed = JSON.stringify({ type: "control_response", response: { subtype: "error", error: "not logged in" } })
    expect(() => parseClaude(failed)).toThrow("not logged in")
    expect(() => parseClaude('{"type":"system"}\n')).toThrow("no reply from the claude CLI")
    expect(() => parseClaude(claudeReply({ five_hour: null, seven_day: null }))).toThrow("no subscription limits")
  })

  it("reads agy usage groups as used percent", () => {
    const reply = JSON.stringify({
      status: "SUCCESS",
      response: "Gemini Models\tWeekly Limit Remaining\t100%\n",
      command: {
        name: "usage",
        data: {
          groups: [
            { name: "Gemini Models", buckets: [
              { id: "a", window: "weekly", remaining_fraction: 0.9953, reset_time: "2026-12-06T23:34:48Z" },
              { id: "b", window: "5h", remaining_fraction: 0.9853, reset_time: "2026-11-30T09:34:48Z" },
            ] },
            { name: "Claude and GPT models", buckets: [{ id: "c", window: "5h", remaining_fraction: 1, reset_time: "1970-01-01T00:00:00Z" }] },
          ],
        },
      },
    })
    expect(shown(parseAntigravity(reply))).toEqual(["5h 1%", "wk 0%", "3P 5h 0%"])
    expect(parseAntigravity(reply)[2]).toMatchObject({ title: "Claude & GPT · 5-hour", resets: undefined })
    expect(parseAntigravity(reply)[0]).toMatchObject({ title: "Gemini · 5-hour" })
    expect(parseAntigravity(reply)[0]?.resets).toMatch(/^Resets /)
    expect(() => parseAntigravity('{"status":"ERROR","error":"sign in first"}')).toThrow("sign in first")
    expect(() => parseAntigravity("")).toThrow("agy")
  })

  it("reads fal balance and errors", () => {
    expect(shown(parseFal('{"username":"someone","credits":{"current_balance":12.81,"currency":"USD"}}'))).toEqual(["bal $12.81"])
    expect(shown(parseFal('{"credits":{"current_balance":3,"currency":"EUR"}}'))).toEqual(["bal 3.00 EUR"])
    expect(() => parseFal('{"error":{"message":"Invalid key"}}')).toThrow("Invalid key")
  })

  it("reads the Vibe plan budget and turns missing plans into errors", () => {
    const reply = (vibeBudget: object | null) =>
      JSON.stringify({
        vibe_budget: vibeBudget,
        api_budget: { usage_percentage: 1.9, initial_budget: 30, currency: "USD", reset_at: "2027-01-01T00:00:00Z", payg_enabled: false },
        usage_percentage: 1.9,
      })
    const budget = { usage_percentage: 15.805211574, initial_budget: 300, currency: "USD", reset_at: "2027-01-01T00:00:00Z", payg_enabled: false }
    expect(shown(parseVibe(reply(budget)))).toEqual(["vibe 16%"])
    expect(parseVibe(reply(budget))[0]).toMatchObject({ title: "Vibe plan" })
    expect(parseVibe(reply(budget))[0]?.resets).toMatch(/^Resets /)
    expect(() => parseVibe(reply(null))).toThrow("Mistral billing API")
    expect(() => parseVibe(reply({ ...budget, initial_budget: 0 }))).toThrow("Mistral billing API")
    expect(() => parseVibe('{"detail":"Invalid API Key"}')).toThrow("Invalid API Key")
    expect(() => parseVibe("")).toThrow("Mistral billing API")
  })

  it("shows the year of a reset more than a week away and only weekday and time for a near one", () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date("2026-12-06T12:00:00Z"))
    const reply = (resetAt: string) =>
      JSON.stringify({ vibe_budget: { usage_percentage: 15, initial_budget: 300, reset_at: resetAt } })
    const far = parseVibe(reply("2027-01-01T00:00:00Z"))[0]?.resets
    expect(far).toContain(String(new Date("2027-01-01T00:00:00Z").getFullYear()))
    expect(parseVibe(reply("2026-12-08T00:00:00Z"))[0]?.resets).not.toMatch(/\d{4}/)
  })

  it("reads Daytona workers and wallet, keeping one half when the other is missing", () => {
    const wallet = '{"balance_cents":22500,"free_credits_balance_cents":18893,"paid_credits_balance_cents":2500,"total_spent_this_month_cents":1107}'
    const sandboxes = '{"items":[{"state":"started"},{"state":"started"}]}'
    expect(shown(parseDaytona(`sandboxes ${sandboxes}\nwallet ${wallet}\n`))).toEqual(["workers 2", "bal $213.93"])
    expect(parseDaytona(`sandboxes ${sandboxes}\nwallet ${wallet}\n`)[1]?.detail).toBe("Balance ($11.07 spent this month)")
    expect(shown(parseDaytona(`sandboxes curl: (6) Could not resolve host\nwallet ${wallet}\n`))).toEqual(["workers —", "bal $213.93"])
    expect(shown(parseDaytona(`sandboxes ${sandboxes}\nwallet Error: not logged in\n`))).toEqual(["workers 2", "bal —"])
    expect(() => parseDaytona('sandboxes {"message":"Unauthorized"}\nwallet {"error":{"message":"expired"}}\n')).toThrow("expired")
    expect(() => parseDaytona("")).toThrow("no reply from Daytona")
  })

  it("reads z.ai quota limits and turns failures into errors", () => {
    const reply = JSON.stringify({
      code: 200,
      msg: "Operation successful",
      data: {
        limits: [
          { type: "TIME_LIMIT", unit: 5, number: 1, usage: 1000, currentValue: 7, remaining: 993, percentage: 1, nextResetTime: 1798063381984, usageDetails: [] },
          { type: "TOKENS_LIMIT", unit: 3, number: 5, percentage: 18, nextResetTime: 1796409801722 },
        ],
        level: "pro",
      },
      success: true,
    })
    expect(shown(parseZai(reply))).toEqual(["5h 1%", "tok 18%"])
    expect(parseZai(reply)[1]).toMatchObject({ title: "Tokens" })
    expect(parseZai(reply)[1]?.resets).toMatch(/^Resets /)
    expect(() => parseZai(JSON.stringify({ code: 401, msg: "invalid api key", success: false }))).toThrow("invalid api key")
    expect(() => parseZai(JSON.stringify({ code: 200, msg: "ok", data: { limits: [{ type: "TOKENS_LIMIT", percentage: null }] } }))).toThrow("no usage limits from z.ai")
    expect(() => parseZai("")).toThrow("z.ai")
  })

  it("reads the generic items format and refuses anything else", () => {
    const reply = '{"items":[{"label":"5h","percent":41.6},{"label":"bal","text":"$4","detail":"Balance"}]}'
    expect(parseGeneric(reply)).toEqual([
      { label: "5h", text: "42%", percent: 42 },
      { label: "bal", text: "$4", detail: "Balance" },
    ])
    const structured = '{"items":[{"label":"wk","percent":10,"title":"Weekly","resets":"Resets Fri 03:00 PM"}]}'
    expect(parseGeneric(structured)).toEqual([{ label: "wk", text: "10%", percent: 10, title: "Weekly", resets: "Resets Fri 03:00 PM" }])
    expect(() => parseGeneric('{"usage":42}')).toThrow('{"items": [...]}')
    expect(() => parseGeneric("")).toThrow("usage command")
  })
})
