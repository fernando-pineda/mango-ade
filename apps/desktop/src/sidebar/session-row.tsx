import { Fragment, type ReactNode } from "react"

import { ChevronRightIcon } from "@/components/animate-ui/icons/chevron-right"
import { SmartphoneIcon } from "@/components/animate-ui/icons/smartphone"
import { Collapsible, CollapsibleTrigger } from "@/components/ui/collapsible"
import { age } from "@/lib/age"
import { cn } from "@/lib/utils"
import type { SessionEntry } from "@/state/places"
import { toggleCollapsed } from "@/state/workspace"

import { ProgramIcon } from "./programs"
import { StateIndicator, type IndicatorState } from "./state-indicator"

const INDENT = 14
const ICON = 14
export const ROW_START = 6
export const ROW_HEIGHT = 28
export const ROW_GAP = 2

type RowProps = {
  entry: SessionEntry
  guides: readonly boolean[]
  hasChildren: boolean
  collapsed: boolean
  mobileViewing: boolean
  unseen: boolean
  selected: boolean
  entering: boolean
  editor: ReactNode
  now: number
  onPointerDown: (event: React.PointerEvent) => void
}

export function rowClass(selected: boolean, entering: boolean): string {
  return cn(
    "relative flex h-full cursor-default items-center gap-2 rounded-md pr-1.5 transition-colors duration-100 hover:bg-accent/60 active:bg-accent/80",
    selected && "bg-accent hover:bg-accent",
    entering && "animate-in fade-in-0 slide-in-from-top-1 duration-150",
  )
}

export function indicatorState(entry: SessionEntry, unseen: boolean): IndicatorState {
  const { state } = entry.session
  if (state === "working" || state === "waiting") return state
  if (unseen) return "unseen"
  return state === "done" ? "done" : "idle"
}

function lineX(level: number): number {
  return ROW_START + level * INDENT + ICON / 2
}

export function TreeLines({ guides, open }: { guides: readonly boolean[]; open: boolean }) {
  const depth = guides.length
  return (
    <>
      {guides.map((continues, level) => {
        const own = level === depth - 1
        return (
          <Fragment key={level}>
            {own ? (
              <span
                className="absolute top-0 h-1/2 rounded-bl-md border-b border-l border-border"
                style={{ left: lineX(level), width: ROW_START + depth * INDENT - lineX(level) - 2 }}
              />
            ) : null}
            {continues ? (
              <span
                className={cn("absolute bottom-0 border-l border-border", own ? "top-1/2" : "top-0")}
                style={{ left: lineX(level) }}
              />
            ) : null}
          </Fragment>
        )
      })}
      {open ? (
        <span
          className="absolute bottom-0 border-l border-border"
          style={{ left: lineX(depth), top: `calc(50% + ${String(ICON / 2 + 1)}px)` }}
        />
      ) : null}
    </>
  )
}

export function SessionRow({
  entry,
  guides,
  hasChildren,
  collapsed,
  mobileViewing,
  unseen,
  selected,
  entering,
  editor,
  now,
  onPointerDown,
}: RowProps) {
  const { session } = entry
  const depth = guides.length
  const rowProps = {
    className: rowClass(selected, entering),
    "data-session": entry.key,
    style: { paddingLeft: ROW_START + depth * INDENT },
    title: session.statusText ?? session.cwd,
    onPointerDown,
  }
  const content = (
    <>
      <TreeLines guides={guides} open={hasChildren && !collapsed} />
      <span className="flex shrink-0 items-center justify-center text-muted-foreground" data-program={session.program ?? ""}>
        <ProgramIcon program={session.program} size={ICON} />
      </span>
      {editor ?? <span className="min-w-0 flex-1 truncate">{session.name}</span>}
      {depth === 0 ? <span className="shrink-0 text-[11px] text-muted-foreground">{entry.placeLabel}</span> : null}
      {hasChildren ? (
        <CollapsibleTrigger
          aria-label={collapsed ? "Expand" : "Collapse"}
          className="flex size-4 shrink-0 items-center justify-center rounded text-muted-foreground transition-colors duration-100 hover:bg-accent hover:text-foreground data-panel-open:[&_svg]:rotate-90 [&_svg]:transition-transform [&_svg]:duration-150 motion-reduce:[&_svg]:transition-none"
          onPointerDown={(event) => {
            event.stopPropagation()
          }}
        >
          <ChevronRightIcon size={12} />
        </CollapsibleTrigger>
      ) : null}
      {mobileViewing ? (
        <span
          aria-label="Viewing on mobile"
          className="flex shrink-0 items-center justify-center text-primary"
          data-mobile-viewing="true"
          title="Viewing on mobile"
        >
          <SmartphoneIcon size={12} />
        </span>
      ) : null}
      <span className="w-6 shrink-0 text-right text-[11px] text-muted-foreground tabular-nums">
        {age(session.lastActivityMs, now)}
      </span>
      <StateIndicator state={indicatorState(entry, unseen)} />
    </>
  )
  return hasChildren ? (
    <Collapsible
      open={!collapsed}
      onOpenChange={() => {
        toggleCollapsed(entry.key)
      }}
      {...rowProps}
    >
      {content}
    </Collapsible>
  ) : (
    <div {...rowProps}>{content}</div>
  )
}
