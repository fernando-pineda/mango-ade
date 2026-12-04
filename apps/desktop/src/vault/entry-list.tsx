import { useRef, useState } from "react"
import { useVirtualizer } from "@tanstack/react-virtual"
import { DropdownMenu, IconButton, Text } from "rift-ds"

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
  icon,
  disabled = false,
  onClick,
}: {
  label: string
  icon: string
  disabled?: boolean
  onClick: () => void
}) {
  return (
    <IconButton disabled={disabled} icon={icon} label={label} size="compact" variant="tertiary" onClick={onClick} />
  )
}

function CopyPasswordAction({ name, copy }: { name: string; copy: EntryActions["copyPassword"] }) {
  const [copied, setCopied] = useState(false)
  return (
    <RowAction
      icon={copied ? "check" : "content_copy"}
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
    />
  )
}

function CopyToOtherAction({ name, targets, copy }: { name: string; targets: readonly CopyTarget[]; copy: EntryActions["copyToOther"] }) {
  if (targets.length === 0) {
    return <RowAction disabled icon="send" label="No other machine is connected" onClick={() => {}} />
  }
  if (targets.length === 1) {
    return targets.map((target) => (
      <RowAction
        key={target.place}
        icon="send"
        label={`Copy to ${target.label}`}
        onClick={() => {
          copy(name, target.place)
        }}
      />
    ))
  }
  return (
    <DropdownMenu
      items={targets.map((target) => ({
        label: target.label,
        onClick: () => {
          copy(name, target.place)
        },
      }))}
      trigger={<IconButton icon="send" label="Copy to another machine" size="compact" variant="tertiary" />}
    />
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
    <div
      className="group flex h-full items-center gap-3 rounded-md px-3 hover:bg-[var(--color-action-passive-bg-hover)]"
      data-entry={entry.name}
    >
      <div className="flex w-56 min-w-0 shrink-0 flex-col">
        <Text as="span" title={entry.name} truncate weight="emphasis">
          {entry.name}
        </Text>
        <Text as="span" tier="caption" title={entry.user} tone="neutral" truncate>
          {entry.user}
        </Text>
      </div>
      <div className="w-44 min-w-0 shrink-0">
        <Text
          as="span"
          className={password === undefined ? "block" : "block select-text"}
          data-password={password === undefined ? "masked" : "shown"}
          tier="code"
          title={password}
          tone={password === undefined ? "neutral" : "default"}
          truncate
        >
          {password ?? MASK}
        </Text>
      </div>
      <Text as="span" className="min-w-0 flex-1" tier="caption" title={entry.note} tone="neutral" truncate>
        {entry.note}
      </Text>
      <div className="flex shrink-0 items-center gap-0.5">
        <RowAction
          icon={password === undefined ? "visibility" : "visibility_off"}
          label={password === undefined ? "Show password" : "Hide password"}
          onClick={() => {
            actions.toggleReveal(entry.name)
          }}
        />
        <CopyPasswordAction copy={actions.copyPassword} name={entry.name} />
        <RowAction
          icon="edit"
          label="Edit"
          onClick={() => {
            actions.edit(entry)
          }}
        />
        <CopyToOtherAction copy={actions.copyToOther} name={entry.name} targets={targets} />
        <RowAction
          icon="delete"
          label="Delete"
          onClick={() => {
            actions.remove(entry.name)
          }}
        />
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
