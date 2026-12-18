import { beforeEach, describe, expect, it } from "vitest"

import { agentsViewStore, closeSettings, toggleView, viewStore } from "./view"

beforeEach(() => {
  agentsViewStore.set("terminals")
  viewStore.set("terminals")
})

describe("agents view memory", () => {
  it("remembers the last Agents view while other views are open", () => {
    viewStore.set("bots")
    viewStore.set("scheduled")
    viewStore.set("design")
    viewStore.set("vault")
    viewStore.set("settings")
    expect(agentsViewStore.get()).toBe("bots")
    viewStore.set("terminals")
    viewStore.set("apps")
    expect(agentsViewStore.get()).toBe("terminals")
  })

  it.each(["bots", "terminals"] as const)("toggling Vault off returns to %s", (origin) => {
    viewStore.set(origin)
    toggleView("vault")
    expect(viewStore.get()).toBe("vault")
    toggleView("vault")
    expect(viewStore.get()).toBe(origin)
  })

  it("toggling Settings off returns to the last Agents view", () => {
    viewStore.set("bots")
    toggleView("settings")
    expect(viewStore.get()).toBe("settings")
    toggleView("settings")
    expect(viewStore.get()).toBe("bots")
  })

  it("closing Settings still returns to the workspace view it came from", () => {
    viewStore.set("scheduled")
    viewStore.set("settings")
    closeSettings()
    expect(viewStore.get()).toBe("scheduled")
  })
})
