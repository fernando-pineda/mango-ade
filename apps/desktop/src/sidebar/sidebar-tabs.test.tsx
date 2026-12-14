import { renderToStaticMarkup } from "react-dom/server"
import { beforeEach, describe, expect, it } from "vitest"

import { shownBotStore } from "@/bots/store"
import { agentsViewStore, toggleView, viewStore } from "@/state/view"

import { SidebarTabs, selectSidebarTab, sidebarTab, sidebarTabs, thumbOffset, thumbWidth } from "./sidebar-tabs"

beforeEach(() => {
  shownBotStore.set(null)
  agentsViewStore.set("terminals")
  viewStore.set("terminals")
})

describe("sidebar tabs", () => {
  it("renders Agents, Tasks, Apps, Design and Live Control in that order", () => {
    const html = renderToStaticMarkup(<SidebarTabs />)
    const order = ["agents", "tasks", "apps", "design", "live"].map((tab) => html.indexOf(`data-sidebar-tab="${tab}"`))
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
      ["live", "Live Control"],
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
    expect(sidebarTab("live-control")).toBe("live")
  })

  it("leaves Live Control out on mobile", () => {
    expect(sidebarTabs(true).map((tab) => tab.id)).toEqual(["agents", "tasks", "apps", "design"])
    expect(sidebarTabs(false).map((tab) => tab.id)).toContain("live")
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
  })

  it.each(["tasks", "apps", "design"] as const)("restores the persistent agent chat after a round trip through %s", (tab) => {
    viewStore.set("bots")
    selectSidebarTab(tab)
    expect(viewStore.get()).not.toBe("bots")
    selectSidebarTab("agents")
    expect(viewStore.get()).toBe("bots")
  })

  it.each(["tasks", "apps", "design"] as const)("restores the terminals workspace after a round trip through %s", (tab) => {
    viewStore.set("bots")
    viewStore.set("terminals")
    selectSidebarTab(tab)
    selectSidebarTab("agents")
    expect(viewStore.get()).toBe("terminals")
  })

  it("restores the last Agents view after a round trip through Vault and another tab", () => {
    viewStore.set("bots")
    toggleView("vault")
    selectSidebarTab("tasks")
    selectSidebarTab("agents")
    expect(viewStore.get()).toBe("bots")
  })

  it("leaves Vault for the last Agents view when its tab is picked", () => {
    viewStore.set("bots")
    toggleView("vault")
    selectSidebarTab("agents")
    expect(viewStore.get()).toBe("bots")
  })

  it("keeps the same shown agent across the round trip", () => {
    shownBotStore.set({ place: "local", bot: 7 })
    viewStore.set("bots")
    selectSidebarTab("apps")
    selectSidebarTab("agents")
    expect(shownBotStore.get()).toEqual({ place: "local", bot: 7 })
  })

  it("sizes and moves the thumb for any number of tabs", () => {
    expect(thumbWidth(2)).toBe("calc((100% - 2px) / 2)")
    expect(thumbWidth(3)).toBe("calc((100% - 4px) / 3)")
    expect(thumbWidth(4)).toBe("calc((100% - 6px) / 4)")
    expect(thumbOffset(0)).toBe("translateX(calc(0 * (100% + 2px)))")
    expect(thumbOffset(3)).toBe("translateX(calc(3 * (100% + 2px)))")
  })
})
