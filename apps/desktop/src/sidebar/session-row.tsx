import { RiArrowRightSLine, RiSmartphoneLine } from "@remixicon/react"
import { Fragment, type ReactNode } from "react"

import { Collapsible, CollapsibleTrigger } from "@/components/base/collapsible/collapsible"
import { age } from "@/lib/age"
import { cx } from "@/utils/cx"
import type { SessionEntry } from "@/state/places"
import { toggleCollapsed } from "@/state/workspace"

import { ProgramIcon } from "./programs"
import { StateIndicator, type IndicatorState } from "./state-indicator"

export const INDENT = 14
const ICON = 14
export const ROW_START = 6
export const ROW_HEIGHT = 32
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
  return cx(
    "relative flex h-full cursor-default items-center gap-2 rounded-xl pe-2 text-body-2-medium text-text-primary transition-colors duration-100 hover:bg-background-secondary-hover",
    selected && "bg-background-tertiary-default hover:bg-background-tertiary-default",
    entering && "animate-row-enter",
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
                className="absolute top-0 h-1/2 rounded-bl-md border-b border-l border-separator-border"
                style={{ left: lineX(level), width: ROW_START + depth * INDENT - lineX(level) - 2 }}
              />
            ) : null}
            {continues ? (
              <span
                className={cx("absolute bottom-0 border-l border-separator-border", own ? "top-1/2" : "top-0")}
                style={{ left: lineX(level) }}
              />
            ) : null}
          </Fragment>
        )
      })}
      {open ? (
        <span
          className="absolute bottom-0 border-l border-separator-border"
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
      <span className="flex shrink-0 items-center justify-center text-foreground-icon-secondary" data-program={session.program ?? ""}>
        <ProgramIcon program={session.program} size={ICON} />
      </span>
      {editor ?? <span className="min-w-0 flex-1 truncate">{session.name}</span>}
      {depth === 0 ? <span className="shrink-0 text-caption-1-regular text-text-tertiary">{entry.placeLabel}</span> : null}
      {hasChildren ? (
        <CollapsibleTrigger
          aria-label={collapsed ? "Expand" : "Collapse"}
          className="flex size-5 shrink-0 items-center justify-center rounded-md text-foreground-icon-tertiary transition-colors duration-100 hover:bg-background-tertiary-default hover:text-text-primary data-panel-open:[&_svg]:rotate-90 [&_svg]:transition-transform [&_svg]:duration-150 motion-reduce:[&_svg]:transition-none"
          onPointerDown={(event) => {
            event.stopPropagation()
          }}
        >
          <RiArrowRightSLine size={12} />
        </CollapsibleTrigger>
      ) : null}
      {mobileViewing ? (
        <span
          aria-label="Viewing on mobile"
          className="flex shrink-0 items-center justify-center text-accent-600"
          data-mobile-viewing="true"
          title="Viewing on mobile"
        >
          <RiSmartphoneLine size={12} />
        </span>
      ) : null}
      <span className="w-6 shrink-0 text-right text-caption-1-regular text-text-tertiary tabular-nums">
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
