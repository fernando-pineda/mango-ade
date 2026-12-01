import { renderToStaticMarkup } from "react-dom/server"
import { describe, expect, it } from "vitest"

import { historyToUi } from "./chunks"
import { formatSchedule, validateParamsJson } from "./composio-tasks"
import type { StoredHistory } from "./ipc"
import { AssistantParts } from "./parts"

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