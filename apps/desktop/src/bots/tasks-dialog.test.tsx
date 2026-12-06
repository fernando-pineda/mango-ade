import { renderToStaticMarkup } from "react-dom/server"
import { beforeEach, describe, expect, it, vi } from "vitest"

const invokeMock = vi.fn<(...args: unknown[]) => Promise<unknown>>()

vi.mock("@tauri-apps/api/core", () => ({
  invoke: (...args: unknown[]) => invokeMock(...args),
}))

import { Dialog } from "@/components/ui/dialog"

import { BotHeaderActions } from "./bot-view"
import {
  botCreateTask,
  botRunTask,
  formatSchedule,
  scheduleChoice,
  scheduleFromChoice,
  type ScheduledTask,
} from "./scheduled-tasks"
import { TaskForm, TasksDialogBody } from "./tasks-dialog"

const noop = () => {}

const SAMPLE_TASK: ScheduledTask = {
  id: 7,
  botId: 1,
  name: "Morning digest",
  prompt: "Summarize unread email and open pull requests.",
  schedule: { kind: "cron", expression: "0 9 * * 1-5" },
  enabled: true,
  lastRunMs: 1700000000000,
  nextRunMs: 1700086400000,
  lastStatus: "succeeded",
  lastOutput: "3 emails need a reply",
}

function renderBody(tasks: readonly ScheduledTask[], editing = false, form?: React.ReactNode) {
  return renderToStaticMarkup(
    <Dialog open>
      <TasksDialogBody
        actionError={null}
        botName="OpsBot"
        busyTaskIds={new Set()}
        editing={editing}
        form={form}
        loadError={null}
        loaded
        loading={false}
        tasks={tasks}
        onDeleteTask={noop}
        onEditTask={noop}
        onRefresh={noop}
        onRunTask={noop}
        onStartCreate={noop}
        onToggleTask={noop}
      />
    </Dialog>,
  )
}

describe("scheduled task helpers", () => {
  it("formats manual, interval and cron schedules", () => {
    expect(formatSchedule({ kind: "manual" })).toBe("Manual")
    expect(formatSchedule({ kind: "every", secs: 900 })).toBe("Every 15 min")
    expect(formatSchedule({ kind: "every", secs: 3600 })).toBe("Hourly")
    expect(formatSchedule({ kind: "every", secs: 21600 })).toBe("Every 6 h")
    expect(formatSchedule({ kind: "every", secs: 86400 })).toBe("Daily")
    expect(formatSchedule({ kind: "cron", expression: "0 9 * * 1-5" })).toBe("Cron 0 9 * * 1-5")
  })

  it("maps schedules to form choices and back", () => {
    expect(scheduleChoice({ kind: "every", secs: 3600 })).toBe("every:3600")
    expect(scheduleFromChoice("every:3600", "")).toEqual({ kind: "every", secs: 3600 })
    expect(scheduleChoice({ kind: "cron", expression: "*/5 * * * *" })).toBe("cron")
    expect(scheduleFromChoice("cron", " */5 * * * * ")).toEqual({ kind: "cron", expression: "*/5 * * * *" })
    expect(scheduleFromChoice("manual", "0 9 * * *")).toEqual({ kind: "manual" })
  })
})

describe("scheduled task IPC", () => {
  beforeEach(() => {
    invokeMock.mockReset()
  })

  it("sends the prompt spec and parses queued and skipped statuses", async () => {
    invokeMock.mockResolvedValueOnce({ ...SAMPLE_TASK, lastStatus: "queued" })
    const spec = { name: "Morning digest", prompt: "Summarize", schedule: { kind: "every" as const, secs: 3600 }, enabled: true }
    const created = await botCreateTask("local", 1, spec)
    expect(invokeMock).toHaveBeenCalledWith("bot_create_task", { place: "local", bot: 1, spec })
    expect(created.lastStatus).toBe("queued")

    invokeMock.mockResolvedValueOnce({ ...SAMPLE_TASK, lastStatus: "skipped", lastOutput: "skipped: missed" })
    const ran = await botRunTask("local", 1, 7)
    expect(invokeMock).toHaveBeenLastCalledWith("bot_run_task", { place: "local", bot: 1, task: 7 })
    expect(ran.lastStatus).toBe("skipped")
  })

  it("rejects the removed automated task shape", async () => {
    invokeMock.mockResolvedValueOnce({ ...SAMPLE_TASK, prompt: undefined, toolkit: "github", scheduleSecs: 60 })
    await expect(botRunTask("local", 1, 7)).rejects.toThrow()
  })
})

describe("TasksDialogBody", () => {
  it("renders scheduled tasks with prompt, schedule, next run, status, output and actions", () => {
    const html = renderBody([SAMPLE_TASK, { ...SAMPLE_TASK, id: 8, name: "Weekly cleanup", lastStatus: "skipped", lastOutput: "skipped: missed while the daemon was not running" }])
    expect(html).toContain("Scheduled tasks")
    expect(html).toContain("New task")
    expect(html).toContain("Morning digest")
    expect(html).toContain("Summarize unread email and open pull requests.")
    expect(html).toContain("Cron 0 9 * * 1-5")
    expect(html).toContain("Next ")
    expect(html).toContain("Completed")
    expect(html).toContain("Skipped")
    expect(html).toContain("3 emails need a reply")
    expect(html).toContain('aria-label="Enable Morning digest"')
    expect(html).toContain('aria-label="Edit Morning digest"')
    expect(html).toContain('aria-label="Delete Morning digest"')
    expect(html).not.toContain("MCP")
  })

  it("disables run while a task is queued", () => {
    const html = renderBody([{ ...SAMPLE_TASK, lastStatus: "queued" }])
    expect(html).toContain("Queued")
    expect(html).toMatch(/<button[^>]*disabled=""[^>]*>Run<\/button>/)
  })

  it("renders the empty state without a Composio gate", () => {
    const html = renderBody([])
    expect(html).toContain("No scheduled tasks yet.")
    expect(html).not.toContain("Composio")
  })

  it("renders the edit form prefilled from the task", () => {
    const html = renderBody(
      [SAMPLE_TASK],
      true,
      <TaskForm botId={1} place="local" task={SAMPLE_TASK} onCancel={noop} onSaved={noop} />,
    )
    expect(html).toContain('data-slot="task-form"')
    expect(html).toContain("Edit Morning digest")
    expect(html).toContain('value="0 9 * * 1-5"')
    expect(html).toContain("Save task")
    expect(html).not.toContain("New task")
  })
})

describe("BotHeaderActions", () => {
  it("replaces loose action buttons with the single header actions menu trigger", () => {
    const html = renderToStaticMarkup(
      <BotHeaderActions
        onDeleteBot={noop}
        onEditBot={noop}
        onOpenConnectMcps={noop}
        onOpenHistory={noop}
        onOpenScreen={noop}
        onOpenTasks={noop}
      />,
    )
    expect(html).toContain("data-bot-actions-trigger")
    expect(html).toContain('aria-label="Bot actions"')
    expect(html).toContain('aria-label="View screen"')
    expect(html).not.toContain("data-connect-mcps")
    expect(html).not.toContain('aria-label="Edit bot"')
    expect(html).not.toContain('aria-label="Delete bot"')
  })
})
