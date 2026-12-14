import { renderToStaticMarkup } from "react-dom/server"
import { beforeEach, describe, expect, it, vi } from "vitest"

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn(() => new Promise(() => {})) }))

import { filterModels, ModelSettingsPanel } from "@/components/application/ai-chat/ai-chat-menus"

import type { SessionOptions } from "./ipc"
import { BotModelMenu } from "./model-menu"
import { sessionOptionsStore } from "./session-options"

const OPTIONS: SessionOptions = {
  models: [
    { id: "demo-small", name: "Demo small", description: null },
    { id: "demo-large", name: "Demo large", description: "Thinks longer" },
  ],
  model: "demo-large",
  efforts: [
    { id: "low", name: "Low", description: null },
    { id: "high", name: "High", description: null },
  ],
  effort: "high",
}

const noop = () => {}

function panel(options: SessionOptions) {
  return renderToStaticMarkup(
    <ModelSettingsPanel
      effort={options.effort}
      efforts={options.efforts}
      model={options.model}
      models={options.models}
      onEffortChange={noop}
      onModelChange={noop}
    />,
  )
}

describe("BotModelMenu", () => {
  beforeEach(() => {
    sessionOptionsStore.set({})
  })

  it("shows the active model and effort the agent reports in the composer", () => {
    sessionOptionsStore.set({ "host:3": OPTIONS })
    const html = renderToStaticMarkup(<BotModelMenu bot={3} busy={false} place="host" provider="demo" />)
    expect(html).toContain("data-model-menu")
    expect(html).toContain("Demo large · High")
  })

  it("shows only the model when the agent offers no effort", () => {
    sessionOptionsStore.set({ "host:3": { ...OPTIONS, efforts: [], effort: null } })
    const html = renderToStaticMarkup(<BotModelMenu bot={3} busy={false} place="host" provider="demo" />)
    expect(html).toContain("Demo large")
    expect(html).not.toContain("·")
  })

  it("renders nothing before the options load or when the agent offers none", () => {
    expect(renderToStaticMarkup(<BotModelMenu bot={3} busy={false} place="host" provider="demo" />)).toBe("")
    sessionOptionsStore.set({ "host:3": { models: [], model: null, efforts: [], effort: null } })
    expect(renderToStaticMarkup(<BotModelMenu bot={3} busy={false} place="host" provider="demo" />)).toBe("")
  })
})

describe("ModelSettingsPanel", () => {
  it("lists every model the agent offers with the active one checked and an effort slider", () => {
    const html = panel(OPTIONS)
    expect(html).toContain('data-model-option="demo-small"')
    expect(html).toContain('aria-checked="true" title="Thinks longer" data-model-option="demo-large"')
    expect(html).toContain("data-effort-section")
    expect(html).toContain("Effort")
    expect(html).toContain("High")
  })

  it("hides the effort section when the agent offers no effort", () => {
    const html = panel({ ...OPTIONS, efforts: [], effort: null })
    expect(html).toContain("Models")
    expect(html).not.toContain("data-effort-section")
  })

  it("shows only the effort section when the agent offers efforts but no models", () => {
    const html = panel({ ...OPTIONS, models: [], model: null })
    expect(html).not.toContain("Models")
    expect(html).toContain("data-effort-section")
  })
})

const MANY: SessionOptions["models"] = [
  { id: "cloud-a/global.vendor.large-5", name: "Cloud A / Global Vendor Large 5", description: null },
  { id: "cloud-a/eu.vendor.small-5", name: "Cloud A / EU Vendor Small 5", description: "Fast replies" },
  { id: "hub/free-model", name: "Hub / Free Model", description: null },
]

describe("filterModels", () => {
  it("returns every model for an empty or blank query", () => {
    expect(filterModels(MANY, "")).toEqual(MANY)
    expect(filterModels(MANY, "   ")).toEqual(MANY)
  })

  it("matches case-insensitively on the name, the id and the description", () => {
    expect(filterModels(MANY, "HUB").map((option) => option.id)).toEqual(["hub/free-model"])
    expect(filterModels(MANY, "eu.vendor").map((option) => option.id)).toEqual(["cloud-a/eu.vendor.small-5"])
    expect(filterModels(MANY, "fast").map((option) => option.id)).toEqual(["cloud-a/eu.vendor.small-5"])
  })

  it("requires every token to match, in any order", () => {
    expect(filterModels(MANY, "small cloud").map((option) => option.id)).toEqual(["cloud-a/eu.vendor.small-5"])
    expect(filterModels(MANY, "large hub")).toEqual([])
  })
})

describe("ModelSettingsPanel search", () => {
  it("offers a search box above a list that hides its scrollbar", () => {
    const html = panel({ ...OPTIONS, models: MANY })
    expect(html).toContain('aria-label="Search models"')
    expect(html).toContain('placeholder="Search models..."')
    expect(html).toContain("[scrollbar-width:none]")
    expect(html).toContain("[&amp;::-webkit-scrollbar]:hidden")
    expect(html).not.toContain("data-model-empty")
    expect(html).not.toContain("Clear search")
  })

  it("does not render the search box when the agent offers no models", () => {
    expect(panel({ ...OPTIONS, models: [], model: null })).not.toContain("Search models")
  })
})
