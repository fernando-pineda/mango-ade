import { renderToStaticMarkup } from "react-dom/server"
import { describe, expect, it } from "vitest"

import { Dialog } from "@/components/ui/dialog"

import { BotHeaderActions } from "./bot-view"
import type { AutomatedTask, ComposioOverview } from "./composio-tasks"
import { TasksDialogBody } from "./tasks-dialog"

const noop = () => {}

const CONFIGURED_OVERVIEW: ComposioOverview = {
  configured: true,
  vaultEntry: "composio",
  detectedMcps: [],
  integrations: [
    {
      toolkit: "github",
      label: "GitHub",
      logo: "https://logos.composio.dev/api/github",
      description: null,
      category: "Developer Tools",
      detectedFrom: [],
      state: "connected",
      connectedAccountId: "acc_1",
      authConfigId: null,
    },
  ],
  error: null,
}

const SAMPLE_TASK: AutomatedTask = {
  id: 7,
  botId: 1,
  name: "Sync issues",
  toolkit: "github",
  action: "GITHUB_LIST_ISSUES",
  paramsJson: "{}",
  scheduleSecs: 3600,
  enabled: true,
  lastRunMs: 1700000000000,
  lastStatus: "succeeded",
  lastOutput: "Fetched 4 issues",
}

describe("TasksDialogBody", () => {
  it("renders standalone automated tasks table with task status, schedule, and actions", () => {
    const html = renderToStaticMarkup(
      <Dialog open>
        <TasksDialogBody
          actionError={null}
          botName="OpsBot"
          busyTaskIds={new Set()}
          creatingTask={false}
          loadError={null}
          loaded
          loading={false}
          overview={CONFIGURED_OVERVIEW}
          tasks={[SAMPLE_TASK]}
          onDeleteTask={noop}
          onRefresh={noop}
          onRunTask={noop}
          onStartCreate={noop}
          onToggleTask={noop}
        />
      </Dialog>,
    )
    expect(html).toContain("Automated tasks")
    expect(html).toContain("New task")
    expect(html).toContain("Sync issues")
    expect(html).toContain("GITHUB_LIST_ISSUES")
    expect(html).toContain("Hourly")
    expect(html).toContain("Completed")
    expect(html).toContain("Fetched 4 issues")
    expect(html).toContain('aria-label="Enable Sync issues"')
    expect(html).toContain('aria-label="Delete Sync issues"')
    expect(html).not.toContain('data-slot="mcps-table"')
  })

  it("renders unconfigured hint and empty state when no tasks exist", () => {
    const unconfigured: ComposioOverview = {
      configured: false,
      vaultEntry: "composio",
      detectedMcps: [],
      integrations: [],
      error: null,
    }
    const html = renderToStaticMarkup(
      <Dialog open>
        <TasksDialogBody
          actionError={null}
          botName="OpsBot"
          busyTaskIds={new Set()}
          creatingTask={false}
          loadError={null}
          loaded
          loading={false}
          overview={unconfigured}
          tasks={[]}
          onDeleteTask={noop}
          onRefresh={noop}
          onRunTask={noop}
          onStartCreate={noop}
          onToggleTask={noop}
        />
      </Dialog>,
    )
    expect(html).toContain("Add your Composio API key in Connect MCPs to create and run automated tasks.")
    expect(html).toContain("No automated tasks yet.")
  })
})

describe("BotHeaderActions", () => {
  it("replaces loose action buttons with the single header actions menu trigger", () => {
    const html = renderToStaticMarkup(
      <BotHeaderActions
        onDeleteBot={noop}
        onEditBot={noop}
        onOpenConnectMcps={noop}
        onOpenScreen={noop}
        onOpenTasks={noop}
      />,
    )
    expect(html).toContain("data-bot-actions-trigger")
    expect(html).toContain('aria-label="Bot actions"')
    expect(html).toContain('aria-label="View screen"')
    expect(html).not.toContain("data-connect-mcps")
    expect(html).not.toContain("data-automated-tasks")
    expect(html).not.toContain('aria-label="Edit bot"')
    expect(html).not.toContain('aria-label="Delete bot"')
  })
})