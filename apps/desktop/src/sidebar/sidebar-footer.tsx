import { RiComputerLine, RiKey2Line, RiSettings3Line } from "@remixicon/react"
import type { ReactNode } from "react"

import { MenuPopover, MenuPopoverContent, MenuPopoverTrigger } from "@/components/base/menu-popover/menu-popover"
import type { PlaceSnapshot } from "@/lib/ipc"
import { machinesDot } from "@/lib/place-status"
import { viewStore, type View } from "@/state/view"
import { cx } from "@/utils/cx"

type FooterView = Extract<View, "vault" | "settings">

const FOOTER_VIEWS: readonly { id: FooterView; label: string; icon: typeof RiKey2Line }[] = [
  { id: "vault", label: "Vault", icon: RiKey2Line },
  { id: "settings", label: "Settings", icon: RiSettings3Line },
]

const BUTTON =
  "relative flex cursor-pointer items-center justify-center gap-1.5 rounded-xl outline-none transition-colors duration-150 focus-visible:ring-2 focus-visible:ring-border-focus-ring focus-visible:ring-inset"

function buttonClass(active: boolean, touch: boolean): string {
  return cx(
    BUTTON,
    touch ? "h-11 flex-col text-caption-2-medium active:bg-background-tertiary-default" : "h-8 hover:bg-background-tertiary-hover/55",
    active
      ? "bg-background-tertiary-default text-text-primary"
      : touch
        ? "text-text-secondary hover:text-text-primary"
        : "text-foreground-icon-tertiary hover:text-foreground-icon-secondary",
  )
}

function MachinesButton({ places, machines, side, touch }: { places: readonly PlaceSnapshot[]; machines: ReactNode; side: "top" | "right"; touch: boolean }) {
  const dot = machinesDot(places)
  return (
    <MenuPopover>
      <MenuPopoverTrigger
        aria-label="Machines"
        className={(state) => buttonClass(state.open, touch)}
        data-footer-machines={dot ?? undefined}
        title="Machines"
        type="button"
      >
        <span className="relative flex">
          <RiComputerLine size={touch ? 17 : 18} />
          {dot ? <span className={cx("absolute -top-0.5 -right-1 size-2 rounded-full ring-2 ring-background-secondary-default", dot)} data-machines-dot="" /> : null}
        </span>
        {touch ? <span>Machines</span> : null}
      </MenuPopoverTrigger>
      <MenuPopoverContent align="end" className="w-80" side={side}>
        {machines}
      </MenuPopoverContent>
    </MenuPopover>
  )
}

export function SidebarFooterNav({
  places,
  machines,
  touch = false,
  onSelect,
}: {
  places: readonly PlaceSnapshot[]
  machines: ReactNode
  touch?: boolean
  onSelect: (view: FooterView) => void
}) {
  const view = viewStore.use((current) => current)
  return (
    <div className="grid grid-cols-3 gap-1" data-footer-nav="">
      {FOOTER_VIEWS.map(({ id, label, icon: Icon }) => {
        const active = view === id
        return (
          <button
            key={id}
            aria-current={active ? "page" : undefined}
            aria-label={label}
            className={buttonClass(active, touch)}
            data-mobile-nav={touch ? id : undefined}
            data-nav={touch ? undefined : id}
            title={label}
            type="button"
            onClick={() => {
              onSelect(id)
            }}
          >
            <Icon size={touch ? 17 : 18} />
            {touch ? <span>{label}</span> : null}
          </button>
        )
      })}
      <MachinesButton machines={machines} places={places} side={touch ? "top" : "right"} touch={touch} />
    </div>
  )
}
