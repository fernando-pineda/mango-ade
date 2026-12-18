import { describe, expect, it } from "vitest"

import cases from "../../../../crates/mango-widgets/fixtures/eval-cases.json"

import type { Json, JsonObject } from "./schema"
import { applyAction, nowScope, numberOf, render, rollSpec, series, usesClock, visible, WidgetActionError, type Scope } from "./template"

function json(value: unknown): Json {
  return value as Json
}

type Clock = { at_ms: number; timezone: string }

function scopeOf(entry: { state: unknown; data: unknown; item?: unknown; index?: number; now?: Clock }): Scope {
  return {
    state: json(entry.state),
    data: json(entry.data),
    item: entry.item === undefined ? undefined : json(entry.item),
    index: entry.index,
    now: entry.now === undefined ? undefined : nowScope(entry.now.at_ms, entry.now.timezone),
  }
}

describe("widget templates and actions", () => {
  it.each(cases.render)("renders $template like the daemon and the Home Screen", (entry) => {
    expect(render(entry.template, scopeOf(entry))).toBe(entry.expect)
  })

  it.each(cases.now)("reads the calendar at $at_ms in $timezone like the daemon and the Home Screen", (entry) => {
    expect(nowScope(entry.at_ms, entry.timezone)).toEqual(entry.expect)
  })

  it.each(cases.when)("evaluates when $when like the daemon and the Home Screen", (entry) => {
    expect(visible({ type: "text", when: json(entry.when) }, scopeOf(entry))).toBe(entry.expect)
  })

  it.each(cases.roll)("rolls reset state at $at_ms like the daemon and the Home Screen", (entry) => {
    const spec = json(entry.spec) as JsonObject
    const rolled = rollSpec(spec, entry.at_ms)
    expect(rolled !== spec).toBe(entry.rolled)
    expect(rolled.state).toEqual(entry.expect)
  })

  it("keeps the passed boundaries out of a rolled copy so a later tap survives", () => {
    const spec: JsonObject = { state: { taken: true }, reset: { every: "day", state: { taken: false }, upcoming: [10, 20, 30] } }
    const rolled = rollSpec(spec, 25)
    expect(rolled.reset).toEqual({ every: "day", state: { taken: false }, upcoming: [30], last_at: 20 })
    const tapped = { ...rolled, state: { taken: true } }
    expect(rollSpec(tapped, 29)).toBe(tapped)
  })

  it.each(cases.apply)("applies $action.type to $state like the daemon and the Home Screen", (entry) => {
    const run = () => applyAction(json(entry.state), json(entry.action) as JsonObject)
    if ("error" in entry && entry.error) expect(run).toThrow(WidgetActionError)
    else expect(run().state).toEqual(entry.expect)
  })

  it("reads numbers, series and conditions from paths and templates", () => {
    const scope = { state: { view: "week" }, data: { done: 17, counts: [1, 2] } }
    expect(numberOf("{{data.done}}", scope)).toBe(17)
    expect(numberOf("{{data.missing}}", scope)).toBeNull()
    expect(series("data.counts", scope)).toEqual([1, 2])
    expect(visible({ type: "text", when: { path: "state.view", equals: "week" } }, scope)).toBe(true)
    expect(visible({ type: "text", when: { path: "state.view", equals: "week", not: true } }, scope)).toBe(false)
    expect(visible({ type: "text", when: { path: "data.missing" } }, scope)).toBe(false)
  })

  it("ticks only for widgets that read the clock or reset", () => {
    const text = (content: string): JsonObject => ({ layout: { type: "text", content } })
    expect(usesClock(text("Buy now."))).toBe(false)
    expect(usesClock(text("{{ now.date }}"))).toBe(true)
    expect(usesClock({ layout: { type: "text", content: "x", when: { path: "now.hour" } } })).toBe(true)
    expect(usesClock({ layout: { type: "text", content: "x" }, url: "https://example.com/{{now.date}}" })).toBe(true)
    expect(usesClock({ layout: { type: "text", content: "x" }, reset: { every: "day", state: { a: 0 } } })).toBe(true)
  })

  it("leaves navigation actions without a state change", () => {
    expect(applyAction({ a: 1 }, { type: "open_bot", prompt: "hi" })).toEqual({ state: { a: 1 }, changed: false })
  })
})
