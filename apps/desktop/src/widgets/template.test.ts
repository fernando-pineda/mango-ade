import { describe, expect, it } from "vitest"

import cases from "../../../../crates/mango-widgets/fixtures/eval-cases.json"

import type { Json, JsonObject } from "./schema"
import { applyAction, numberOf, render, series, visible, WidgetActionError } from "./template"

function json(value: unknown): Json {
  return value as Json
}

describe("widget templates and actions", () => {
  it.each(cases.render)("renders $template like the daemon and the Home Screen", (entry) => {
    const scope = { state: json(entry.state), data: json(entry.data), item: "item" in entry ? json(entry.item) : undefined, index: "index" in entry ? entry.index : undefined }
    expect(render(entry.template, scope)).toBe(entry.expect)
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

  it("leaves navigation actions without a state change", () => {
    expect(applyAction({ a: 1 }, { type: "open_bot", prompt: "hi" })).toEqual({ state: { a: 1 }, changed: false })
  })
})
