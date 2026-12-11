import { renderToStaticMarkup } from "react-dom/server"
import { beforeEach, describe, expect, it } from "vitest"

import { viewStore } from "@/state/view"

import { SidebarTabs, selectSidebarTab, sidebarTab, thumbOffset, thumbWidth } from "./sidebar-tabs"

beforeEach(() => {
  viewStore.set("terminals")
})

describe("sidebar tabs", () => {
  it("renders Agents, Tasks, Apps and Design in that order", () => {
    const html = renderToStaticMarkup(<SidebarTabs />)
    const order = ["agents", "tasks", "apps", "design"].map((tab) => html.indexOf(`data-sidebar-tab="${tab}"`))
    expect(order.every((index) => index >= 0)).toBe(true)
    expect(order).toEqual([...order].sort((left, right) => left - right))
  })

  it("renders icon-only tabs with accessible labels", () => {
    const html = renderToStaticMarkup(<SidebarTabs />)
    for (const [tab, label] of [
      ["agents", "Agents"],
      ["tasks", "Tasks"],
      ["apps", "Apps"],
      ["design", "Design"],
    ] as const) {
      expect(html).toMatch(new RegExp(`<button(?=[^>]*data-sidebar-tab="${tab}")(?=[^>]*aria-label="${label}")(?=[^>]*title="${label}")[^>]*>`))
      expect(html).not.toContain(`>${label}<`)
    }
  })

  it("maps views to tabs, with every other view under Agents", () => {
    expect(sidebarTab("terminals")).toBe("agents")
    expect(sidebarTab("bots")).toBe("agents")
    expect(sidebarTab("vault")).toBe("agents")
    expect(sidebarTab("tasks")).toBe("tasks")
    expect(sidebarTab("apps")).toBe("apps")
    expect(sidebarTab("design")).toBe("design")
  })

  it("switches the view per tab and keeps the current one on a repeated pick", () => {
    selectSidebarTab("apps")
    expect(viewStore.get()).toBe("apps")
    selectSidebarTab("design")
    expect(viewStore.get()).toBe("design")
    const design = renderToStaticMarkup(<SidebarTabs />)
    expect(design).toMatch(/<button(?=[^>]*aria-controls="sidebar-panel-design")(?=[^>]*aria-selected="true")[^>]*>/)
    selectSidebarTab("tasks")
    expect(viewStore.get()).toBe("tasks")
    viewStore.set("bots")
    selectSidebarTab("agents")
    expect(viewStore.get()).toBe("bots")
    selectSidebarTab("design")
    selectSidebarTab("agents")
    expect(viewStore.get()).toBe("terminals")
  })

  it("sizes and moves the thumb for any number of tabs", () => {
    expect(thumbWidth(2)).toBe("calc((100% - 2px) / 2)")
    expect(thumbWidth(3)).toBe("calc((100% - 4px) / 3)")
    expect(thumbWidth(4)).toBe("calc((100% - 6px) / 4)")
    expect(thumbOffset(0)).toBe("translateX(calc(0 * (100% + 2px)))")
    expect(thumbOffset(3)).toBe("translateX(calc(3 * (100% + 2px)))")
  })
})
