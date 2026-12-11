import { beforeEach, describe, expect, it } from "vitest"

import { viewStore } from "@/state/view"

import { selectSidebarTab, sidebarTab, thumbOffset, thumbWidth } from "./sidebar-tabs"

beforeEach(() => {
  viewStore.set("terminals")
})

describe("sidebar tabs", () => {
  it("maps views to tabs, with every other view under Agents", () => {
    expect(sidebarTab("terminals")).toBe("agents")
    expect(sidebarTab("bots")).toBe("agents")
    expect(sidebarTab("vault")).toBe("agents")
    expect(sidebarTab("tasks")).toBe("tasks")
    expect(sidebarTab("apps")).toBe("apps")
  })

  it("switches the view per tab and keeps the current one on a repeated pick", () => {
    selectSidebarTab("apps")
    expect(viewStore.get()).toBe("apps")
    selectSidebarTab("tasks")
    expect(viewStore.get()).toBe("tasks")
    viewStore.set("bots")
    selectSidebarTab("agents")
    expect(viewStore.get()).toBe("bots")
    selectSidebarTab("apps")
    selectSidebarTab("agents")
    expect(viewStore.get()).toBe("terminals")
  })

  it("sizes and moves the thumb for any number of tabs", () => {
    expect(thumbWidth(2)).toBe("calc((100% - 2px) / 2)")
    expect(thumbWidth(3)).toBe("calc((100% - 4px) / 3)")
    expect(thumbWidth(4)).toBe("calc((100% - 6px) / 4)")
    expect(thumbOffset(0)).toBe("translateX(calc(0 * (100% + 2px)))")
    expect(thumbOffset(2)).toBe("translateX(calc(2 * (100% + 2px)))")
  })
})
