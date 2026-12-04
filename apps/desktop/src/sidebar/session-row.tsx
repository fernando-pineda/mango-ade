import { Fragment, type ReactNode } from "react"
import { Icon, IconButton, Text } from "rift-ds"

import { age } from "@/lib/age"
import type { SessionEntry } from "@/state/places"
import { toggleCollapsed } from "@/state/workspace"

import { ProgramIcon } from "./programs"
import "./sidebar.css"
import { StateIndicator, type IndicatorState } from "./state-indicator"

const INDENT = 14
const ICON = 14
export const ROW_START = 6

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
                className="session-row-corner"
                style={{ left: lineX(level), width: ROW_START + depth * INDENT - lineX(level) - 2 }}
              />
            ) : null}
            {continues ? (
              <span
                className="session-row-line"
                data-own={own}
                style={{ left: lineX(level) }}
              />
            ) : null}
          </Fragment>
        )
      })}
      {open ? (
        <span
          className="session-row-line"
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
    className: "session-row",
    "data-entering": entering ? "true" : undefined,
    "data-selected": selected ? "true" : undefined,
    "data-session": entry.key,
    style: { paddingLeft: ROW_START + depth * INDENT },
    title: session.statusText ?? session.cwd,
    onPointerDown,
  }
  const content = (
    <>
      <TreeLines guides={guides} open={hasChildren && !collapsed} />
      <span className="session-row-icon" data-program={session.program ?? ""}>
        <ProgramIcon program={session.program} size={ICON} />
      </span>
      {editor ?? (
        <Text truncate as="span" className="session-row-name">
          {session.name}
        </Text>
      )}
      {depth === 0 ? (
        <Text as="span" className="session-row-place" tier="caption" tone="neutral">
          {entry.placeLabel}
        </Text>
      ) : null}
      {hasChildren ? (
        <IconButton
          aria-expanded={!collapsed}
          icon={collapsed ? "chevron_right" : "expand_more"}
          label={collapsed ? "Expand" : "Collapse"}
          size="compact"
          tooltip={false}
          variant="tertiary"
          onClick={() => {
            toggleCollapsed(entry.key)
          }}
          onPointerDown={(event) => {
            event.stopPropagation()
          }}
        />
      ) : null}
      {mobileViewing ? (
        <Icon data-mobile-viewing="true" label="Viewing on mobile" name="smartphone" size="500" title="Viewing on mobile" />
      ) : null}
      <Text numeric as="span" align="end" className="session-row-age" tier="caption" tone="neutral">
        {age(session.lastActivityMs, now)}
      </Text>
      <StateIndicator state={indicatorState(entry, unseen)} />
    </>
  )
  return <div {...rowProps}>{content}</div>
}
