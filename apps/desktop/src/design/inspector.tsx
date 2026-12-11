import { RiAddLine, RiDeleteBinLine, RiSubtractLine } from "@remixicon/react"
import { useState, type ReactNode } from "react"

import { cx } from "@/utils/cx"

import { deleteSelection, setBreakpoint } from "./actions"
import { KIND_ICONS } from "./layers-panel"
import { commit, designStore } from "./store"
import { inAutoLayout } from "./tree"
import { BREAKPOINTS, breakpointLabel, type AutoLayout, type DesignNode, type NodePatch } from "./types"

const INPUT = "h-7 w-full min-w-0 rounded-md bg-background-tertiary-default px-2 text-body-2-regular text-text-primary tabular-nums outline-none focus:ring-2 focus:ring-border-focus-ring disabled:opacity-50"
const LABEL = "text-caption-2-medium text-text-tertiary"
const HEX = /^#[0-9a-f]{6}$/i

function Section({ title, children, action }: { title: string; children: ReactNode; action?: ReactNode }) {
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

export function NumberField({ label, value, onCommit, disabled = false, min, max, step = 1 }: { label: string; value: number; onCommit: (value: number) => void; disabled?: boolean; min?: number; max?: number; step?: number }) {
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
        aria-label={label}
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

function TextField({ label, value, onCommit, multiline = false, mono = false }: { label: string; value: string; onCommit: (value: string) => void; multiline?: boolean; mono?: boolean }) {
  const [draft, setDraft] = useState<string | null>(null)
  const commitDraft = () => {
    if (draft !== null && draft !== value) onCommit(draft)
    setDraft(null)
  }
  const shared = {
    "aria-label": label,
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

function ColorField({ label, value, onCommit, onClear }: { label: string; value: string; onCommit: (value: string) => void; onClear?: () => void }) {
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

function Choice<T extends string>({ label, value, options, onChange }: { label: string; value: T; options: readonly { value: T; label: string }[]; onChange: (value: T) => void }) {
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

const DEFAULT_LAYOUT: AutoLayout = { direction: "column", gap: 12, padding: [16, 16, 16, 16], align: "start", justify: "start", wrap: false }

function NodeInspector({ page, node, flex }: { page: number; node: DesignNode; flex: boolean }) {
  const set = (patch: NodePatch, key: string | null = null) => commit(page, [{ op: "update", id: node.id, set: patch }], key)
  const Icon = KIND_ICONS[node.kind]
  const layout = node.layout
  const text = node.text
  const code = node.code
  return (
    <>
      <div className="flex items-center gap-2 border-b border-separator-border px-3 py-2.5">
        <Icon aria-hidden className="shrink-0 text-foreground-icon-secondary" size={16} />
        <span className="truncate text-body-2-medium text-text-primary" data-inspector-name="">
          {node.name}
        </span>
        <span className="ms-auto shrink-0 rounded-md bg-background-tertiary-default px-1.5 py-px text-caption-2-medium text-text-secondary capitalize">{node.kind}</span>
      </div>
      <Section title="Layout">
        {node.frame !== null ? (
          <Choice
            label="Breakpoint"
            options={BREAKPOINTS.map((breakpoint) => ({ value: breakpoint, label: breakpointLabel(breakpoint) }))}
            value={node.frame.breakpoint}
            onChange={(breakpoint) => {
              setBreakpoint(page, node, breakpoint)
            }}
          />
        ) : null}
        <div className="grid grid-cols-2 gap-2">
          <NumberField
            disabled={flex}
            label="X"
            value={node.x}
            onCommit={(x) => {
              set({ x })
            }}
          />
          <NumberField
            disabled={flex}
            label="Y"
            value={node.y}
            onCommit={(y) => {
              set({ y })
            }}
          />
          <NumberField
            label="W"
            min={0}
            value={node.width}
            onCommit={(width) => {
              set(node.frame !== null && node.frame.breakpoint !== "custom" ? { width, frame: { breakpoint: "custom" } } : { width })
            }}
          />
          <NumberField
            label="H"
            min={0}
            value={node.height}
            onCommit={(height) => {
              set(node.frame !== null && node.frame.breakpoint !== "custom" ? { height, frame: { breakpoint: "custom" } } : { height })
            }}
          />
        </div>
      </Section>
      {node.kind === "frame" || node.kind === "group" ? (
        <Section
          action={
            <button
              aria-label={layout === null ? "Add auto layout" : "Remove auto layout"}
              className="flex size-6 items-center justify-center rounded-md text-foreground-icon-secondary hover:bg-background-tertiary-default"
              type="button"
              onClick={() => {
                set({ layout: layout === null ? DEFAULT_LAYOUT : null })
              }}
            >
              {layout === null ? <RiAddLine aria-hidden size={14} /> : <RiSubtractLine aria-hidden size={14} />}
            </button>
          }
          title="Auto layout"
        >
          {layout === null ? (
            <p className="text-caption-1-regular text-text-tertiary">Stack children in a row or column.</p>
          ) : (
            <>
              <div className="grid grid-cols-2 gap-2">
                <Choice
                  label="Direction"
                  options={[
                    { value: "row", label: "Row" },
                    { value: "column", label: "Column" },
                  ]}
                  value={layout.direction}
                  onChange={(direction) => {
                    set({ layout: { direction } })
                  }}
                />
                <NumberField
                  label="Gap"
                  min={0}
                  value={layout.gap}
                  onCommit={(gap) => {
                    set({ layout: { gap } })
                  }}
                />
                <Choice
                  label="Align"
                  options={[
                    { value: "start", label: "Start" },
                    { value: "center", label: "Center" },
                    { value: "end", label: "End" },
                    { value: "stretch", label: "Stretch" },
                  ]}
                  value={layout.align}
                  onChange={(align) => {
                    set({ layout: { align } })
                  }}
                />
                <Choice
                  label="Justify"
                  options={[
                    { value: "start", label: "Start" },
                    { value: "center", label: "Center" },
                    { value: "end", label: "End" },
                    { value: "space_between", label: "Space between" },
                  ]}
                  value={layout.justify}
                  onChange={(justify) => {
                    set({ layout: { justify } })
                  }}
                />
              </div>
              <div className="grid grid-cols-4 gap-1.5">
                {(["Top", "Right", "Bottom", "Left"] as const).map((side, at) => (
                  <NumberField
                    key={side}
                    label={side}
                    min={0}
                    value={layout.padding[at] ?? 0}
                    onCommit={(value) => {
                      const padding = [...layout.padding]
                      padding[at] = value
                      set({ layout: { padding } })
                    }}
                  />
                ))}
              </div>
            </>
          )}
        </Section>
      ) : null}
      <Section title={node.kind === "text" ? "Text color" : "Fill"}>
        {node.style.fill === null ? (
          <button
            className="flex h-7 items-center gap-1.5 rounded-md px-1 text-body-2-medium text-text-secondary hover:text-text-primary"
            type="button"
            onClick={() => {
              set({ style: { fill: node.kind === "text" ? "var(--color-text-primary)" : "#d9dde5" } })
            }}
          >
            <RiAddLine aria-hidden size={14} />
            Add fill
          </button>
        ) : (
          <ColorField
            label="Fill"
            value={node.style.fill}
            onClear={() => {
              set({ style: { fill: null } })
            }}
            onCommit={(fill) => {
              set({ style: { fill } }, "fill")
            }}
          />
        )}
      </Section>
      {node.kind !== "text" ? (
        <Section title="Stroke">
          {node.style.stroke === null ? (
            <button
              className="flex h-7 items-center gap-1.5 rounded-md px-1 text-body-2-medium text-text-secondary hover:text-text-primary"
              type="button"
              onClick={() => {
                set({ style: { stroke: { color: "#1f2937", width: 1 } } })
              }}
            >
              <RiAddLine aria-hidden size={14} />
              Add stroke
            </button>
          ) : (
            <>
              <ColorField
                label="Stroke"
                value={node.style.stroke.color}
                onClear={() => {
                  set({ style: { stroke: null } })
                }}
                onCommit={(color) => {
                  set({ style: { stroke: { color } } }, "stroke")
                }}
              />
              <NumberField
                label="Stroke width"
                max={100}
                min={0}
                value={node.style.stroke.width}
                onCommit={(width) => {
                  set({ style: { stroke: { width } } })
                }}
              />
            </>
          )}
        </Section>
      ) : null}
      <Section title="Appearance">
        <div className="grid grid-cols-2 gap-2">
          <NumberField
            disabled={node.kind === "ellipse"}
            label="Radius"
            max={10000}
            min={0}
            value={node.style.radius}
            onCommit={(radius) => {
              set({ style: { radius } })
            }}
          />
          <NumberField
            label="Opacity %"
            max={100}
            min={0}
            value={node.style.opacity * 100}
            onCommit={(opacity) => {
              set({ style: { opacity: opacity / 100 } })
            }}
          />
        </div>
      </Section>
      {text !== null ? (
        <Section title="Typography">
          <TextField
            label="Content"
            multiline
            value={text.content}
            onCommit={(content) => {
              set({ text: { content } })
            }}
          />
          <div className="grid grid-cols-2 gap-2">
            <NumberField
              label="Size"
              max={1000}
              min={1}
              value={text.fontSize}
              onCommit={(fontSize) => {
                set({ text: { fontSize } })
              }}
            />
            <Choice
              label="Weight"
              options={[300, 400, 500, 600, 700, 800].map((weight) => ({ value: String(weight), label: String(weight) }))}
              value={String(text.fontWeight)}
              onChange={(fontWeight) => {
                set({ text: { fontWeight: Number(fontWeight) } })
              }}
            />
            <NumberField
              label="Line height"
              max={5}
              min={0.5}
              step={0.1}
              value={text.lineHeight}
              onCommit={(lineHeight) => {
                set({ text: { lineHeight } })
              }}
            />
            <Choice
              label="Align"
              options={[
                { value: "left", label: "Left" },
                { value: "center", label: "Center" },
                { value: "right", label: "Right" },
              ]}
              value={text.align}
              onChange={(align) => {
                set({ text: { align } })
              }}
            />
          </div>
        </Section>
      ) : null}
      {code !== null ? (
        <Section title="Code">
          <Choice
            label="Language"
            options={[
              { value: "html", label: "HTML (rendered, no scripts)" },
              { value: "jsx", label: "JSX (shown as code)" },
            ]}
            value={code.language}
            onChange={(language) => {
              set({ code: { language } })
            }}
          />
          <TextField
            label="Source"
            mono
            multiline
            value={code.source}
            onCommit={(source) => {
              set({ code: { source } })
            }}
          />
        </Section>
      ) : null}
    </>
  )
}

export function Inspector() {
  const page = designStore.use((state) => state.activePage)
  const selection = designStore.use((state) => state.selection)
  const entry = designStore.use((state) => (state.activePage === null ? undefined : state.cache.get(state.activePage)))
  const node = selection.length === 1 && entry !== undefined ? entry.index.byId.get(selection[0] ?? "") : undefined
  return (
    <aside className="flex w-[264px] shrink-0 flex-col overflow-hidden border-l border-separator-border bg-background-secondary-default" data-design-inspector="">
      <div className="flex h-10 shrink-0 items-center gap-1 border-b border-separator-border px-2" role="tablist" aria-label="Inspector">
        <span aria-selected className="rounded-lg bg-background-tertiary-default px-2.5 py-1 text-body-2-medium text-text-primary" role="tab">
          Style
        </span>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto" role="tabpanel">
        {page !== null && entry !== undefined && node !== undefined ? (
          <NodeInspector key={node.id} flex={inAutoLayout(entry.index, node)} node={node} page={page} />
        ) : selection.length > 1 ? (
          <div className="flex flex-col gap-3 px-3 py-3">
            <p className="text-body-2-medium text-text-primary">{selection.length} layers selected</p>
            <button className="flex h-8 items-center gap-1.5 rounded-lg px-2 text-body-2-medium text-text-destructive hover:bg-background-tertiary-default" type="button" onClick={deleteSelection}>
              <RiDeleteBinLine aria-hidden size={14} />
              Delete layers
            </button>
          </div>
        ) : (
          <p className="px-3 py-3 text-caption-1-regular text-text-tertiary">Select a layer to edit its layout, fill, stroke, text or code.</p>
        )}
      </div>
    </aside>
  )
}
