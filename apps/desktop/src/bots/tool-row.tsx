import { useMemo } from "react"

import { TaskList } from "@/components/application/task-list/task-list"
import { WebSearch } from "@/components/application/web-search/web-search"
import { openUrl, type PlaceId } from "@/lib/ipc"
import { report } from "@/lib/report"
import { createStore } from "@/lib/store"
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
  const input = toolInput(action)
  if (input === "" && outcome === null) return null
  return (
    <div className="ms-6 flex min-w-0 flex-col gap-2 rounded-xl border border-separator-border bg-background-primary-default px-2.5 py-2" data-tool-details>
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
  )
}

function openSource(href: string) {
  openUrl(href).catch(report)
}

const openToolsStore = createStore<ReadonlySet<string>>(new Set())

export function setToolOpen(key: string, open: boolean) {
  const next = new Set(openToolsStore.get())
  if (open) next.add(key)
  else next.delete(key)
  openToolsStore.set(next)
}

type Disclosure = { open: boolean; onOpenChange: (open: boolean) => void }

export type Owner = { place: PlaceId; bot: number }

export function useDisclosure(key: string): Disclosure {
  const open = openToolsStore.use((expanded) => expanded.has(key))
  return {
    open,
    onOpenChange: (next) => {
      setToolOpen(key, next)
    },
  }
}

function ToolTrail({ action, outcome, live, animate, open, onOpenChange }: { action: ActionDto; outcome: OutcomeDto | null; live: boolean; animate: boolean } & Disclosure) {
  const search = useMemo(() => webSearchView(action, outcome, live), [action, outcome, live])
  const task = useMemo(() => taskView(action, outcome, live), [action, outcome, live])
  if (search !== null) {
    return (
      <WebSearch
        animate={animate}
        live={search.live}
        open={open}
        revealed={webSearchRevealed(search.steps)}
        steps={search.steps}
        working={false}
        onOpenChange={onOpenChange}
        onOpenSource={openSource}
      />
    )
  }
  return <TaskList animate={animate} open={open} revealed={taskRevealed(task)} tasks={[task]} working={false} onOpenChange={onOpenChange} />
}

export function ToolRow({ owner, part, live, animate = live }: { owner: Owner; part: Extract<PartDto, { type: "tool" }>; live: boolean; animate?: boolean }) {
  const { open, onOpenChange } = useDisclosure(`${owner.place}:${String(owner.bot)}:${String(part.call)}`)
  return (
    <div className="flex max-w-full min-w-0 flex-col gap-1 overflow-hidden" data-tool={part.action.name} data-tool-state={toolState(part.outcome, live)}>
      <ToolTrail action={part.action} animate={animate} live={live} open={open} outcome={part.outcome} onOpenChange={onOpenChange} />
      {open ? <ToolDetails action={part.action} outcome={part.outcome} /> : null}
    </div>
  )
}
