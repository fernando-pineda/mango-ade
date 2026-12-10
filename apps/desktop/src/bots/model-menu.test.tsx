import { renderToStaticMarkup } from "react-dom/server"
import { beforeEach, describe, expect, it, vi } from "vitest"

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn(() => new Promise(() => {})) }))

import { ModelSettingsPanel } from "@/components/application/ai-chat/ai-chat-menus"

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
