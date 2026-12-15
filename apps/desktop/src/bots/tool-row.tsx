import { useMemo, type ReactNode } from "react"

import { TaskList } from "@/components/application/task-list/task-list"
import { WebSearch, type WebSearchSource } from "@/components/application/web-search/web-search"
import type { PlaceId } from "@/lib/ipc"
import { createStore } from "@/lib/store"
import { cx } from "@/utils/cx"

import type { ActionDto, OutcomeDto, PartDto } from "./ipc"
import { InlineRow, openSource } from "./inline-row"
import { inlineView, shellCommand, taskRevealed, taskView, toolExpandable, toolInput, toolState, webSearchRevealed, webSearchView, webSources } from "./tool-parts"

const CODE = "max-h-60 overflow-auto font-mono text-caption-1-regular whitespace-pre-wrap [overflow-wrap:anywhere]"

function OutcomeBody({ outcome }: { outcome: OutcomeDto }) {
  if (outcome.type === "image") {
    return <img alt="Tool result" className="max-h-80 w-full rounded-lg object-contain" src={`data:image/png;base64,${outcome.data}`} />
  }
  return (
    <pre className={cx(CODE, "max-h-80", outcome.type === "failed" ? "text-text-destructive" : "text-text-secondary")}>
      {outcome.type === "failed" ? outcome.reason : outcome.text}
    </pre>
  )
}

function Section({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex min-w-0 flex-col gap-1">
      <span className="text-caption-2-medium text-text-tertiary">{label}</span>
      {children}
    </div>
  )
}

function SourceLinks({ sources }: { sources: readonly WebSearchSource[] }) {
  return (
    <ul className="flex max-h-60 min-w-0 flex-col gap-1 overflow-auto">
      {sources.map((source) => (
        <li key={source.href ?? source.title} className="min-w-0">
          <a
            className="flex min-w-0 items-baseline gap-2 text-body-2-regular"
            href={source.href}
            onClick={(event) => {
              event.preventDefault()
              if (source.href !== undefined) openSource(source.href)
            }}
          >
            <span className="min-w-0 truncate text-text-primary underline">{source.title}</span>
            <span className="shrink-0 text-text-tertiary">{source.domain}</span>
          </a>
        </li>
      ))}
    </ul>
  )
}

function ToolDetails({ action, outcome, linked }: { action: ActionDto; outcome: OutcomeDto | null; linked: boolean }) {
  const command = shellCommand(action)
  const input = command ?? toolInput(action)
  const sources = linked ? webSources(action, outcome) : []
  return (
    <div className="flex min-w-0 flex-col gap-2.5 rounded-lg border border-separator-border bg-background-secondary-default px-3 py-2.5" data-tool-details>
      {input === "" ? null : command === null ? (
        <Section label="Input">
          <pre className={cx(CODE, "text-text-primary")}>{input}</pre>
        </Section>
      ) : (
        <pre className={cx(CODE, "text-text-primary")}>{command}</pre>
      )}
      {sources.length > 0 ? (
        <Section label="Sources">
          <SourceLinks sources={sources} />
        </Section>
      ) : outcome === null ? null : (
        <Section label={outcome.type === "failed" ? "Error" : "Output"}>
          <OutcomeBody outcome={outcome} />
        </Section>
      )}
    </div>
  )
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

function toolKey(owner: Owner, part: Extract<PartDto, { type: "tool" }>): string {
  return `${owner.place}:${String(owner.bot)}:${String(part.call)}`
}

export function InlineToolRow({ owner, part, live }: { owner: Owner; part: Extract<PartDto, { type: "tool" }>; live: boolean }) {
  const { open, onOpenChange } = useDisclosure(toolKey(owner, part))
  const { verb, detail, href } = inlineView(part.action)
  const state = toolState(part.outcome, live)
  return (
    <InlineRow
      attrs={{ "data-tool": part.action.name, "data-tool-state": state }}
      detail={detail}
      href={href}
      open={open}
      state={state}
      verb={verb}
      onOpenChange={toolExpandable(part.action, part.outcome) ? onOpenChange : null}
    >
      <ToolDetails action={part.action} linked outcome={part.outcome} />
    </InlineRow>
  )
}

export function ToolRow({ owner, part, live, animate = live }: { owner: Owner; part: Extract<PartDto, { type: "tool" }>; live: boolean; animate?: boolean }) {
  const { open, onOpenChange } = useDisclosure(toolKey(owner, part))
  return (
    <div className="flex max-w-full min-w-0 flex-col gap-1 overflow-hidden" data-tool={part.action.name} data-tool-state={toolState(part.outcome, live)}>
      <ToolTrail action={part.action} animate={animate} live={live} open={open} outcome={part.outcome} onOpenChange={onOpenChange} />
      {open && toolExpandable(part.action, part.outcome) ? (
        <div className="ms-2 border-s border-separator-border ps-3.5">
          <ToolDetails action={part.action} linked={false} outcome={part.outcome} />
        </div>
      ) : null}
    </div>
  )
}
