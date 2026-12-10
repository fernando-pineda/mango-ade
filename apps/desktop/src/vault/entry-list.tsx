import { RiCheckLine, RiDeleteBinLine, RiEyeLine, RiEyeOffLine, RiFileCopyLine, RiPencilLine, RiSendPlaneLine } from "@remixicon/react"
import { useRef, useState, type ReactNode } from "react"
import { useVirtualizer } from "@tanstack/react-virtual"
import { AnimatePresence, motion } from "motion/react"

import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/base/dropdown-menu/dropdown-menu"
import type { PlaceId, VaultEntry } from "@/lib/ipc"

const ROW_HEIGHT = 52
const COPIED_MS = 1500
const MASK = "••••••••"

export type CopyTarget = { place: PlaceId; label: string }

export type EntryActions = {
  toggleReveal: (name: string) => void
  copyPassword: (name: string) => Promise<boolean>
  edit: (entry: VaultEntry) => void
  copyToOther: (name: string, target: PlaceId) => void
  remove: (name: string) => void
}

function RowAction({
  label,
  disabled = false,
  onClick,
  children,
}: {
  label: string
  disabled?: boolean
  onClick: () => void
  children: ReactNode
}) {
  return (
    <button
      aria-label={label}
      className="flex size-7 items-center justify-center rounded-lg text-foreground-icon-secondary transition-colors hover:bg-background-tertiary-default hover:text-text-primary disabled:pointer-events-none disabled:opacity-40"
      disabled={disabled}
      title={label}
      type="button"
      onClick={onClick}
    >
      {children}
    </button>
  )
}

function CopyPasswordAction({ name, copy }: { name: string; copy: EntryActions["copyPassword"] }) {
  const [copied, setCopied] = useState(false)
  return (
    <RowAction
      label="Copy password"
      onClick={() => {
        void copy(name).then((done) => {
          if (!done) return
          setCopied(true)
          setTimeout(() => {
            setCopied(false)
          }, COPIED_MS)
        })
      }}
    >
      <AnimatePresence initial={false} mode="wait">
        <motion.span
          key={copied ? "copied" : "copy"}
          animate={{ opacity: 1, scale: 1 }}
          className="flex"
          exit={{ opacity: 0, scale: 0.6 }}
          initial={{ opacity: 0, scale: 0.6 }}
          transition={{ duration: 0.12 }}
        >
          {copied ? <RiCheckLine className="text-state-success-text" size={14} /> : <RiFileCopyLine size={14} />}
        </motion.span>
      </AnimatePresence>
    </RowAction>
  )
}

function CopyToOtherAction({ name, targets, copy }: { name: string; targets: readonly CopyTarget[]; copy: EntryActions["copyToOther"] }) {
  if (targets.length === 0) {
    return (
      <RowAction disabled label="No other machine is connected" onClick={() => {}}>
        <RiSendPlaneLine size={14} />
      </RowAction>
    )
  }
  if (targets.length === 1) {
    return targets.map((target) => (
      <RowAction
        key={target.place}
        label={`Copy to ${target.label}`}
        onClick={() => {
          copy(name, target.place)
        }}
      >
        <RiSendPlaneLine size={14} />
      </RowAction>
    ))
  }
  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        aria-label="Copy to another machine"
        className="flex size-7 items-center justify-center rounded-lg text-foreground-icon-secondary transition-colors hover:bg-background-tertiary-default hover:text-text-primary"
        title="Copy to another machine"
      >
        <RiSendPlaneLine size={14} />
      </DropdownMenuTrigger>
      <DropdownMenuContent>
        {targets.map((target) => (
          <DropdownMenuItem
            key={target.place}
            onClick={() => {
              copy(name, target.place)
            }}
          >
            {target.label}
          </DropdownMenuItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  )
}

function EntryRow({
  entry,
  password,
  targets,
  actions,
}: {
  entry: VaultEntry
  password: string | undefined
  targets: readonly CopyTarget[]
  actions: EntryActions
}) {
  return (
    <div className="group flex h-full items-center gap-3 rounded-xl px-3 hover:bg-background-secondary-hover" data-entry={entry.name}>
      <div className="flex w-56 min-w-0 shrink-0 flex-col">
        <span className="truncate text-body-medium text-text-primary" title={entry.name}>{entry.name}</span>
        <span className="truncate text-body-2-regular text-text-secondary" title={entry.user}>{entry.user}</span>
      </div>
      <div className="w-44 min-w-0 shrink-0 font-mono text-body-2-regular">
        <AnimatePresence initial={false} mode="wait">
          <motion.span
            key={password === undefined ? "masked" : "shown"}
            animate={{ opacity: 1 }}
            className={password === undefined ? "block truncate text-text-secondary" : "block truncate select-text"}
            data-password={password === undefined ? "masked" : "shown"}
            exit={{ opacity: 0 }}
            initial={{ opacity: 0 }}
            title={password}
            transition={{ duration: 0.12 }}
          >
            {password ?? MASK}
          </motion.span>
        </AnimatePresence>
      </div>
      <span className="min-w-0 flex-1 truncate text-body-2-regular text-text-secondary" title={entry.note}>{entry.note}</span>
      <div className="flex shrink-0 items-center gap-0.5">
        <RowAction
          label={password === undefined ? "Show password" : "Hide password"}
          onClick={() => {
            actions.toggleReveal(entry.name)
          }}
        >
          {password === undefined ? <RiEyeLine size={14} /> : <RiEyeOffLine size={14} />}
        </RowAction>
        <CopyPasswordAction copy={actions.copyPassword} name={entry.name} />
        <RowAction
          label="Edit"
          onClick={() => {
            actions.edit(entry)
          }}
        >
          <RiPencilLine size={14} />
        </RowAction>
        <CopyToOtherAction copy={actions.copyToOther} name={entry.name} targets={targets} />
        <RowAction
          label="Delete"
          onClick={() => {
            actions.remove(entry.name)
          }}
        >
          <RiDeleteBinLine size={14} />
        </RowAction>
      </div>
    </div>
  )
}

export function EntryList({
  entries,
  revealed,
  targets,
  actions,
}: {
  entries: readonly VaultEntry[]
  revealed: ReadonlyMap<string, string>
  targets: readonly CopyTarget[]
  actions: EntryActions
}) {
  const scroller = useRef<HTMLDivElement>(null)
  const virtualizer = useVirtualizer({
    count: entries.length,
    getScrollElement: () => scroller.current,
    estimateSize: () => ROW_HEIGHT,
    overscan: 8,
  })

  return (
    <div ref={scroller} className="min-h-0 flex-1 overflow-y-auto px-2 pb-2">
      <div className="relative w-full" style={{ height: virtualizer.getTotalSize() }}>
        {virtualizer.getVirtualItems().map((item) => {
          const entry = entries[item.index]
          if (!entry) return null
          return (
            <div
              key={entry.name}
              className="absolute inset-x-0 top-0"
              style={{ height: item.size, transform: `translateY(${String(item.start)}px)` }}
            >
              <EntryRow actions={actions} entry={entry} password={revealed.get(entry.name)} targets={targets} />
            </div>
          )
        })}
      </div>
    </div>
  )
}
