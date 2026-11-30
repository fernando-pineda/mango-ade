import { ChevronRightIcon } from "@/components/animate-ui/icons/chevron-right"
import { PinIcon } from "@/components/animate-ui/icons/pin"
import { Collapsible, CollapsibleTrigger } from "@/components/ui/collapsible"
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

type RowProps = {
  entry: SessionEntry
  depth: number
  hasChildren: boolean
  collapsed: boolean
  section: Section
  pinned: boolean
  unseen: boolean
  selected: boolean
  entering: boolean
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
  entering,
  now,
  onPointerDown,
}: RowProps) {
  const { session } = entry
  const rowProps = {
    className: cn(
      "group flex h-full cursor-default items-center gap-1 rounded-md pr-1.5 transition-colors duration-100 hover:bg-accent/60 active:bg-accent/80",
      selected && "bg-accent",
      entering && "animate-in fade-in-0 slide-in-from-top-1 duration-150",
    ),
    "data-session": entry.key,
    style: { paddingLeft: 2 + depth * 14 },
    title: session.statusText ?? session.cwd,
    onPointerDown,
  }
  const content = (
    <>
      {hasChildren ? (
        <CollapsibleTrigger
          aria-label={collapsed ? "Expand" : "Collapse"}
          className="flex h-full w-5 shrink-0 items-center justify-center rounded text-muted-foreground transition-colors duration-100 hover:bg-accent hover:text-foreground data-panel-open:[&_svg]:rotate-90 [&_svg]:transition-transform [&_svg]:duration-150 motion-reduce:[&_svg]:transition-none"
          onPointerDown={(event) => {
            event.stopPropagation()
          }}
        >
          <ChevronRightIcon size={12} />
        </CollapsibleTrigger>
      ) : (
        <span className="w-5 shrink-0" />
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
