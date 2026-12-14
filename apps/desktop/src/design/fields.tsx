import { RiSubtractLine } from "@remixicon/react"
import { useEffect, useRef, useState, type KeyboardEvent, type ReactNode } from "react"

import { cx } from "@/utils/cx"

import { RiLinksLine, RiLinkUnlink, RiPaletteLine } from "./icons"
import { designStore } from "./store"
import { tokenNames, type TokenCategory } from "./tokens"

export const INPUT = "h-7 w-full min-w-0 rounded-md bg-background-tertiary-default px-2 text-body-2-regular text-text-primary tabular-nums outline-none focus:ring-2 focus:ring-border-focus-ring disabled:opacity-50"
export const LABEL = "text-caption-2-medium text-text-secondary"
const HEX = /^#[0-9a-f]{6}$/i

export function Section({ title, children, action }: { title: string; children: ReactNode; action?: ReactNode }) {
  return (
    <section className="flex flex-col gap-2 border-b border-separator-border px-3 py-3">
      <div className="flex items-center justify-between">
        <h3 className="text-caption-1-semibold text-text-primary">{title}</h3>
        {action}
      </div>
      {children}
    </section>
  )
}

export function NumberField({ label, name, value, onCommit, disabled = false, min, max, step = 1 }: { label: string; name?: string; value: number; onCommit: (value: number) => void; disabled?: boolean; min?: number; max?: number; step?: number }) {
  const [draft, setDraft] = useState<string | null>(null)
  const commitDraft = () => {
    if (draft === null) return
    const parsed = Number(draft)
    setDraft(null)
    if (!Number.isFinite(parsed)) return
    const clamped = Math.min(max ?? Infinity, Math.max(min ?? -Infinity, parsed))
    if (clamped !== value) onCommit(Math.round(clamped * 100) / 100)
  }
  return (
    <label className="flex min-w-0 flex-col gap-1">
      <span className={LABEL}>{label}</span>
      <input
        aria-label={name ?? label}
        className={INPUT}
        disabled={disabled}
        inputMode="decimal"
        step={step}
        type="text"
        value={draft ?? String(Math.round(value * 100) / 100)}
        onBlur={commitDraft}
        onChange={(event) => {
          setDraft(event.target.value)
        }}
        onKeyDown={(event) => {
          event.stopPropagation()
          if (event.key === "Enter") commitDraft()
          if (event.key === "Escape") setDraft(null)
          if (event.key === "ArrowUp" || event.key === "ArrowDown") {
            event.preventDefault()
            const next = Math.min(max ?? Infinity, Math.max(min ?? -Infinity, value + (event.key === "ArrowUp" ? 1 : -1) * step * (event.shiftKey ? 10 : 1)))
            onCommit(Math.round(next * 100) / 100)
          }
        }}
      />
    </label>
  )
}

export function TextField({ label, value, onCommit, multiline = false, mono = false }: { label: string; value: string; onCommit: (value: string) => void; multiline?: boolean; mono?: boolean }) {
  const [draft, setDraft] = useState<string | null>(null)
  const commitDraft = () => {
    if (draft !== null && draft !== value) onCommit(draft)
    setDraft(null)
  }
  const shared = {
    "aria-label": label,
    title: draft ?? value,
    value: draft ?? value,
    onBlur: commitDraft,
    onChange: (event: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => {
      setDraft(event.target.value)
    },
    onKeyDown: (event: React.KeyboardEvent) => {
      event.stopPropagation()
      if (event.key === "Escape") setDraft(null)
      if (event.key === "Enter" && (!multiline || event.metaKey || event.ctrlKey)) commitDraft()
    },
  }
  return (
    <label className="flex min-w-0 flex-col gap-1">
      <span className={LABEL}>{label}</span>
      {multiline ? <textarea {...shared} className={cx(INPUT, "h-auto min-h-20 resize-y py-1.5", mono && "font-mono text-[12px]")} rows={mono ? 8 : 3} spellCheck={!mono} /> : <input {...shared} className={INPUT} />}
    </label>
  )
}

export function ColorField({ label, value, onCommit, onClear }: { label: string; value: string; onCommit: (value: string) => void; onClear?: () => void }) {
  return (
    <div className="flex items-end gap-1.5">
      <label className="relative size-7 shrink-0 cursor-pointer overflow-hidden rounded-md shadow-[inset_0_0_0_1px_var(--color-separator-border)]" style={{ background: value }}>
        <input
          aria-label={`${label} color`}
          className="absolute inset-0 cursor-pointer opacity-0"
          type="color"
          value={HEX.test(value) ? value : "#000000"}
          onChange={(event) => {
            onCommit(event.target.value)
          }}
        />
      </label>
      <div className="min-w-0 flex-1">
        <TextField label={label} value={value} onCommit={onCommit} />
      </div>
      {onClear !== undefined ? (
        <button aria-label={`Remove ${label.toLowerCase()}`} className="flex size-7 shrink-0 items-center justify-center rounded-md text-foreground-icon-tertiary hover:bg-background-tertiary-default" type="button" onClick={onClear}>
          <RiSubtractLine aria-hidden size={14} />
        </button>
      ) : null}
    </div>
  )
}

export function Choice<T extends string>({ label, value, options, onChange }: { label: string; value: T; options: readonly { value: T; label: string }[]; onChange: (value: T) => void }) {
  return (
    <label className="flex min-w-0 flex-col gap-1">
      <span className={LABEL}>{label}</span>
      <select
        aria-label={label}
        className={cx(INPUT, "cursor-pointer")}
        value={value}
        onChange={(event) => {
          const picked = options.find((option) => option.value === event.target.value)
          if (picked !== undefined) onChange(picked.value)
        }}
      >
        {options.map((option) => (
          <option key={option.value} value={option.value}>
            {option.label}
          </option>
        ))}
      </select>
    </label>
  )
}

export const ICON_BUTTON = "flex size-6 shrink-0 cursor-pointer items-center justify-center rounded-md text-foreground-icon-secondary hover:bg-background-tertiary-default outline-none focus-visible:ring-2 focus-visible:ring-border-focus-ring"

export function Slider({ label, value, min, max, step = 1, suffix = "", live = false, disabled = false, onCommit }: { label: string; value: number; min: number; max: number; step?: number; suffix?: string; live?: boolean; disabled?: boolean; onCommit: (value: number) => void }) {
  const [draft, setDraft] = useState<number | null>(null)
  const pending = useRef<{ timer: number; value: number | null }>({ timer: 0, value: null })
  const shown = draft ?? value
  useEffect(() => () => {
    window.clearTimeout(pending.current.timer)
  }, [])
  const release = () => {
    window.clearTimeout(pending.current.timer)
    pending.current = { timer: 0, value: null }
    if (draft !== null && draft !== value) onCommit(draft)
    setDraft(null)
  }
  return (
    <label className="flex min-w-0 flex-col gap-1">
      <span className="flex items-center justify-between">
        <span className={LABEL}>{label}</span>
        <span className="text-caption-2-medium text-text-secondary tabular-nums" data-slider-value={label}>
          {Math.round(shown * 100) / 100}
          {suffix}
        </span>
      </span>
      <input
        aria-label={label}
        className="h-4 w-full cursor-pointer accent-accent-500 disabled:cursor-default disabled:opacity-50"
        disabled={disabled}
        max={max}
        min={min}
        step={step}
        type="range"
        value={shown}
        onBlur={release}
        onChange={(event) => {
          const next = Number(event.target.value)
          setDraft(next)
          if (!live) return
          pending.current.value = next
          if (pending.current.timer !== 0) return
          pending.current.timer = window.setTimeout(() => {
            const latest = pending.current.value
            pending.current = { timer: 0, value: null }
            if (latest !== null) onCommit(latest)
          }, 50)
        }}
        onKeyDown={(event) => {
          event.stopPropagation()
        }}
        onKeyUp={release}
        onPointerUp={release}
      />
    </label>
  )
}

export function Toggle({ label, pressed, onChange, children }: { label: string; pressed: boolean; onChange: (pressed: boolean) => void; children?: ReactNode }) {
  return (
    <button
      aria-label={label}
      aria-pressed={pressed}
      className={cx("flex h-7 cursor-pointer items-center justify-center gap-1 rounded-md px-2 text-caption-1-medium outline-none focus-visible:ring-2 focus-visible:ring-border-focus-ring", pressed ? "bg-accent-500 text-white" : "bg-background-tertiary-default text-text-secondary hover:text-text-primary")}
      title={label}
      type="button"
      onClick={() => {
        onChange(!pressed)
      }}
    >
      {children ?? label}
    </button>
  )
}

export function LinkToggle({ linked, onChange, label }: { linked: boolean; onChange: (linked: boolean) => void; label: string }) {
  return (
    <button aria-label={label} aria-pressed={linked} className={ICON_BUTTON} title={label} type="button" onClick={() => {
      onChange(!linked)
    }}>
      {linked ? <RiLinksLine aria-hidden size={14} /> : <RiLinkUnlink aria-hidden size={14} />}
    </button>
  )
}

export function TokenPicker({ category, bound, label, onBind }: { category: TokenCategory; bound: string | null; label: string; onBind: (token: string | null) => void }) {
  const tokens = designStore.use((state) => state.project?.settings.tokens)
  const [open, setOpen] = useState(false)
  const root = useRef<HTMLDivElement>(null)
  const trigger = useRef<HTMLButtonElement>(null)
  const names = tokens === undefined ? [] : tokenNames(tokens, category)
  useEffect(() => {
    if (!open) return
    root.current?.querySelector<HTMLElement>("[role^=menuitem]")?.focus()
    const away = (event: PointerEvent) => {
      if (!(event.target instanceof Node && root.current?.contains(event.target) === true)) setOpen(false)
    }
    document.addEventListener("pointerdown", away)
    return () => {
      document.removeEventListener("pointerdown", away)
    }
  }, [open])
  const onMenuKey = (event: KeyboardEvent<HTMLDivElement>) => {
    event.stopPropagation()
    if (event.key === "Escape") {
      setOpen(false)
      trigger.current?.focus()
      return
    }
    if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return
    event.preventDefault()
    const items = [...event.currentTarget.querySelectorAll<HTMLElement>("[role^=menuitem]")]
    const at = items.findIndex((item) => item === document.activeElement)
    items[(at + (event.key === "ArrowDown" ? 1 : -1) + items.length) % items.length]?.focus()
  }
  return (
    <div ref={root} className="relative">
      <button
        ref={trigger}
        aria-expanded={open}
        aria-haspopup="menu"
        aria-label={bound === null ? `Bind ${label} to a token` : `${label} bound to ${bound}`}
        className={cx(ICON_BUTTON, bound !== null && "bg-accent-500/12 text-accent-500")}
        data-token-picker={label}
        title={bound === null ? "Bind to a token" : `Token: ${bound}`}
        type="button"
        onClick={() => {
          setOpen((value) => !value)
        }}
      >
        <RiPaletteLine aria-hidden size={14} />
      </button>
      {open ? (
        <div className="absolute top-7 right-0 z-20 flex max-h-56 w-44 flex-col overflow-y-auto rounded-lg border border-separator-border bg-background-primary-default p-1 shadow-[0_8px_24px_-8px_rgb(0_0_0/0.25)]" role="menu" aria-label={`${label} tokens`} onKeyDown={onMenuKey}>
          {names.length === 0 ? <span className="px-2 py-1 text-caption-1-regular text-text-tertiary">No {category} tokens</span> : null}
          {names.map((name) => (
            <button
              key={name}
              aria-checked={bound === name}
              className={cx("flex h-7 cursor-pointer items-center gap-2 rounded-md px-2 text-left text-body-2-regular", bound === name ? "bg-background-tertiary-default text-text-primary" : "text-text-secondary hover:bg-background-tertiary-default")}
              data-token-option={name}
              role="menuitemradio"
              type="button"
              onClick={() => {
                onBind(name)
                setOpen(false)
              }}
            >
              {category === "colors" ? <span className="size-3 shrink-0 rounded-sm shadow-[inset_0_0_0_1px_rgb(0_0_0/0.15)]" style={{ background: tokens?.colors[name] }} /> : null}
              <span className="truncate">{name}</span>
            </button>
          ))}
          {bound !== null ? (
            <button className="flex h-7 cursor-pointer items-center gap-2 rounded-md px-2 text-left text-body-2-regular text-text-destructive hover:bg-background-tertiary-default" role="menuitem" type="button" onClick={() => {
              onBind(null)
              setOpen(false)
            }}>
              <RiSubtractLine aria-hidden size={14} />
              Unbind
            </button>
          ) : null}
        </div>
      ) : null}
    </div>
  )
}
