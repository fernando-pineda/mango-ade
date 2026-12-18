// @vitest-environment jsdom
import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { renderToStaticMarkup } from "react-dom/server"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

import examples from "../../../../crates/mango-widgets/fixtures/examples.json"

import { supportedSizes, type Json, type JsonObject } from "./schema"
import { formatTimer, greed, sparklinePoints, WidgetRenderer } from "./widget-renderer"

const EXAMPLES = examples as unknown as Record<string, JsonObject>

function example(name: string): JsonObject {
  const spec = EXAMPLES[name]
  if (spec === undefined) throw new Error(name)
  return spec
}

function markup(spec: JsonObject, size: "small" | "medium" | "large") {
  return renderToStaticMarkup(<WidgetRenderer size={size} spec={spec} />)
}

let root: Root | null = null
let host: HTMLDivElement | null = null

function mount(spec: JsonObject, size: "small" | "medium" | "large", onAction: (action: JsonObject) => void) {
  host = document.createElement("div")
  document.body.append(host)
  root = createRoot(host)
  act(() => {
    root?.render(<WidgetRenderer size={size} spec={spec} onAction={onAction} />)
  })
  return host
}

describe("WidgetRenderer", () => {
  beforeEach(() => {
    Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true)
    vi.useFakeTimers()
    vi.setSystemTime(new Date("2026-12-14T19:00:00Z"))
  })

  afterEach(() => {
    act(() => {
      root?.unmount()
    })
    host?.remove()
    root = null
    host = null
    vi.useRealTimers()
  })

  it.each(Object.keys(EXAMPLES))("renders %s at every size it supports", (name) => {
    const spec = example(name)
    for (const size of supportedSizes(spec)) {
      const html = markup(spec, size)
      expect(html).toContain(`data-widget-size="${size}"`)
      expect(html).not.toContain("{{")
    }
  })

  it("renders the next meeting with a live countdown and a join link", () => {
    const html = markup(example("next-meeting"), "medium")
    expect(html).toContain("Design review")
    expect(html).toContain("2:00:00")
    expect(html).toContain('data-widget-action="open_url"')
    expect(html).toContain("linear-gradient(135deg")
    const large = markup(example("next-meeting"), "large")
    expect(large).toContain("Bring the Q1 widget mocks")
    expect(large).toContain('data-widget-action="open_bot"')
  })

  it("draws the launch countdown dots and the task checklist from state", () => {
    const html = markup(example("launch-countdown"), "medium")
    expect(html.match(/data-dot="filled"/g)).toHaveLength(17)
    expect(html.match(/data-dot="empty"/g)).toHaveLength(13)
    expect(html.match(/role="checkbox"/g)).toHaveLength(3)
    expect(html).toContain('aria-checked="true" aria-label="Freeze the release branch"')
  })

  it("draws signups as labelled bars and a sparkline on the small size", () => {
    const html = markup(example("weekly-signups"), "medium")
    expect(html).toContain("1284")
    expect(html).toContain('data-widget-node="bar_chart"')
    expect(html).toContain(">W<")
    expect(markup(example("weekly-signups"), "small")).toContain('data-widget-node="sparkline"')
  })

  it("sends resolved actions when the owner taps buttons and toggles", () => {
    const onAction = vi.fn()
    const element = mount(example("pickleball"), "small", onAction)
    const plus = [...element.querySelectorAll<HTMLButtonElement>('[data-widget-action="increment"]')].find((button) => button.textContent === "+1")
    act(() => {
      plus?.click()
    })
    expect(onAction).toHaveBeenCalledWith({ type: "increment", path: "home", delta: 1 })

    act(() => {
      root?.render(<WidgetRenderer size="medium" spec={example("launch-countdown")} onAction={onAction} />)
    })
    const second = element.querySelectorAll<HTMLButtonElement>('[role="checkbox"]')[1]
    act(() => {
      second?.click()
    })
    expect(onAction).toHaveBeenLastCalledWith({ type: "toggle_state", path: "tasks.1.done" })

    act(() => {
      root?.render(<WidgetRenderer size="medium" spec={example("airmail")} onAction={onAction} />)
    })
    const drafts = element.querySelectorAll<HTMLButtonElement>('[data-widget-action="open_bot"]')
    expect(drafts).toHaveLength(3)
    act(() => {
      drafts[1]?.click()
    })
    expect(onAction).toHaveBeenLastCalledWith({ type: "open_bot", prompt: 'Draft a reply to Stripe about "Your payout is on the way"' })
  })

  it("keeps buttons inert without an action handler", () => {
    expect(markup(example("pickleball"), "small")).toContain("disabled")
  })

  it("ticks timers once a second", () => {
    const element = mount(example("next-meeting"), "medium", vi.fn())
    expect(element.textContent).toContain("2:00:00")
    act(() => {
      vi.advanceTimersByTime(1000)
    })
    expect(element.textContent).toContain("1:59:59")
  })

  it("formats SwiftUI timer styles", () => {
    const now = Date.parse("2026-12-14T19:00:00Z")
    expect(formatTimer("timer", now + 65_000, now)).toBe("1:05")
    expect(formatTimer("timer", now - 3_725_000, now)).toBe("1:02:05")
    expect(formatTimer("relative", now + 2 * 86_400_000 + 3_600_000, now)).toBe("2 days, 1 hr")
    expect(formatTimer("relative", now + 135 * 60_000, now)).toBe("2 hr, 15 min")
  })

  it("lets spacers and dividers stretch their stacks like SwiftUI", () => {
    const text: Json = { type: "text", content: "a" }
    expect(greed({ type: "vstack", children: [text, { type: "spacer" }] })).toEqual({ x: false, y: true })
    expect(greed({ type: "vstack", children: [text, { type: "divider" }] })).toEqual({ x: true, y: false })
    expect(greed({ type: "hstack", children: [{ type: "vstack", children: [{ type: "spacer" }] }] })).toEqual({ x: false, y: true })
    expect(greed({ type: "box", expand: true, child: text })).toEqual({ x: true, y: true })
    expect(sparklinePoints([1, 3], 100, 40)).toEqual([
      [0, 40],
      [100, 0],
    ])
  })

  it("highlights today and clears the week when the local week rolls over while it is open", () => {
    vi.setSystemTime(new Date("2026-12-21T05:59:30Z"))
    const monday = Date.parse("2026-12-21T06:00:00Z")
    const spec: JsonObject = {
      title: "Pills",
      timezone: "America/Merida",
      layout: {
        type: "repeat",
        items: "state.taken",
        direction: "horizontal",
        child: { type: "vstack", children: [{ type: "text", content: "{{index}}:{{item}}" }, { type: "text", content: "*", when: { path: "index", equals_path: "now.weekday" } }] },
      },
      state: { taken: [true, true, true, true, true, true, true] },
      reset: { every: "week", state: { taken: [false, false, false, false, false, false, false] }, upcoming: [monday, monday + 7 * 86_400_000] },
    }
    const view = mount(spec, "medium", () => undefined)
    expect(view.textContent).toBe("0:true1:true2:true3:true4:true5:true6:true*")
    act(() => {
      vi.advanceTimersByTime(30_000)
    })
    expect(view.textContent).toBe("0:false*1:false2:false3:false4:false5:false6:false")
  })

})
