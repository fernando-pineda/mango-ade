import * as v from "valibot"
import { describe, expect, it } from "vitest"

import { isClosable, pruneTabs, savedTabsSchema, tabId, tabsOf, TERMINALS, withoutTab, withTab } from "./tabs"

const AGENT = "host:1"
const CHILD = "host:2"
const OWN = { kind: "display", session: AGENT } as const
const hostOnly = (key: string) => key.startsWith("host:")

describe("agent tabs", () => {
  it("always gives an agent on a place with displays its own Display tab and nothing elsewhere", () => {
    expect(tabsOf(undefined, AGENT, hostOnly)).toEqual({ open: [OWN], active: TERMINALS })
    expect(tabsOf({ open: [], active: TERMINALS }, AGENT, hostOnly).open).toEqual([OWN])
    expect(tabsOf(undefined, "local:1", hostOnly)).toEqual({ open: [], active: TERMINALS })
    expect(tabsOf(undefined, "local:1", () => true).open).toEqual([{ kind: "display", session: "local:1" }])
  })

  it("never opens a display tab for a session without a display", () => {
    const local = tabsOf(undefined, "local:1", hostOnly)
    expect(withTab(local, { kind: "display", session: "local:3" }, hostOnly)).toBe(local)
  })

  it("keeps the agent's own Display tab open and closes a child's", () => {
    const child = { kind: "display", session: CHILD } as const
    const tabs = withTab(tabsOf(undefined, AGENT, hostOnly), child, hostOnly)
    expect(isClosable(OWN, AGENT)).toBe(false)
    expect(isClosable(child, AGENT)).toBe(true)
    expect(withoutTab({ ...tabs, active: tabId(OWN) }, tabId(OWN), AGENT)).toEqual({ ...tabs, active: tabId(OWN) })
    expect(withoutTab(tabs, tabId(child), AGENT)).toEqual({ open: [OWN], active: tabId(OWN) })
  })

  it("prunes the display tab of a gone child", () => {
    const child = { kind: "display", session: CHILD } as const
    const tabs = withTab(tabsOf(undefined, AGENT, hostOnly), child, hostOnly)
    const pruned = pruneTabs(tabs, (key) => key === CHILD)
    expect(pruned.open.map(tabId)).not.toContain(tabId(child))
    expect(pruned.active).toBe(TERMINALS)
  })

  it("survives a restart through the saved workspace and accepts a workspace saved without tabs", () => {
    const saved = { [AGENT]: withTab(tabsOf(undefined, AGENT, hostOnly), { kind: "display", session: CHILD }, hostOnly) }
    expect(v.parse(savedTabsSchema, JSON.parse(JSON.stringify(saved)))).toEqual(saved)
    expect(v.parse(savedTabsSchema, undefined)).toEqual({})
  })

  it("turns a saved Browser tab into the Display tab of the same session", () => {
    const saved = {
      [AGENT]: {
        open: [
          { kind: "display", session: AGENT },
          { kind: "browser", session: AGENT },
          { kind: "browser", session: CHILD },
        ],
        active: `browser:${CHILD}`,
      },
    }
    expect(v.parse(savedTabsSchema, saved)).toEqual({
      [AGENT]: { open: [OWN, { kind: "display", session: CHILD }], active: `display:${CHILD}` },
    })
  })
})
