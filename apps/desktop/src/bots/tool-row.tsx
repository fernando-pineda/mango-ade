import { RiArrowDownSLine } from "@remixicon/react"
import { useMemo, useState } from "react"

import { TaskList } from "@/components/application/task-list/task-list"
import { WebSearch } from "@/components/application/web-search/web-search"
import { openUrl } from "@/lib/ipc"
import { report } from "@/lib/report"
import { cx } from "@/utils/cx"

import type { ActionDto, OutcomeDto, PartDto } from "./ipc"
import { taskRevealed, taskView, toolInput, toolState, webSearchRevealed, webSearchView } from "./tool-parts"

function OutcomeBody({ outcome }: { outcome: OutcomeDto }) {
  if (outcome.type === "image") {
    return <img alt="Tool result" className="max-h-80 w-full rounded-lg object-contain" src={`data:image/png;base64,${outcome.data}`} />
  }
  return (
    <pre className={cx("max-h-80 overflow-auto font-mono text-caption-1-regular whitespace-pre-wrap [overflow-wrap:anywhere]", outcome.type === "failed" ? "text-text-destructive" : "text-text-secondary")}>
      {outcome.type === "failed" ? outcome.reason : outcome.text}
    </pre>
  )
}

function ToolDetails({ action, outcome }: { action: ActionDto; outcome: OutcomeDto | null }) {
  const [open, setOpen] = useState(false)
  const input = toolInput(action)
  if (input === "" && outcome === null) return null
  return (
    <div className="flex min-w-0 flex-col ps-6" data-tool-details>
      <button
        aria-expanded={open}
        className="group flex w-fit items-center gap-1 rounded-md text-caption-1-medium text-text-tertiary outline-none transition-colors hover:text-text-secondary focus-visible:ring-2 focus-visible:ring-border-focus-ring"
        type="button"
        onClick={() => {
          setOpen((current) => !current)
        }}
      >
        <span>{open ? "Hide input and output" : "Show input and output"}</span>
        <RiArrowDownSLine aria-hidden className={cx("size-3.5 transition-transform", open && "rotate-180")} />
      </button>
      {open ? (
        <div className="mt-1.5 flex min-w-0 flex-col gap-2 rounded-xl border border-separator-border bg-background-primary-default px-2.5 py-2">
          {input === "" ? null : (
            <div className="flex min-w-0 flex-col gap-1">
              <span className="text-caption-2-medium text-text-tertiary">Input</span>
              <pre className="max-h-60 overflow-auto font-mono text-caption-1-regular whitespace-pre-wrap text-text-primary [overflow-wrap:anywhere]">{input}</pre>
            </div>
          )}
          {outcome === null ? null : (
            <div className="flex min-w-0 flex-col gap-1">
              <span className="text-caption-2-medium text-text-tertiary">{outcome.type === "failed" ? "Error" : "Output"}</span>
              <OutcomeBody outcome={outcome} />
            </div>
          )}
        </div>
      ) : null}
    </div>
  )
}

function openSource(href: string) {
  openUrl(href).catch(report)
}

function ToolTrail({ action, outcome, live }: { action: ActionDto; outcome: OutcomeDto | null; live: boolean }) {
  const search = useMemo(() => webSearchView(action, outcome, live), [action, outcome, live])
  const task = useMemo(() => taskView(action, outcome, live), [action, outcome, live])
  if (search !== null) {
    return <WebSearch live={search.live} revealed={webSearchRevealed(search.steps)} steps={search.steps} working={false} onOpenSource={openSource} />
  }
  return <TaskList revealed={taskRevealed(task)} tasks={[task]} working={false} />
}

export function ToolRow({ part, live }: { part: Extract<PartDto, { type: "tool" }>; live: boolean }) {
  return (
    <div className="flex max-w-full min-w-0 flex-col gap-1 overflow-hidden" data-tool={part.action.name} data-tool-state={toolState(part.outcome, live)}>
      <ToolTrail action={part.action} live={live} outcome={part.outcome} />
      <ToolDetails action={part.action} outcome={part.outcome} />
    </div>
  )
}
