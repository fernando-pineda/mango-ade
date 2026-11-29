import { ChevronDownIcon } from "@/components/animate-ui/icons/chevron-down"
import { ChevronRightIcon } from "@/components/animate-ui/icons/chevron-right"
import { PinIcon } from "@/components/animate-ui/icons/pin"
import { age } from "@/lib/age"
import { cn } from "@/lib/utils"
import type { SessionEntry } from "@/state/places"
import { toggleCollapsed, togglePin } from "@/state/workspace"

import type { Section } from "./rows"

const DOT: Record<Section, string> = {
  pinned: "bg-primary",
  working: "bg-primary",
  done: "bg-emerald-400",
  idle: "bg-muted-foreground",
}

export type RowProps = {
  entry: SessionEntry
  depth: number
  hasChildren: boolean
  collapsed: boolean
  section: Section
  pinned: boolean
  unseen: boolean
  selected: boolean
  now: number
  onPointerDown: (event: React.PointerEvent) => void
}

export function SessionRow({
  entry,
  depth,
  hasChildren,
  collapsed,
  section,
  pinned,
  unseen,
  selected,
  now,
  onPointerDown,
}: RowProps) {
  const { session } = entry
  const Chevron = collapsed ? ChevronRightIcon : ChevronDownIcon
  return (
    <div
      className={cn(
        "group flex h-full cursor-default items-center gap-1.5 rounded-md pr-1.5 hover:bg-accent/60",
        selected && "bg-accent",
      )}
      data-session={entry.key}
      style={{ paddingLeft: 6 + depth * 14 }}
      title={session.statusText ?? session.cwd}
      onPointerDown={onPointerDown}
    >
      {hasChildren ? (
        <button
          aria-label={collapsed ? "Expand" : "Collapse"}
          className="flex size-4 shrink-0 items-center justify-center text-muted-foreground hover:text-foreground"
          type="button"
          onPointerDown={(event) => {
            event.stopPropagation()
          }}
          onClick={() => {
            toggleCollapsed(entry.key)
          }}
        >
          <Chevron size={12} />
        </button>
      ) : (
        <span className="size-4 shrink-0" />
      )}
      <span
        className={cn(
          "size-2 shrink-0 rounded-full border",
          unseen ? cn("border-transparent", DOT[section]) : "border-muted-foreground/60",
        )}
        data-unseen={unseen}
      />
      <span className="min-w-0 flex-1 truncate">{session.name}</span>
      <span className="shrink-0 text-[11px] text-muted-foreground">{entry.placeLabel}</span>
      <span className="w-7 shrink-0 text-right text-[11px] text-muted-foreground tabular-nums">
        {age(session.lastActivityMs, now)}
      </span>
      {depth === 0 ? (
        <button
          aria-label={pinned ? "Unpin" : "Pin"}
          aria-pressed={pinned}
          className={cn(
            "flex size-5 shrink-0 items-center justify-center rounded text-muted-foreground hover:text-foreground",
            pinned ? "text-primary" : "invisible group-hover:visible",
          )}
          type="button"
          onPointerDown={(event) => {
            event.stopPropagation()
          }}
          onClick={() => {
            togglePin(entry.key)
          }}
        >
          <PinIcon animateOnHover size={12} />
        </button>
      ) : (
        <span className="size-5 shrink-0" />
      )}
    </div>
  )
}
