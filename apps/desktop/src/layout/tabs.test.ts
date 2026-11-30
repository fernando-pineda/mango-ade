import * as v from "valibot"
import { describe, expect, it } from "vitest"

import { pruneTabs, savedTabsSchema, tabId, tabsOf, TERMINALS, withoutTab, withTab } from "./tabs"

const AGENT = "host:1"
const CHILD = "host:2"

describe("agent tabs", () => {
  it("gives a Host agent its display and browser tabs and a Local agent none", () => {
    expect(tabsOf(undefined, AGENT)).toEqual({
      open: [
        { kind: "display", session: AGENT },
        { kind: "browser", session: AGENT },
      ],
      active: TERMINALS,
    })
    expect(tabsOf(undefined, "local:1")).toEqual({ open: [], active: TERMINALS })
  })

  it("never opens a display tab for a Local session", () => {
    const local = tabsOf(undefined, "local:1")
    expect(withTab(local, { kind: "display", session: "local:3" })).toBe(local)
  })

  it("activates the tab on the left when the active tab closes", () => {
    const tabs = tabsOf(undefined, AGENT)
    const browser = tabId({ kind: "browser", session: AGENT })
    const display = tabId({ kind: "display", session: AGENT })
    expect(withoutTab({ ...tabs, active: browser }, browser).active).toBe(display)
    expect(withoutTab({ ...tabs, active: display }, display).active).toBe(TERMINALS)
  })

  it("reopens a closed tab and activates it", () => {
    const display = { kind: "display", session: AGENT } as const
    const closed = withoutTab(tabsOf(undefined, AGENT), tabId(display))
    expect(withTab(closed, display)).toEqual({
      open: [{ kind: "browser", session: AGENT }, display],
      active: tabId(display),
    })
  })

  it("prunes the display tab of a gone child", () => {
    const child = { kind: "display", session: CHILD } as const
    const tabs = withTab(tabsOf(undefined, AGENT), child)
    const pruned = pruneTabs(tabs, (key) => key === CHILD)
    expect(pruned.open.map(tabId)).not.toContain(tabId(child))
    expect(pruned.active).toBe(TERMINALS)
  })

  it("survives a restart through the saved workspace and accepts a workspace saved without tabs", () => {
    const saved = { [AGENT]: withTab(tabsOf(undefined, AGENT), { kind: "display", session: CHILD }) }
    expect(v.parse(savedTabsSchema, JSON.parse(JSON.stringify(saved)))).toEqual(saved)
    expect(v.parse(savedTabsSchema, undefined)).toEqual({})
  })
})
