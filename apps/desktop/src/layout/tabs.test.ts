import * as v from "valibot"
import { describe, expect, it } from "vitest"

import { nextBrowserTab, pruneTabs, savedTabsSchema, selectedTab, tabId, tabsOf, TERMINALS, withoutTab, withTab } from "./tabs"

const AGENT = "host:1"
const CHILD = "host:2"
const LOCAL = "local:1"
const hostOnly = (key: string) => key.startsWith("host:")

describe("agent tabs", () => {
  it("starts with no open tabs even on places with display support", () => {
    expect(tabsOf(undefined, hostOnly)).toEqual({ open: [], active: TERMINALS })
    expect(tabsOf({ open: [], active: TERMINALS }, hostOnly)).toEqual({ open: [], active: TERMINALS })
    expect(tabsOf(undefined, () => true)).toEqual({ open: [], active: TERMINALS })
  })

  it("filters out browser tabs when display support is unavailable while keeping terminal tabs", () => {
    const stored = {
      open: [
        { kind: "browser" as const, session: LOCAL },
        { kind: "terminal" as const, session: LOCAL },
      ],
      active: `browser:${LOCAL}`,
    }
    expect(tabsOf(stored, hostOnly)).toEqual({
      open: [{ kind: "terminal", session: LOCAL }],
      active: TERMINALS,
    })
  })

  it("opens terminal tabs anywhere and browser tabs only where displays exist", () => {
    const empty = tabsOf(undefined, hostOnly)
    const localTerminal = { kind: "terminal", session: "local:3" } as const
    const localBrowser = { kind: "browser", session: "local:3" } as const
    const hostBrowser = { kind: "browser", session: AGENT } as const

    expect(withTab(empty, localBrowser, hostOnly)).toBe(empty)

    const withTerm = withTab(empty, localTerminal, hostOnly)
    expect(withTerm).toEqual({ open: [localTerminal], active: tabId(localTerminal) })

    const withBoth = withTab(withTerm, hostBrowser, hostOnly)
    expect(withBoth).toEqual({ open: [localTerminal, hostBrowser], active: tabId(hostBrowser) })

    const refocused = withTab(withBoth, localTerminal, hostOnly)
    expect(refocused).toEqual({ open: [localTerminal, hostBrowser], active: tabId(localTerminal) })
    expect(withTab(refocused, localTerminal, hostOnly)).toBe(refocused)
  })

  it("allows a session to have both a terminal tab and a browser tab", () => {
    const term = { kind: "terminal", session: AGENT } as const
    const browser = { kind: "browser", session: AGENT } as const
    const tabs = withTab(withTab(tabsOf(undefined, hostOnly), term, hostOnly), browser, hostOnly)
    expect(tabs).toEqual({ open: [term, browser], active: tabId(browser) })
  })

  it("opens multiple distinct browser tabs per session and persists them", () => {
    const empty = tabsOf(undefined, hostOnly)
    const first = { kind: "browser" as const, session: AGENT, tab: nextBrowserTab(empty) }
    const withFirst = withTab(empty, first, hostOnly)
    const second = { kind: "browser" as const, session: AGENT, tab: nextBrowserTab(withFirst) }
    const withBoth = withTab(withFirst, second, hostOnly)

    expect(first.tab).toBe(1)
    expect(second.tab).toBe(2)
    expect(withBoth).toEqual({ open: [first, second], active: `browser:${AGENT}:2` })
    expect(withoutTab(withBoth, tabId(second))).toEqual({ open: [first], active: `browser:${AGENT}:1` })
    expect(v.parse(savedTabsSchema, JSON.parse(JSON.stringify({ [AGENT]: withBoth })))).toEqual({ [AGENT]: withBoth })
  })

  it("treats every open tab as closable and shifts active focus left on close", () => {
    const first = { kind: "browser", session: AGENT } as const
    const second = { kind: "terminal", session: CHILD } as const
    const tabs = withTab(withTab(tabsOf(undefined, hostOnly), first, hostOnly), second, hostOnly)

    const afterSecond = withoutTab(tabs, tabId(second))
    expect(afterSecond).toEqual({ open: [first], active: tabId(first) })

    const afterFirst = withoutTab(afterSecond, tabId(first))
    expect(afterFirst).toEqual({ open: [], active: TERMINALS })
    expect(withoutTab(afterFirst, TERMINALS)).toBe(afterFirst)
  })

  it("keeps active tab when closing a different tab", () => {
    const first = { kind: "browser", session: AGENT } as const
    const second = { kind: "terminal", session: CHILD } as const
    const tabs = selectedTab(withTab(withTab(tabsOf(undefined, hostOnly), first, hostOnly), second, hostOnly), tabId(first))
    expect(withoutTab(tabs, tabId(second))).toEqual({ open: [first], active: tabId(first) })
  })

  it("prunes gone terminal and browser tabs and resets active when the active tab is gone", () => {
    const ownBrowser = { kind: "browser", session: AGENT } as const
    const childTerm = { kind: "terminal", session: CHILD } as const
    const tabs = withTab(withTab(tabsOf(undefined, hostOnly), ownBrowser, hostOnly), childTerm, hostOnly)
    const pruned = pruneTabs(tabs, (key) => key === CHILD)
    expect(pruned).toEqual({ open: [ownBrowser], active: TERMINALS })
    expect(pruneTabs(pruned, () => false)).toBe(pruned)
  })

  it("survives a restart through the saved workspace and accepts a workspace saved without tabs", () => {
    const saved = {
      [AGENT]: withTab(
        withTab(tabsOf(undefined, hostOnly), { kind: "terminal", session: CHILD }, hostOnly),
        { kind: "browser", session: AGENT },
        hostOnly,
      ),
    }
    expect(v.parse(savedTabsSchema, JSON.parse(JSON.stringify(saved)))).toEqual(saved)
    expect(v.parse(savedTabsSchema, undefined)).toEqual({})
  })

  it("migrates saved display tabs and active display prefix to browser without dropping terminal tabs", () => {
    const saved = {
      [AGENT]: {
        open: [
          { kind: "display", session: AGENT },
          { kind: "browser", session: AGENT },
          { kind: "terminal", session: AGENT },
          { kind: "display", session: CHILD },
        ],
        active: `display:${CHILD}`,
      },
    }
    expect(v.parse(savedTabsSchema, saved)).toEqual({
      [AGENT]: {
        open: [
          { kind: "browser", session: AGENT },
          { kind: "terminal", session: AGENT },
          { kind: "browser", session: CHILD },
        ],
        active: `browser:${CHILD}`,
      },
    })
  })
})