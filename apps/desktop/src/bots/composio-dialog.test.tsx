import { renderToStaticMarkup } from "react-dom/server"
import { describe, expect, it } from "vitest"

import { historyToUi } from "./chunks"
import { formatSchedule, sortIntegrations, validateParamsJson, type ComposioIntegration } from "./composio-tasks"
import type { StoredHistory } from "./ipc"
import { AssistantParts } from "./parts"
import { ProviderIcon } from "./provider-icon"

function makeIntegration(overrides: Partial<ComposioIntegration> & { toolkit: string; label: string }): ComposioIntegration {
  return {
    logo: null,
    description: null,
    category: null,
    detectedFrom: [],
    state: "disconnected",
    connectedAccountId: null,
    authConfigId: null,
    ...overrides,
  }
}

describe("composio task helpers", () => {
  it("formats schedule intervals in readable labels", () => {
    expect(formatSchedule(0)).toBe("Manual")
    expect(formatSchedule(300)).toBe("Cada 5 min")
    expect(formatSchedule(3600)).toBe("Cada hora")
    expect(formatSchedule(21600)).toBe("Cada 6 h")
    expect(formatSchedule(86400)).toBe("Diaria")
  })

  it("validates JSON object parameters", () => {
    expect(validateParamsJson("")).toBeNull()
    expect(validateParamsJson('{"owner":"mango"}')).toBeNull()
    expect(validateParamsJson("[1,2]")).toContain("objeto JSON")
    expect(validateParamsJson("{broken")).toContain("JSON inválido")
  })

  it("sorts connected first, then pending, then host-detected, then alphabetically", () => {
    const sorted = sortIntegrations([
      makeIntegration({ toolkit: "zendesk", label: "Zendesk" }),
      makeIntegration({ toolkit: "slack", label: "Slack", detectedFrom: ["slack (Local)"] }),
      makeIntegration({ toolkit: "notion", label: "Notion", state: "connected" }),
      makeIntegration({ toolkit: "asana", label: "Asana" }),
      makeIntegration({ toolkit: "linear", label: "Linear", state: "pending" }),
      makeIntegration({ toolkit: "github", label: "GitHub", state: "connected", detectedFrom: ["github (Local)"] }),
    ])
    expect(sorted.map((item) => item.toolkit)).toEqual([
      "github",
      "notion",
      "linear",
      "slack",
      "asana",
      "zendesk",
    ])
  })
})

describe("provider icon rendering", () => {
  it("renders curated SVGs for top providers, remote img logos for catalog providers, and initials fallback", () => {
    const curated = renderToStaticMarkup(<ProviderIcon label="GitHub" toolkit="github" />)
    expect(curated).toContain('data-icon-source="curated"')
    expect(curated).toContain("<svg")

    const remote = renderToStaticMarkup(
      <ProviderIcon label="Custom CRM" logo="https://logos.composio.dev/api/customcrm" toolkit="customcrm" />,
    )
    expect(remote).toContain('data-icon-source="remote"')
    expect(remote).toContain('src="https://logos.composio.dev/api/customcrm"')
    expect(remote).toContain('loading="lazy"')

    const fallback = renderToStaticMarkup(<ProviderIcon label="Acme Cloud" toolkit="acme_cloud" />)
    expect(fallback).toContain('data-icon-source="fallback"')
    expect(fallback).toContain(">AC<")
  })
})

describe("composio tool parts rendering", () => {
  it("renders composio_execute and composio_list tool summaries in chat", () => {
    const history: StoredHistory = {
      messages: [
        {
          role: "assistant",
          sentAtMs: 1700000000000,
          parts: [
            {
              type: "tool",
              call: 1,
              action: { name: "composio_list" },
              outcome: { type: "text", text: '[{"toolkit":"github"}]' },
            },
            {
              type: "tool",
              call: 2,
              action: {
                name: "composio_execute",
                toolkit: "github",
                action: "GITHUB_LIST_ITEMS",
                params_json: '{"repo":"mango-ade"}',
              },
              outcome: { type: "text", text: '{"count":3}' },
            },
            {
              type: "text",
              text: "Automated task Sync issues completed.",
            },
          ],
        },
      ],
      replying: null,
    }
    const ui = historyToUi(history)
    const first = ui.messages[0]
    expect(first).toBeDefined()
    if (first === undefined) return
    const html = renderToStaticMarkup(<AssistantParts parts={first.parts} streaming={false} />)
    expect(html).toContain("List connected MCPs")
    expect(html).toContain("github · GITHUB_LIST_ITEMS")
    expect(html).toContain("Automated task Sync issues completed.")
  })
})