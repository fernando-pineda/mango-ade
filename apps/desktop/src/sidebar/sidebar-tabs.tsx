import { RiKanbanView2, RiRobot2Line, type RemixiconComponentType } from "@remixicon/react"

import { viewStore } from "@/state/view"
import { cx } from "@/utils/cx"

export type SidebarTab = "agents" | "tasks"

const TABS: readonly { id: SidebarTab; label: string; icon: RemixiconComponentType }[] = [
  { id: "agents", label: "Agents", icon: RiRobot2Line },
  { id: "tasks", label: "Tasks", icon: RiKanbanView2 },
]

const THUMB_SHADOW = "shadow-[0_3px_4px_0_rgb(0_0_0/0.04),0_1px_0_0_rgb(0_0_0/0.05)]"
const MORPH = "duration-300 ease-[cubic-bezier(0.32,0.72,0,1)] motion-reduce:transition-none"

export function sidebarTabId(tab: SidebarTab): string {
  return `sidebar-tab-${tab}`
}

export function sidebarPanelId(tab: SidebarTab): string {
  return `sidebar-panel-${tab}`
}

export function sidebarTab(view: string): SidebarTab {
  return view === "tasks" ? "tasks" : "agents"
}

export function selectSidebarTab(tab: SidebarTab) {
  if (sidebarTab(viewStore.get()) === tab) return
  viewStore.set(tab === "tasks" ? "tasks" : "terminals")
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
      <span
        aria-hidden
        className={cx("pointer-events-none absolute top-0.5 h-8 w-[calc(50%-3px)] rounded-2xl bg-foreground-full transition-[inset-inline-start]", THUMB_SHADOW, MORPH)}
        style={{ insetInlineStart: activeIndex === 0 ? "2px" : "calc(50% + 1px)" }}
      />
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
              aria-selected={selected}
              className={cx(
                "group flex h-8 min-w-0 flex-1 cursor-pointer items-center justify-center gap-1.5 rounded-2xl px-2 outline-none transition-[background-color]",
                MORPH,
                "focus-visible:ring-2 focus-visible:ring-border-focus-ring focus-visible:ring-inset",
                !selected && "hover:bg-background-tertiary-hover/55",
              )}
              data-sidebar-tab={tab.id}
              id={sidebarTabId(tab.id)}
              role="tab"
              tabIndex={selected ? 0 : -1}
              type="button"
              onClick={() => {
                pick(tab.id)
              }}
            >
              <Icon
                aria-hidden
                className={cx(
                  "size-5 shrink-0 transition-colors duration-150 ease",
                  selected ? "text-foreground-icon-sidebar-tab" : "text-foreground-icon-tertiary group-hover:text-foreground-icon-secondary",
                )}
              />
              <span
                className={cx(
                  "truncate text-body-medium transition-colors duration-150 ease",
                  selected ? "text-text-primary" : "text-text-secondary group-hover:text-text-primary",
                )}
              >
                {tab.label}
              </span>
            </button>
          )
        })}
      </div>
    </div>
  )
}
