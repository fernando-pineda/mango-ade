import { RiAddLine, RiDeleteBinLine, RiSubtractLine } from "@remixicon/react"
import { useState } from "react"

import { cx } from "@/utils/cx"

import { Choice, ColorField, ICON_BUTTON, LABEL, LinkToggle, NumberField, Section, TextField, TokenPicker, Toggle } from "./fields"
import { parseGradient, serializeGradient, type Gradient } from "./gradient"
import { RiGridLine, RiLayoutMasonryLine } from "./icons"
import { colorToken, tokenVar } from "./tokens"
import { BLEND_MODES, FONT_UNITS, LINE_HEIGHT_UNITS, type AutoLayout, type Bindable, type DesignNode, type FontUnit, type LayoutMode, type LineHeightUnit, type NodePatch, type Shadow } from "./types"

export type Setter = (patch: NodePatch, key?: string | null) => void

export const DEFAULT_LAYOUT: AutoLayout = { direction: "column", gap: 12, padding: [16, 16, 16, 16], align: "start", justify: "start", wrap: false }

const MODES: readonly { value: LayoutMode; label: string }[] = [
  { value: "flex", label: "Flex" },
  { value: "grid", label: "Grid" },
  { value: "masonry", label: "Masonry" },
]

function Bound({ node, set, binding, category, label, children }: { node: DesignNode; set: Setter; binding: Bindable; category: "spacing" | "radii" | "typography" | "shadows"; label: string; children: React.ReactNode }) {
  const token = node.bindings?.[binding] ?? null
  return (
    <div className="flex min-w-0 items-end gap-1">
      <div className="min-w-0 flex-1">
        {token === null ? (
          children
        ) : (
          <div className="flex min-w-0 flex-col gap-1">
            <span className={LABEL}>{label}</span>
            <span className="flex h-7 items-center truncate rounded-md bg-accent-500/12 px-2 text-body-2-medium text-accent-500" data-bound-token={binding}>
              {token}
            </span>
          </div>
        )}
      </div>
      <TokenPicker bound={token} category={category} label={label} onBind={(next) => {
        set({ bindings: { [binding]: next } })
      }} />
    </div>
  )
}

export function LayoutModeSection({ node, set }: { node: DesignNode; set: Setter }) {
  const layout = node.layout
  const mode = layout?.mode ?? "flex"
  const [split, setSplit] = useState(false)
  const linked = !split && (layout === null || layout.padding.every((value) => value === layout.padding[0]))
  return (
    <Section
      action={
        <button aria-label={layout === null ? "Add layout" : "Remove layout"} className={ICON_BUTTON} type="button" onClick={() => {
          set({ layout: layout === null ? DEFAULT_LAYOUT : null })
        }}>
          {layout === null ? <RiAddLine aria-hidden size={14} /> : <RiSubtractLine aria-hidden size={14} />}
        </button>
      }
      title="Layout mode"
    >
      {layout === null ? (
        <p className="text-caption-1-regular text-text-tertiary">Lay children out as flex, grid or masonry.</p>
      ) : (
        <>
          <div className="grid grid-cols-3 gap-1" role="radiogroup" aria-label="Layout mode">
            {MODES.map((item) => (
              <button
                key={item.value}
                aria-checked={mode === item.value}
                className={cx("flex h-7 cursor-pointer items-center justify-center gap-1 rounded-md text-caption-1-medium", mode === item.value ? "bg-accent-500 text-white" : "bg-background-tertiary-default text-text-secondary hover:text-text-primary")}
                data-layout-mode={item.value}
                role="radio"
                type="button"
                onClick={() => {
                  set({ layout: item.value === "flex" ? { mode: "flex" } : item.value === "grid" ? { mode: "grid", columns: layout.columns ?? "3", columnGap: layout.columnGap ?? layout.gap, rowGap: layout.rowGap ?? layout.gap } : { mode: "masonry", columns: /^\d+$/.test(layout.columns ?? "") ? layout.columns : "3", columnGap: layout.columnGap ?? layout.gap, rowGap: layout.rowGap ?? layout.gap } })
                }}
              >
                {item.value === "grid" ? <RiGridLine aria-hidden size={12} /> : item.value === "masonry" ? <RiLayoutMasonryLine aria-hidden size={12} /> : null}
                {item.label}
              </button>
            ))}
          </div>
          {mode === "flex" ? (
            <div className="grid grid-cols-2 gap-2">
              <Choice label="Direction" options={[{ value: "row", label: "Row" }, { value: "column", label: "Column" }]} value={layout.direction} onChange={(direction) => {
                set({ layout: { direction } })
              }} />
              <Bound binding="gap" category="spacing" label="Gap" node={node} set={set}>
                <NumberField label="Gap" min={0} value={layout.gap} onCommit={(gap) => {
                  set({ layout: { gap } })
                }} />
              </Bound>
              <Choice label="Wrap" options={[{ value: "nowrap", label: "No wrap" }, { value: "wrap", label: "Wrap" }]} value={layout.wrap ? "wrap" : "nowrap"} onChange={(wrap) => {
                set({ layout: { wrap: wrap === "wrap" } })
              }} />
            </div>
          ) : (
            <>
              <div className="grid grid-cols-2 gap-2">
                {mode === "grid" ? (
                  <>
                    <TextField label="Columns" value={layout.columns ?? "3"} onCommit={(columns) => {
                      set({ layout: { columns: columns.trim() === "" ? null : columns.trim() } })
                    }} />
                    <TextField label="Rows" value={layout.rows ?? ""} onCommit={(rows) => {
                      set({ layout: { rows: rows.trim() === "" ? null : rows.trim() } })
                    }} />
                    <Choice label="Auto flow" options={[{ value: "row", label: "Row" }, { value: "column", label: "Column" }, { value: "dense", label: "Dense" }]} value={layout.autoFlow ?? "row"} onChange={(autoFlow) => {
                      set({ layout: { autoFlow } })
                    }} />
                  </>
                ) : (
                  <NumberField label="Columns" max={12} min={2} value={Number(layout.columns ?? 3) || 3} onCommit={(columns) => {
                    set({ layout: { columns: String(Math.round(columns)) } })
                  }} />
                )}
                <Bound binding="columnGap" category="spacing" label="Column gap" node={node} set={set}>
                  <NumberField label="Column gap" min={0} value={layout.columnGap ?? layout.gap} onCommit={(columnGap) => {
                    set({ layout: { columnGap } })
                  }} />
                </Bound>
                <Bound binding="rowGap" category="spacing" label="Row gap" node={node} set={set}>
                  <NumberField label="Row gap" min={0} value={layout.rowGap ?? layout.gap} onCommit={(rowGap) => {
                    set({ layout: { rowGap } })
                  }} />
                </Bound>
              </div>
            </>
          )}
          {mode !== "masonry" ? (
            <div className="grid grid-cols-2 gap-2">
              <Choice label="Align" options={[{ value: "start", label: "Start" }, { value: "center", label: "Center" }, { value: "end", label: "End" }, { value: "stretch", label: "Stretch" }]} value={layout.align} onChange={(align) => {
                set({ layout: { align } })
              }} />
              <Choice label="Justify" options={[{ value: "start", label: "Start" }, { value: "center", label: "Center" }, { value: "end", label: "End" }, { value: "space_between", label: "Space between" }]} value={layout.justify} onChange={(justify) => {
                set({ layout: { justify } })
              }} />
            </div>
          ) : null}
          <div className="flex items-center justify-between">
            <span className={LABEL}>Padding</span>
            <div className="flex items-center gap-1">
              <LinkToggle label={linked ? "Unlink padding" : "Link padding"} linked={linked} onChange={(link) => {
                setSplit(!link)
                if (link) set({ layout: { padding: [layout.padding[0], layout.padding[0], layout.padding[0], layout.padding[0]] } })
              }} />
              <TokenPicker bound={node.bindings?.padding ?? null} category="spacing" label="Padding" onBind={(token) => {
                set({ bindings: { padding: token } })
              }} />
            </div>
          </div>
          {linked ? (
            <NumberField label="All sides" min={0} value={layout.padding[0]} onCommit={(value) => {
              set({ layout: { padding: [value, value, value, value] } })
            }} />
          ) : (
            <div className="grid grid-cols-4 gap-1.5">
              {(["Top", "Right", "Bottom", "Left"] as const).map((side, at) => (
                <NumberField key={side} label={side} min={0} value={layout.padding[at] ?? 0} onCommit={(value) => {
                  const padding = [...layout.padding]
                  padding[at] = value
                  set({ layout: { padding } })
                }} />
              ))}
            </div>
          )}
        </>
      )}
    </Section>
  )
}

export function GridItemSection({ node, set }: { node: DesignNode; set: Setter }) {
  const item = node.gridItem ?? { colSpan: 1, rowSpan: 1 }
  return (
    <Section title="Grid item">
      <div className="grid grid-cols-2 gap-2">
        <NumberField label="Column span" max={24} min={1} value={item.colSpan} onCommit={(colSpan) => {
          set({ gridItem: { colSpan: Math.round(colSpan), rowSpan: item.rowSpan } })
        }} />
        <NumberField label="Row span" max={24} min={1} value={item.rowSpan} onCommit={(rowSpan) => {
          set({ gridItem: { colSpan: item.colSpan, rowSpan: Math.round(rowSpan) } })
        }} />
      </div>
    </Section>
  )
}

type FillKind = "solid" | "linear" | "radial"

function GradientEditor({ gradient, onChange }: { gradient: Gradient; onChange: (gradient: Gradient) => void }) {
  return (
    <div className="flex flex-col gap-2" data-gradient-editor="">
      <div className="h-6 rounded-md shadow-[inset_0_0_0_1px_var(--color-separator-border)]" style={{ background: serializeGradient({ ...gradient, type: "linear", angle: 90 }) }} />
      {gradient.type === "linear" ? <NumberField label="Angle" max={360} min={0} value={gradient.angle} onCommit={(angle) => {
        onChange({ ...gradient, angle })
      }} /> : null}
      {gradient.stops.map((stop, at) => (
        <div key={at} className="flex items-end gap-1.5" data-gradient-stop={at}>
          <div className="min-w-0 flex-1">
            <ColorField label={"Stop " + String(at + 1)} value={stop.color} onCommit={(color) => {
              onChange({ ...gradient, stops: gradient.stops.map((existing, index) => (index === at ? { ...existing, color } : existing)) })
            }} />
          </div>
          <div className="w-14 shrink-0">
            <NumberField label="%" max={100} min={0} value={stop.at} onCommit={(position) => {
              onChange({ ...gradient, stops: gradient.stops.map((existing, index) => (index === at ? { ...existing, at: position } : existing)) })
            }} />
          </div>
          <button aria-label={"Remove stop " + String(at + 1)} className={ICON_BUTTON} disabled={gradient.stops.length <= 2} type="button" onClick={() => {
            onChange({ ...gradient, stops: gradient.stops.filter((_, index) => index !== at) })
          }}>
            <RiSubtractLine aria-hidden size={14} />
          </button>
        </div>
      ))}
      <button className="flex h-7 items-center gap-1.5 self-start rounded-md px-1 text-body-2-medium text-text-secondary hover:text-text-primary" disabled={gradient.stops.length >= 8} type="button" onClick={() => {
        const last = gradient.stops.at(-1)
        onChange({ ...gradient, stops: [...gradient.stops, { color: last?.color ?? "#ffffff", at: 100 }] })
      }}>
        <RiAddLine aria-hidden size={14} />
        Add stop
      </button>
    </div>
  )
}

export function FillSection({ node, set }: { node: DesignNode; set: Setter }) {
  const fill = node.style.fill
  const gradient = parseGradient(fill)
  const kind: FillKind = gradient === null ? "solid" : gradient.type
  const token = colorToken(fill)
  const title = node.kind === "text" ? "Text color" : "Fill"
  if (fill === null) {
    return (
      <Section title={title}>
        <button className="flex h-7 items-center gap-1.5 rounded-md px-1 text-body-2-medium text-text-secondary hover:text-text-primary" type="button" onClick={() => {
          set({ style: { fill: node.kind === "text" ? "var(--color-text-primary)" : "#d9dde5" } })
        }}>
          <RiAddLine aria-hidden size={14} />
          Add fill
        </button>
      </Section>
    )
  }
  return (
    <Section action={<TokenPicker bound={token} category="colors" label={title} onBind={(name) => {
      set({ style: { fill: name === null ? "#d9dde5" : "var(" + tokenVar("colors", name) + ")" } })
    }} />} title={title}>
      <Choice label="Fill type" options={[{ value: "solid", label: "Solid" }, { value: "linear", label: "Linear gradient" }, { value: "radial", label: "Radial gradient" }]} value={kind} onChange={(next) => {
        if (next === "solid") set({ style: { fill: gradient?.stops[0]?.color ?? fill } })
        else set({ style: { fill: serializeGradient({ type: next, angle: gradient?.angle ?? 135, stops: gradient?.stops ?? [{ color: fill, at: 0 }, { color: "#7c3aed", at: 100 }] }) } })
      }} />
      {gradient === null ? (
        <ColorField label="Fill" value={fill} onClear={() => {
          set({ style: { fill: null } })
        }} onCommit={(value) => {
          set({ style: { fill: value } }, "fill")
        }} />
      ) : (
        <GradientEditor gradient={gradient} onChange={(next) => {
          set({ style: { fill: serializeGradient(next) } }, "fill")
        }} />
      )}
    </Section>
  )
}

export function StrokeSection({ node, set }: { node: DesignNode; set: Setter }) {
  const stroke = node.style.stroke
  return (
    <Section action={stroke === null ? undefined : <TokenPicker bound={colorToken(stroke.color)} category="colors" label="Stroke" onBind={(name) => {
      set({ style: { stroke: { color: name === null ? "#1f2937" : "var(" + tokenVar("colors", name) + ")" } } })
    }} />} title="Stroke">
      {stroke === null ? (
        <button className="flex h-7 items-center gap-1.5 rounded-md px-1 text-body-2-medium text-text-secondary hover:text-text-primary" type="button" onClick={() => {
          set({ style: { stroke: { color: "#1f2937", width: 1 } } })
        }}>
          <RiAddLine aria-hidden size={14} />
          Add stroke
        </button>
      ) : (
        <>
          <ColorField label="Stroke" value={stroke.color} onClear={() => {
            set({ style: { stroke: null } })
          }} onCommit={(color) => {
            set({ style: { stroke: { color } } }, "stroke")
          }} />
          <div className="grid grid-cols-2 gap-2">
            <NumberField label="Stroke width" max={100} min={0} value={stroke.width} onCommit={(width) => {
              set({ style: { stroke: { width } } })
            }} />
            <Choice label="Stroke style" options={[{ value: "solid", label: "Solid" }, { value: "dashed", label: "Dashed" }, { value: "dotted", label: "Dotted" }]} value={stroke.style ?? "solid"} onChange={(style) => {
              set({ style: { stroke: { style } } })
            }} />
          </div>
        </>
      )}
    </Section>
  )
}

export function AppearanceSection({ node, set }: { node: DesignNode; set: Setter }) {
  const corners = node.style.corners
  const perCorner = corners != null
  return (
    <Section title="Appearance">
      <div className="flex items-end gap-1">
        <div className="min-w-0 flex-1">
          {perCorner ? (
            <div className="grid grid-cols-4 gap-1.5" data-corners="">
              {(["TL", "TR", "BR", "BL"] as const).map((corner, at) => (
                <NumberField key={corner} label={corner} max={10000} min={0} value={corners[at] ?? 0} onCommit={(value) => {
                  const next = [...corners]
                  next[at] = value
                  set({ style: { corners: next } })
                }} />
              ))}
            </div>
          ) : (
            <Bound binding="radius" category="radii" label="Radius" node={node} set={set}>
              <NumberField disabled={node.kind === "ellipse"} label="Radius" max={10000} min={0} value={node.style.radius} onCommit={(radius) => {
                set({ style: { radius } })
              }} />
            </Bound>
          )}
        </div>
        <LinkToggle label={perCorner ? "Use one radius" : "Set each corner"} linked={!perCorner} onChange={(linked) => {
          set({ style: linked ? { corners: null } : { corners: [node.style.radius, node.style.radius, node.style.radius, node.style.radius] } })
        }} />
      </div>
      <NumberField label="Opacity %" max={100} min={0} value={node.style.opacity * 100} onCommit={(opacity) => {
        set({ style: { opacity: opacity / 100 } })
      }} />
    </Section>
  )
}

const NEW_SHADOW: Shadow = { x: 0, y: 8, blur: 24, spread: -8, color: "rgb(0 0 0 / 0.25)", inset: false }

export function EffectsSection({ node, set }: { node: DesignNode; set: Setter }) {
  const shadows = node.style.shadows ?? []
  const update = (next: Shadow[]) => {
    set({ style: { shadows: next.length === 0 ? null : next } })
  }
  return (
    <Section action={
      <div className="flex items-center gap-1">
        <TokenPicker bound={node.bindings?.shadow ?? null} category="shadows" label="Shadow" onBind={(token) => {
          set({ bindings: { shadow: token } })
        }} />
        <button aria-label="Add shadow" className={ICON_BUTTON} disabled={shadows.length >= 8} type="button" onClick={() => {
          update([...shadows, NEW_SHADOW])
        }}>
          <RiAddLine aria-hidden size={14} />
        </button>
      </div>
    } title="Effects">
      {shadows.map((shadow, at) => {
        const change = (value: Partial<Shadow>) => {
          update(shadows.map((existing, index) => (index === at ? { ...existing, ...value } : existing)))
        }
        return (
          <div key={at} className="flex flex-col gap-1.5 rounded-lg bg-background-primary-default p-2" data-shadow={at}>
            <div className="flex items-center justify-between">
              <span className="text-caption-1-medium text-text-secondary">Shadow {at + 1}</span>
              <div className="flex items-center gap-1">
                <Toggle label="Inset" pressed={shadow.inset} onChange={(inset) => {
                  change({ inset })
                }} />
                <button aria-label={"Remove shadow " + String(at + 1)} className={ICON_BUTTON} type="button" onClick={() => {
                  update(shadows.filter((_, index) => index !== at))
                }}>
                  <RiDeleteBinLine aria-hidden size={13} />
                </button>
              </div>
            </div>
            <div className="grid grid-cols-4 gap-1.5">
              <NumberField label="X" name={"Shadow " + String(at + 1) + " X"} value={shadow.x} onCommit={(x) => {
                change({ x })
              }} />
              <NumberField label="Y" name={"Shadow " + String(at + 1) + " Y"} value={shadow.y} onCommit={(y) => {
                change({ y })
              }} />
              <NumberField label="Blur" min={0} name={"Shadow " + String(at + 1) + " Blur"} value={shadow.blur} onCommit={(blur) => {
                change({ blur })
              }} />
              <NumberField label="Spread" name={"Shadow " + String(at + 1) + " Spread"} value={shadow.spread} onCommit={(spread) => {
                change({ spread })
              }} />
            </div>
            <ColorField label={"Shadow " + String(at + 1)} value={shadow.color} onCommit={(color) => {
              change({ color })
            }} />
          </div>
        )
      })}
      <div className="grid grid-cols-2 gap-2">
        <NumberField label="Layer blur" max={250} min={0} value={node.style.blur ?? 0} onCommit={(blur) => {
          set({ style: { blur: blur === 0 ? null : blur } })
        }} />
        <NumberField label="Backdrop blur" max={250} min={0} value={node.style.backdropBlur ?? 0} onCommit={(backdropBlur) => {
          set({ style: { backdropBlur: backdropBlur === 0 ? null : backdropBlur } })
        }} />
      </div>
      <Choice label="Blend mode" options={BLEND_MODES.map((mode) => ({ value: mode, label: mode.replace("-", " ") }))} value={node.style.blendMode ?? "normal"} onChange={(blendMode) => {
        set({ style: { blendMode: blendMode === "normal" ? null : blendMode } })
      }} />
    </Section>
  )
}

const FAMILIES: readonly { value: string; label: string }[] = [
  { value: "system-ui, -apple-system, sans-serif", label: "System Sans" },
  { value: "Inter, system-ui, sans-serif", label: "Inter" },
  { value: "ui-monospace, SFMono-Regular, Menlo, monospace", label: "Mono" },
  { value: "Georgia, 'Times New Roman', serif", label: "Serif" },
]

function UnitNumber({ label, value, unit, units, min, max, step, onValue, onUnit }: { label: string; value: number; unit: string; units: readonly string[]; min?: number; max?: number; step?: number; onValue: (value: number) => void; onUnit: (unit: string) => void }) {
  return (
    <div className="flex min-w-0 items-end gap-1">
      <div className="min-w-0 flex-1">
        <NumberField label={label} max={max} min={min} step={step} value={value} onCommit={onValue} />
      </div>
      <select aria-label={label + " unit"} className="h-7 w-14 shrink-0 cursor-pointer rounded-md bg-background-tertiary-default px-1 text-body-2-regular text-text-primary outline-none" value={unit} onChange={(event) => {
        onUnit(event.target.value)
      }}>
        {units.map((item) => (
          <option key={item} value={item}>
            {item === "" ? "×" : item}
          </option>
        ))}
      </select>
    </div>
  )
}

export function TypographySection({ node, set }: { node: DesignNode; set: Setter }) {
  const [customFont, setCustomFont] = useState(false)
  const text = node.text
  if (text === null) return null
  const family = text.fontFamily ?? ""
  const known = FAMILIES.some((item) => item.value === family)
  const custom = customFont || (!known && family !== "")
  return (
    <Section action={<TokenPicker bound={node.bindings?.fontSize ?? null} category="typography" label="Text style" onBind={(token) => {
      set({ bindings: { fontSize: token, lineHeight: token, fontFamily: token, fontWeight: token } })
    }} />} title="Typography">
      <TextField label="Content" multiline value={text.content} onCommit={(content) => {
        set({ text: { content } })
      }} />
      <Choice label="Font" options={[...FAMILIES, { value: "custom", label: "Custom" }]} value={custom ? "custom" : known ? family : FAMILIES[0]?.value ?? ""} onChange={(value) => {
        setCustomFont(value === "custom")
        if (value !== "custom") set({ text: { fontFamily: value } })
      }} />
      {custom ? <TextField label="Font family" value={family} onCommit={(value) => {
        set({ text: { fontFamily: value.trim() === "" ? null : value } })
      }} /> : null}
      <div className="grid grid-cols-2 gap-2">
        <UnitNumber label="Size" max={1000} min={0.1} step={text.fontSizeUnit === "px" || text.fontSizeUnit == null ? 1 : 0.05} unit={text.fontSizeUnit ?? "px"} units={FONT_UNITS} value={text.fontSize} onUnit={(fontSizeUnit) => {
          set({ text: { fontSizeUnit: fontSizeUnit as FontUnit } })
        }} onValue={(fontSize) => {
          set({ text: { fontSize } })
        }} />
        <Choice label="Weight" options={[100, 200, 300, 400, 500, 600, 700, 800, 900].map((weight) => ({ value: String(weight), label: String(weight) }))} value={String(text.fontWeight)} onChange={(fontWeight) => {
          set({ text: { fontWeight: Number(fontWeight) } })
        }} />
        <UnitNumber label="Line height" max={text.lineHeightUnit === "px" ? 2000 : text.lineHeightUnit === "%" ? 500 : 5} min={text.lineHeightUnit === "px" ? 1 : text.lineHeightUnit === "%" ? 50 : 0.5} step={text.lineHeightUnit === "px" || text.lineHeightUnit === "%" ? 1 : 0.05} unit={text.lineHeightUnit ?? ""} units={LINE_HEIGHT_UNITS} value={text.lineHeight} onUnit={(lineHeightUnit) => {
          const next = lineHeightUnit as LineHeightUnit
          const ratio = text.lineHeightUnit === "px" ? text.lineHeight / 16 : text.lineHeightUnit === "%" ? text.lineHeight / 100 : text.lineHeight
          const value = next === "px" ? Math.round(ratio * 16) : next === "%" ? Math.round(ratio * 100) : Math.round(ratio * 100) / 100
          set({ text: { lineHeightUnit: next, lineHeight: value } })
        }} onValue={(lineHeight) => {
          set({ text: { lineHeight } })
        }} />
        <UnitNumber label="Letter spacing" max={100} min={-100} step={0.01} unit={text.letterSpacingUnit ?? "px"} units={FONT_UNITS} value={text.letterSpacing ?? 0} onUnit={(letterSpacingUnit) => {
          set({ text: { letterSpacingUnit: letterSpacingUnit as FontUnit } })
        }} onValue={(letterSpacing) => {
          set({ text: { letterSpacing } })
        }} />
        <Choice label="Align" options={[{ value: "left", label: "Left" }, { value: "center", label: "Center" }, { value: "right", label: "Right" }, { value: "justify", label: "Justify" }]} value={text.align} onChange={(align) => {
          set({ text: { align } })
        }} />
        <Choice label="Case" options={[{ value: "none", label: "None" }, { value: "uppercase", label: "Uppercase" }, { value: "lowercase", label: "Lowercase" }, { value: "capitalize", label: "Capitalize" }]} value={text.transform ?? "none"} onChange={(transform) => {
          set({ text: { transform } })
        }} />
        <Choice label="Decoration" options={[{ value: "none", label: "None" }, { value: "underline", label: "Underline" }, { value: "line-through", label: "Strikethrough" }]} value={text.decoration ?? "none"} onChange={(decoration) => {
          set({ text: { decoration } })
        }} />
      </div>
    </Section>
  )
}
