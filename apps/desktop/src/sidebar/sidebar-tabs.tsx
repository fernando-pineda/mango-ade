import { RiApps2Line, RiCursorLine, RiKanbanView2, RiRobot2Line, RiShapesLine, type RemixiconComponentType } from "@remixicon/react"

import { IS_MOBILE } from "@/lib/platform"

import { agentsViewStore, viewStore, type View } from "@/state/view"
import { cx } from "@/utils/cx"

export type SidebarTab = "agents" | "tasks" | "apps" | "design" | "live"

type Tab = { id: SidebarTab; label: string; icon: RemixiconComponentType; view: View }

const SHARED_TABS: readonly Tab[] = [
  { id: "agents", label: "Agents", icon: RiRobot2Line, view: "terminals" },
  { id: "tasks", label: "Tasks", icon: RiKanbanView2, view: "tasks" },
  { id: "apps", label: "Apps", icon: RiApps2Line, view: "apps" },
  { id: "design", label: "Design", icon: RiShapesLine, view: "design" },
]

const LIVE_TAB: Tab = { id: "live", label: "Live Control", icon: RiCursorLine, view: "live-control" }

export function sidebarTabs(mobile: boolean = IS_MOBILE): readonly Tab[] {
  return mobile ? SHARED_TABS : [...SHARED_TABS, LIVE_TAB]
}

const TABS = sidebarTabs()

const GAP_PX = 2

const THUMB_SHADOW = "shadow-[0_3px_4px_0_rgb(0_0_0/0.04),0_1px_0_0_rgb(0_0_0/0.05)]"
const MORPH = "duration-300 ease-[cubic-bezier(0.32,0.72,0,1)] motion-reduce:transition-none"

export function sidebarTabId(tab: SidebarTab): string {
  return `sidebar-tab-${tab}`
}

export function sidebarPanelId(tab: SidebarTab): string {
  return `sidebar-panel-${tab}`
}

export function sidebarTab(view: string): SidebarTab {
  return TABS.find((tab) => tab.id !== "agents" && tab.view === view)?.id ?? "agents"
}

export function selectSidebarTab(tab: SidebarTab) {
  const target = tab === "agents" ? agentsViewStore.get() : (TABS.find((entry) => entry.id === tab)?.view ?? "terminals")
  viewStore.set(target)
}

export function thumbWidth(count: number): string {
  return `calc((100% - ${String(GAP_PX * (count - 1))}px) / ${String(count)})`
}

export function thumbOffset(index: number): string {
  return `translateX(calc(${String(index)} * (100% + ${String(GAP_PX)}px)))`
}

export function SidebarTabs({ className, onSelect }: { className?: string; onSelect?: (tab: SidebarTab) => void }) {
  const active = viewStore.use(sidebarTab)
  const activeIndex = TABS.findIndex((tab) => tab.id === active)
  const pick = (tab: SidebarTab) => {
    selectSidebarTab(tab)
    onSelect?.(tab)
  }

  return (
    <div className={cx("relative w-full rounded-[18px] bg-background-tertiary-default", className)} data-sidebar-tabs="">
      <span aria-hidden className="pointer-events-none absolute inset-0.5 rtl:-scale-x-100">
        <span
          className={cx("absolute top-0 left-0 h-8 rounded-2xl bg-foreground-full transition-transform will-change-transform", THUMB_SHADOW, MORPH)}
          data-sidebar-thumb=""
          style={{ width: thumbWidth(TABS.length), transform: thumbOffset(activeIndex) }}
        />
      </span>
      <div
        aria-label="Sidebar sections"
        aria-orientation="horizontal"
        className="relative flex w-full items-center gap-0.5 p-0.5"
        role="tablist"
        onKeyDown={(event) => {
          const forward = getComputedStyle(event.currentTarget).direction === "rtl" ? "ArrowLeft" : "ArrowRight"
          const back = forward === "ArrowLeft" ? "ArrowRight" : "ArrowLeft"
          const next =
            event.key === forward || event.key === "End"
              ? TABS.length - 1
              : event.key === back || event.key === "Home"
                ? 0
                : -1
          const tab = TABS[next]
          if (tab === undefined) return
          event.preventDefault()
          pick(tab.id)
          event.currentTarget.querySelectorAll<HTMLElement>('[role="tab"]')[next]?.focus()
        }}
      >
        {TABS.map((tab) => {
          const Icon = tab.icon
          const selected = tab.id === active
          return (
            <button
              key={tab.id}
              aria-controls={selected ? sidebarPanelId(tab.id) : undefined}
              aria-label={tab.label}
              aria-selected={selected}
              className={cx(
                "group flex h-8 flex-1 cursor-pointer items-center justify-center rounded-2xl outline-none transition-[background-color]",
                MORPH,
                "focus-visible:ring-2 focus-visible:ring-border-focus-ring focus-visible:ring-inset",
                !selected && "hover:bg-background-tertiary-hover/55",
              )}
              data-sidebar-tab={tab.id}
              id={sidebarTabId(tab.id)}
              role="tab"
              tabIndex={selected ? 0 : -1}
              title={tab.label}
              type="button"
              onClick={() => {
                pick(tab.id)
              }}
            >
              <Icon
                aria-hidden
                className={cx(
                  "size-[18px] shrink-0 transition-colors duration-150 ease",
                  selected ? "text-foreground-icon-sidebar-tab" : "text-foreground-icon-tertiary group-hover:text-foreground-icon-secondary",
                )}
              />
            </button>
          )
        })}
      </div>
    </div>
  )
}
