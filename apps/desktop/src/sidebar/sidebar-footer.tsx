import { RiComputerLine, RiCupFill, RiCupLine, RiCursorFill, RiCursorLine, RiKey2Line, RiSettings3Line } from "@remixicon/react"
import type { ReactNode } from "react"

import { MenuPopover, MenuPopoverContent, MenuPopoverTrigger } from "@/components/base/menu-popover/menu-popover"
import type { PlaceSnapshot } from "@/lib/ipc"
import { machinesDot } from "@/lib/place-status"
import type { KeepAwake } from "@/state/keep-awake"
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

function keepAwakeTitle({ active, issue }: KeepAwake): string {
  if (issue?.kind === "cancelled") return "Keep awake (authorization cancelled)"
  if (issue?.kind === "failed") return `Keep awake (${issue.message})`
  return active ? "Keep awake (on)" : "Keep awake (off)"
}

export type LiveToggle = { enabled: boolean; pending: boolean; detail: string | null; error: string | null }

function FooterDot({ error, data }: { error: boolean; data: string }) {
  return (
    <span
      className={cx("absolute -top-0.5 -right-1 size-2 rounded-full ring-2 ring-background-secondary-default", error ? "bg-red-500" : "bg-emerald-400")}
      {...{ [data]: "" }}
    />
  )
}

function liveTitle({ enabled, pending, detail, error }: LiveToggle): string {
  if (error) return `Live Control (${error})`
  if (pending && detail) return `Live Control (${detail})`
  return enabled ? "Live Control (on)" : "Live Control (off)"
}

function LiveControlButton({ state, onToggle }: { state: LiveToggle; onToggle: () => void }) {
  const Icon = state.enabled ? RiCursorFill : RiCursorLine
  return (
    <button
      aria-busy={state.pending || undefined}
      aria-label="Live Control"
      aria-pressed={state.enabled}
      className={cx(buttonClass(state.enabled, false), "disabled:cursor-progress disabled:opacity-60")}
      data-live-control={state.enabled ? "on" : "off"}
      disabled={state.pending}
      title={liveTitle(state)}
      type="button"
      onClick={onToggle}
    >
      <span className="relative flex">
        <Icon size={18} />
        {state.enabled || state.error ? <FooterDot data="data-live-control-dot" error={state.error !== null} /> : null}
      </span>
    </button>
  )
}

function KeepAwakeButton({ state, onToggle }: { state: KeepAwake; onToggle: () => void }) {
  const Icon = state.active ? RiCupFill : RiCupLine
  return (
    <button
      aria-busy={state.pending || undefined}
      aria-label="Keep awake"
      aria-pressed={state.active}
      className={cx(buttonClass(state.active, false), "disabled:cursor-progress disabled:opacity-60")}
      data-keep-awake={state.active ? "on" : "off"}
      disabled={state.pending}
      title={keepAwakeTitle(state)}
      type="button"
      onClick={onToggle}
    >
      <span className="relative flex">
        <Icon size={18} />
        {state.active || state.issue ? <FooterDot data="data-keep-awake-dot" error={state.issue !== null} /> : null}
      </span>
    </button>
  )
}

export function SidebarFooterNav({
  places,
  machines,
  touch = false,
  keepAwake,
  live,
  onSelect,
  onToggleKeepAwake,
  onToggleLive,
}: {
  places: readonly PlaceSnapshot[]
  machines: ReactNode
  touch?: boolean
  keepAwake?: KeepAwake
  live?: LiveToggle
  onSelect: (view: FooterView) => void
  onToggleKeepAwake?: () => void
  onToggleLive?: () => void
}) {
  const view = viewStore.use((current) => current)
  const showKeepAwake = !touch && keepAwake?.supported === true && onToggleKeepAwake !== undefined
  const showLive = !touch && live !== undefined && onToggleLive !== undefined
  const columns = 3 + Number(showKeepAwake) + Number(showLive)
  return (
    <div className={cx("grid gap-1", columns === 5 ? "grid-cols-5" : columns === 4 ? "grid-cols-4" : "grid-cols-3")} data-footer-nav="">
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
      {showKeepAwake ? <KeepAwakeButton state={keepAwake} onToggle={onToggleKeepAwake} /> : null}
      {showLive ? <LiveControlButton state={live} onToggle={onToggleLive} /> : null}
    </div>
  )
}
