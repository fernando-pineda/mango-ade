import type { ReactNode } from "react"
import { renderToStaticMarkup } from "react-dom/server"
import { beforeEach, describe, expect, it, vi } from "vitest"

const invokeMock = vi.fn<(...args: unknown[]) => Promise<unknown>>()

vi.mock("@tauri-apps/api/core", () => ({
  invoke: (...args: unknown[]) => invokeMock(...args),
}))

vi.mock("rift-ds", async (importOriginal) => ({
  ...(await importOriginal<typeof import("rift-ds")>()),
  Dialog: ({ title, children }: { title: string; children?: ReactNode }) => (
    <section>
      <h2>{title}</h2>
      {children}
    </section>
  ),
}))

import { ComposioDialog, ComposioDialogBody, localMcpKey, mcpEmptyMessage } from "./composio-dialog"
import {
  botComposioDisconnect,
  botLocalMcpSet,
  formatSchedule,
  saveComposioVaultKey,
  sortIntegrations,
  validateParamsJson,
  type ComposioIntegration,
  type ComposioOverview,
  type DiscoveredMcp,
} from "./composio-tasks"
import { historyToUi } from "./chunks"
import type { Bot, StoredHistory } from "./ipc"
import { AssistantParts } from "./parts"
import { ProviderIcon } from "./provider-icon"

function makeIntegration(overrides: Partial<ComposioIntegration> & { toolkit: string; label: string }): ComposioIntegration {
  return {
    logo: null,
    description: null,
    category: null,
    state: "disconnected",
    connectedAccountId: null,
    authConfigId: null,
    ...overrides,
  }
}

const noop = () => {}
const noopSave = async () => {}

const OPS_BOT: Bot = {
  id: 1,
  spec: {
    name: "OpsBot",
    avatar: { shape: "circle", color: "amber" },
    provider: "demo",
    model: "model-a",
    effort: "medium",
    soul: "",
    instructions: "",
  },
}

describe("composio task helpers", () => {
  beforeEach(() => {
    invokeMock.mockReset()
  })

  it("formats schedule intervals in readable labels", () => {
    expect(formatSchedule(0)).toBe("Manual")
    expect(formatSchedule(300)).toBe("Every 5 min")
    expect(formatSchedule(3600)).toBe("Hourly")
    expect(formatSchedule(21600)).toBe("Every 6 h")
    expect(formatSchedule(86400)).toBe("Daily")
  })

  it("validates JSON object parameters", () => {
    expect(validateParamsJson("")).toBeNull()
    expect(validateParamsJson('{"owner":"mango"}')).toBeNull()
    expect(validateParamsJson("[1,2]")).toContain("JSON object")
    expect(validateParamsJson("{broken")).toContain("Invalid JSON")
  })

  it("sorts connected first, then pending, then alphabetically", () => {
    const sorted = sortIntegrations([
      makeIntegration({ toolkit: "zendesk", label: "Zendesk" }),
      makeIntegration({ toolkit: "slack", label: "Slack" }),
      makeIntegration({ toolkit: "notion", label: "Notion", state: "connected" }),
      makeIntegration({ toolkit: "asana", label: "Asana" }),
      makeIntegration({ toolkit: "linear", label: "Linear", state: "pending" }),
      makeIntegration({ toolkit: "github", label: "GitHub", state: "connected" }),
    ])
    expect(sorted.map((item) => item.toolkit)).toEqual([
      "github",
      "notion",
      "linear",
      "asana",
      "slack",
      "zendesk",
    ])
  })

  it("adds or updates the composio Vault entry cleanly with trimmed keys", async () => {
    invokeMock.mockResolvedValueOnce([])
    invokeMock.mockResolvedValueOnce(undefined)
    await saveComposioVaultKey("local", "composio", "  ck_new_key  ")
    expect(invokeMock).toHaveBeenNthCalledWith(1, "vault_entries", { place: "local" })
    expect(invokeMock).toHaveBeenNthCalledWith(2, "vault_add", {
      place: "local",
      entry: {
        name: "composio",
        user: "composio",
        note: "Composio API key for bot automated tasks",
        password: "ck_new_key",
      },
    })

    invokeMock.mockReset()
    invokeMock.mockResolvedValueOnce([
      { name: "composio", user: "composio", note: "Existing note", changedAtMs: 1 },
    ])
    invokeMock.mockResolvedValueOnce(undefined)
    await saveComposioVaultKey("local", "composio", " ak_updated_key ")
    expect(invokeMock).toHaveBeenNthCalledWith(2, "vault_update", {
      place: "local",
      name: "composio",
      change: {
        name: "composio",
        user: "composio",
        note: "Existing note",
        password: "ak_updated_key",
      },
    })
  })

  it("invokes per-bot composio disconnect with place, bot, and toolkit", async () => {
    invokeMock.mockResolvedValueOnce(undefined)
    await botComposioDisconnect("local", 42, "github")
    expect(invokeMock).toHaveBeenCalledWith("bot_composio_disconnect", {
      place: "local",
      bot: 42,
      toolkit: "github",
    })
  })

  it("toggles a local MCP for one bot by name and source file and returns the new overview", async () => {
    const overview = { configured: false, vaultEntry: "composio", detectedMcps: [], integrations: [], error: null }
    invokeMock.mockResolvedValueOnce(overview)
    await expect(
      botLocalMcpSet("local", 42, { name: "comsec-slack", path: "~/.config/mango/mcp.json" }, true),
    ).resolves.toEqual(overview)
    expect(invokeMock).toHaveBeenCalledWith("bot_local_mcp_set", {
      place: "local",
      bot: 42,
      name: "comsec-slack",
      path: "~/.config/mango/mcp.json",
      enabled: true,
    })
  })
})

describe("ComposioDialogBody", () => {
  it("titles the dialog with the bot name in the body", () => {
    const html = renderToStaticMarkup(<ComposioDialog bot={OPS_BOT} open place="local" onOpenChange={noop} />)
    expect(html).toContain("<h2>Connect MCPs</h2>")
    expect(html).toContain("OpsBot")
  })

  it("renders only MCPs without an Automated tasks tab and shows ak_/ck_ placeholder when unconfigured", () => {
    const overview: ComposioOverview = {
      configured: false,
      vaultEntry: "composio",
      detectedMcps: [],
      integrations: [],
      error: null,
    }
    const html = renderToStaticMarkup(
      <ComposioDialogBody
        actionError={null}
        botName="OpsBot"
        connectingToolkit={null}
        disconnectingToolkit={null}
        togglingLocalMcp={null}
        filter="all"
        loadError={null}
        loading={false}
        overview={overview}
        page={1}
        pollingToolkit={null}
        search=""
        showKeyForm={false}
        onCancelKeyForm={noop}
        onConnect={noop}
        onDisconnect={noop}
        onFilterChange={noop}
        onPageChange={noop}
        onRefresh={noop}
        onSaveKey={noopSave}
        onSearchChange={noop}
        onShowKeyForm={noop}
        onToggleKeyForm={noop}
        onToggleLocalMcp={noop}
      />,
    )
    expect(html).toContain("OpsBot")
    expect(html).not.toContain("Automated tasks")
    expect(html).not.toContain('data-slot="tasks-table"')
    expect(html).toContain('placeholder="ak_... or ck_..."')
    expect(html).toContain("Add your Composio API key to load the MCP catalog.")
  })

  it("shows error banner, Update API key button, and catalog-error empty state when configured key fails", () => {
    const overview: ComposioOverview = {
      configured: true,
      vaultEntry: "composio",
      detectedMcps: [],
      integrations: [],
      error: "Composio authentication failed (401 Unauthorized): Bearer token rejected.",
    }
    const html = renderToStaticMarkup(
      <ComposioDialogBody
        actionError={null}
        botName="OpsBot"
        connectingToolkit={null}
        disconnectingToolkit={null}
        togglingLocalMcp={null}
        filter="all"
        loadError={null}
        loading={false}
        overview={overview}
        page={1}
        pollingToolkit={null}
        search=""
        showKeyForm={false}
        onCancelKeyForm={noop}
        onConnect={noop}
        onDisconnect={noop}
        onFilterChange={noop}
        onPageChange={noop}
        onRefresh={noop}
        onSaveKey={noopSave}
        onSearchChange={noop}
        onShowKeyForm={noop}
        onToggleKeyForm={noop}
        onToggleLocalMcp={noop}
      />,
    )
    expect(html).toContain("Composio authentication failed (401 Unauthorized)")
    expect(html).toContain("Update API key")
    expect(html).toContain("Could not load MCP catalog with the current API key.")
    expect(html).not.toContain("Add your Composio API key to load the MCP catalog.")
    expect(mcpEmptyMessage({ search: "", filter: "all", overview })).toBe(
      "Could not load MCP catalog with the current API key.",
    )
  })

  it("renders connected MCPs first with provider icons and pagination", () => {
    const overview: ComposioOverview = {
      configured: true,
      vaultEntry: "composio",
      detectedMcps: [],
      integrations: [
        makeIntegration({ toolkit: "notion", label: "Notion", category: "Productivity" }),
        makeIntegration({ toolkit: "github", label: "GitHub", state: "connected", category: "Developer Tools" }),
      ],
      error: null,
    }
    const html = renderToStaticMarkup(
      <ComposioDialogBody
        actionError={null}
        botName="OpsBot"
        connectingToolkit={null}
        disconnectingToolkit={null}
        togglingLocalMcp={null}
        filter="all"
        loadError={null}
        loading={false}
        overview={overview}
        page={1}
        pollingToolkit={null}
        search=""
        showKeyForm={false}
        onCancelKeyForm={noop}
        onConnect={noop}
        onDisconnect={noop}
        onFilterChange={noop}
        onPageChange={noop}
        onRefresh={noop}
        onSaveKey={noopSave}
        onSearchChange={noop}
        onShowKeyForm={noop}
        onToggleKeyForm={noop}
        onToggleLocalMcp={noop}
      />,
    )
    expect(html.indexOf('data-toolkit="github"')).toBeLessThan(html.indexOf('data-toolkit="notion"'))
    expect(html).toContain("Connected (1)")
    expect(html).toContain("Reconnect")
    expect(html).toContain("Disconnect")
    expect(html).toContain("Connect")
    expect(html).toContain('data-slot="mcps-pagination"')
  })

  it("shows Connected (0) and hides Disconnect when a bot has no connected MCPs", () => {
    const overview: ComposioOverview = {
      configured: true,
      vaultEntry: "composio",
      detectedMcps: [],
      integrations: [
        makeIntegration({ toolkit: "github", label: "GitHub", state: "disconnected", category: "Developer Tools" }),
      ],
      error: null,
    }
    const html = renderToStaticMarkup(
      <ComposioDialogBody
        actionError={null}
        botName="Mango"
        connectingToolkit={null}
        disconnectingToolkit={null}
        togglingLocalMcp={null}
        filter="all"
        loadError={null}
        loading={false}
        overview={overview}
        page={1}
        pollingToolkit={null}
        search=""
        showKeyForm={false}
        onCancelKeyForm={noop}
        onConnect={noop}
        onDisconnect={noop}
        onFilterChange={noop}
        onPageChange={noop}
        onRefresh={noop}
        onSaveKey={noopSave}
        onSearchChange={noop}
        onShowKeyForm={noop}
        onToggleKeyForm={noop}
        onToggleLocalMcp={noop}
      />,
    )
    expect(html).toContain("Mango")
    expect(html).toContain("Connected (0)")
    expect(html).toContain("Connect")
    expect(html).not.toContain("Disconnect")
    expect(html).not.toContain("Reconnect")
  })

  it("lists local MCPs with their source file, a per-bot switch and their real state, without Connect", () => {
    const localMcp = (name: string, state: Partial<DiscoveredMcp>): DiscoveredMcp => ({
      name,
      source: "Mango MCP config",
      path: "~/.config/mango/mcp.json",
      transport: "stdio",
      target: "npx",
      enabled: false,
      tools: null,
      error: null,
      ...state,
    })
    const overview: ComposioOverview = {
      configured: true,
      vaultEntry: "composio",
      detectedMcps: [
        localMcp("comsec-slack", {}),
        localMcp("tracker", { enabled: true, tools: 3 }),
        localMcp("broken", { enabled: true, error: "python3 was not found on this machine" }),
        localMcp("starting", {}),
        localMcp("stopping", { enabled: true, tools: 1 }),
      ],
      integrations: [makeIntegration({ toolkit: "github", label: "GitHub", category: "Developer Tools" })],
      error: null,
    }
    const render = (filter: "all" | "local", toggling: string | null = null) =>
      renderToStaticMarkup(
        <ComposioDialogBody
          actionError={null}
          botName="Mango"
          connectingToolkit={null}
          disconnectingToolkit={null}
          togglingLocalMcp={toggling}
          filter={filter}
          loadError={null}
          loading={false}
          overview={overview}
          page={1}
          pollingToolkit={null}
          search=""
          showKeyForm={false}
          onCancelKeyForm={noop}
          onConnect={noop}
          onDisconnect={noop}
          onFilterChange={noop}
          onPageChange={noop}
          onRefresh={noop}
          onSaveKey={noopSave}
          onSearchChange={noop}
          onShowKeyForm={noop}
          onToggleKeyForm={noop}
          onToggleLocalMcp={noop}
        />,
      )

    const all = render("all")
    expect(all).toContain("Local (5)")
    expect(all).toContain('data-toolkit="github"')
    expect(all).not.toContain("comsec")

    const local = render("local")
    expect(local).toContain('data-slot="local-mcps-table"')
    expect(local).toContain('data-local-mcp="comsec-slack"')
    expect(local).toContain("Mango MCP config")
    expect(local).toContain("~/.config/mango/mcp.json")
    expect(local).toContain("Off")
    expect(local).toContain("Ready · 3 tools")
    expect(local).toContain("Failed: python3 was not found on this machine")
    expect(local).toContain('aria-label="Enable comsec-slack for this bot"')
    expect(local).not.toContain("Not usable yet")
    expect(render("local", localMcpKey({ name: "starting", path: "~/.config/mango/mcp.json" }))).toContain("Starting...")
    expect(render("local", localMcpKey({ name: "stopping", path: "~/.config/mango/mcp.json" }))).toContain(
      "Turning off...",
    )
    expect(local).not.toContain('data-slot="mcps-table"')
    expect(local).not.toContain("&gt;Connect&lt;")
    expect(mcpEmptyMessage({ search: "", filter: "local", overview })).toBe(
      "No local MCP servers found in the known config files.",
    )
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