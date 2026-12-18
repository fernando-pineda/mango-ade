import { createElement, useEffect, useMemo, useState, useSyncExternalStore, type CSSProperties, type ReactNode } from "react"

import { cx } from "@/utils/cx"

import { symbolIcon } from "./icons"
import { isObject, layoutFor, WIDGET_DIMENSIONS, type Json, type JsonObject, type WidgetSize } from "./schema"
import { display, lookup, nowScope, numberOf, render, resolve, rollSpec, series, statePath, truthy, usesClock, visible, type Scope } from "./template"

const NAMED: Record<string, string> = {
  white: "#FFFFFF",
  black: "#000000",
  clear: "transparent",
  red: "#FF3B30",
  orange: "#FF9500",
  yellow: "#FFCC00",
  green: "#34C759",
  mint: "#00C7BE",
  teal: "#30B0C7",
  cyan: "#32ADE6",
  blue: "#007AFF",
  indigo: "#5856D6",
  purple: "#AF52DE",
  pink: "#FF2D55",
  brown: "#A2845E",
  gray: "#8E8E93",
}

const TONES: Record<string, string> = { success: "#34C759", warning: "#FF9500", danger: "#FF3B30" }

const WEIGHTS: Record<string, number> = { regular: 400, medium: 500, semibold: 600, bold: 700, heavy: 800, black: 900 }

const DESIGNS: Record<string, string> = {
  rounded: "ui-rounded, system-ui, sans-serif",
  monospaced: "ui-monospace, SFMono-Regular, Menlo, monospace",
  serif: "ui-serif, Georgia, serif",
}

const ALIGN: Record<string, CSSProperties["alignItems"]> = { start: "flex-start", center: "center", end: "flex-end" }

const Z_ALIGN: Record<string, [string, string]> = {
  center: ["center", "center"],
  top: ["start", "center"],
  bottom: ["end", "center"],
  leading: ["center", "start"],
  trailing: ["center", "end"],
  top_leading: ["start", "start"],
  top_trailing: ["start", "end"],
  bottom_leading: ["end", "start"],
  bottom_trailing: ["end", "end"],
}

const GRADIENTS: Record<string, string> = { vertical: "180deg", horizontal: "90deg", diagonal: "135deg" }

type Theme = { text: string; secondary: string; accent: string; surface: string }

type Context = { theme: Theme; onAction: ((action: JsonObject) => void) | null }

type Axis = "column" | "row"

type Greed = { x: boolean; y: boolean }

function str(value: Json | undefined): string | undefined {
  return typeof value === "string" ? value : undefined
}

function num(value: Json | undefined): number | undefined {
  return typeof value === "number" ? value : undefined
}

function themeOf(spec: JsonObject): Theme {
  const theme = isObject(spec.theme) ? spec.theme : {}
  const raw = (key: string) => str(theme[key])
  return {
    text: hex(raw("text")) ?? "var(--color-text-primary)",
    secondary: hex(raw("secondary")) ?? "var(--color-text-secondary)",
    accent: hex(raw("accent")) ?? "var(--color-accent-500)",
    surface: hex(raw("surface")) ?? "var(--color-background-secondary-default)",
  }
}

function hex(value: string | undefined): string | undefined {
  if (value === undefined) return undefined
  return value.startsWith("#") ? value : NAMED[value]
}

export function color(name: Json | undefined, theme: Theme, fallback: string): string {
  const value = str(name)
  switch (value) {
    case undefined:
      return fallback
    case "accent":
    case "primary":
      return theme.accent
    case "text":
      return theme.text
    case "secondary":
      return theme.secondary
    case "surface":
      return theme.surface
    case "background":
      return "var(--color-background-primary-default)"
    default:
      return hex(value) ?? fallback
  }
}

export function fill(value: Json | undefined, theme: Theme): string | undefined {
  if (typeof value === "string") return color(value, theme, "transparent")
  if (!isObject(value) || !Array.isArray(value.colors)) return undefined
  const stops = value.colors.map((stop) => color(stop, theme, "transparent")).join(", ")
  return `linear-gradient(${GRADIENTS[str(value.direction) ?? "vertical"] ?? "180deg"}, ${stops})`
}

export function SymbolIcon({ name, size, color: tint }: { name: string; size: number; color?: string }) {
  return createElement(symbolIcon(name), { "aria-hidden": true, size, style: { color: tint, flex: "none" } })
}

function children(node: JsonObject): JsonObject[] {
  return Array.isArray(node.children) ? node.children.filter(isObject) : []
}

export function greed(node: JsonObject): Greed {
  switch (node.type) {
    case "spacer":
    case "divider":
      return { x: false, y: false }
    case "vstack":
    case "hstack":
    case "repeat": {
      const axis: Axis = node.type === "hstack" || (node.type === "repeat" && node.direction === "horizontal") ? "row" : "column"
      const items = node.type === "repeat" ? (isObject(node.child) ? [node.child] : []) : children(node)
      const main = items.some((child) => child.type === "spacer")
      const crossLine = items.some((child) => child.type === "divider")
      const inner = items.map(greed)
      const x = inner.some((item) => item.x) || (axis === "row" ? main : crossLine)
      const y = inner.some((item) => item.y) || (axis === "column" ? main : crossLine)
      return { x, y }
    }
    case "zstack":
    case "grid":
      return children(node).map(greed).reduce((sum, item) => ({ x: sum.x || item.x, y: sum.y || item.y }), { x: node.type === "grid", y: false })
    case "box":
      return node.expand === true ? { x: true, y: true } : isObject(node.child) ? greed(node.child) : { x: false, y: false }
    case "bar_chart":
    case "sparkline":
      return { x: true, y: false }
    case "progress":
      return { x: node.style !== "ring", y: false }
    default:
      return { x: false, y: false }
  }
}

function childStyle(node: JsonObject, axis: Axis): CSSProperties {
  if (node.type === "spacer") {
    const min = num(node.min) ?? 0
    return axis === "column" ? { flex: "1 1 0", minHeight: min } : { flex: "1 1 0", minWidth: min }
  }
  if (node.type === "divider") return { alignSelf: "stretch", flex: "none" }
  const wants = greed(node)
  const along = axis === "row" ? wants.x : wants.y
  const across = axis === "row" ? wants.y : wants.x
  return { flex: along ? "1 1 0" : "0 1 auto", alignSelf: across ? "stretch" : undefined, minWidth: 0, minHeight: 0 }
}

function useNow(): number {
  return useSyncExternalStore(subscribeClock, Date.now, Date.now)
}

const MINUTE_MS = 60_000

function useMinuteClock(enabled: boolean): number {
  const [now, setNow] = useState(Date.now)
  useEffect(() => {
    if (!enabled) return
    let timer: ReturnType<typeof setTimeout>
    const tick = () => {
      setNow(Date.now())
      timer = setTimeout(tick, MINUTE_MS - (Date.now() % MINUTE_MS))
    }
    tick()
    return () => {
      clearTimeout(timer)
    }
  }, [enabled])
  return now
}

function subscribeClock(listener: () => void): () => void {
  const timer = setInterval(listener, 1000)
  return () => {
    clearInterval(timer)
  }
}

function pad(value: number): string {
  return String(value).padStart(2, "0")
}

export function formatTimer(style: string, target: number, now: number): string {
  const diff = Math.abs(target - now)
  const seconds = Math.floor(diff / 1000) % 60
  const minutes = Math.floor(diff / 60_000) % 60
  const hours = Math.floor(diff / 3_600_000)
  const days = Math.floor(diff / 86_400_000)
  switch (style) {
    case "relative":
      if (days > 0) return `${String(days)} ${days === 1 ? "day" : "days"}, ${String(hours % 24)} hr`
      if (hours > 0) return `${String(hours)} hr, ${String(minutes)} min`
      return `${String(minutes)} min, ${String(seconds)} sec`
    case "date":
      return new Date(target).toLocaleDateString(undefined, { month: "long", day: "numeric", year: "numeric" })
    case "time":
      return new Date(target).toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" })
    default:
      return hours > 0 ? `${String(hours)}:${pad(minutes)}:${pad(seconds)}` : `${String(minutes)}:${pad(seconds)}`
  }
}

function Timer({ node, scope, theme, slot }: { node: JsonObject; scope: Scope; theme: Theme; slot: CSSProperties }) {
  const now = useNow()
  const text = render(str(node.target) ?? "", scope)
  const target = Date.parse(text)
  return (
    <span data-widget-node="timer" style={{ ...textStyle(node, theme), fontVariantNumeric: "tabular-nums", ...slot }}>
      {Number.isNaN(target) ? text : formatTimer(str(node.style) ?? "timer", target, now)}
    </span>
  )
}

function textStyle(node: JsonObject, theme: Theme): CSSProperties {
  const lines = num(node.max_lines)
  return {
    color: color(node.color, theme, theme.text),
    fontSize: num(node.size) ?? 14,
    fontWeight: WEIGHTS[str(node.weight) ?? "regular"] ?? 400,
    fontFamily: DESIGNS[str(node.design) ?? ""],
    textAlign: node.align === "center" ? "center" : node.align === "end" ? "right" : "left",
    lineHeight: 1.2,
    fontVariantNumeric: node.tabular === true ? "tabular-nums" : undefined,
    overflowWrap: "anywhere",
    ...(lines === undefined
      ? {}
      : lines === 1
        ? { whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis", maxWidth: "100%" }
        : { maxHeight: `${String(lines * 1.2)}em`, overflow: "hidden" }),
  }
}

function Stack({ node, axis, items, slot }: { node: JsonObject; axis: Axis; items: ReactNode[]; slot: CSSProperties }) {
  return (
    <div
      data-widget-node={str(node.type)}
      style={{
        display: "flex",
        flexDirection: axis,
        gap: num(node.spacing) ?? 8,
        alignItems: ALIGN[str(node.align) ?? "center"] ?? "center",
        padding: num(node.padding),
        minWidth: 0,
        minHeight: 0,
        ...slot,
      }}
    >
      {items}
    </div>
  )
}

function Node({ node, scope, context, axis, slot = {} }: { node: Json; scope: Scope; context: Context; axis: Axis; slot?: CSSProperties }) {
  if (!isObject(node) || !visible(node, scope)) return null
  const { theme } = context
  const nested = (child: JsonObject, index: number, inner: Axis, at: Scope = scope) => (
    <Node key={String(index)} axis={inner} context={context} node={child} scope={at} slot={childStyle(child, inner)} />
  )
  switch (node.type) {
    case "vstack":
      return <Stack axis="column" items={children(node).map((child, index) => nested(child, index, "column"))} node={node} slot={slot} />
    case "hstack":
      return <Stack axis="row" items={children(node).map((child, index) => nested(child, index, "row"))} node={node} slot={slot} />
    case "zstack": {
      const [rows, cols] = Z_ALIGN[str(node.align) ?? "center"] ?? ["center", "center"]
      return (
        <div data-widget-node="zstack" style={{ display: "grid", alignItems: rows, justifyItems: cols, minWidth: 0, ...slot }}>
          {children(node).map((child, index) => (
            <div key={String(index)} style={{ gridArea: "1 / 1" }}>
              <Node axis={axis} context={context} node={child} scope={scope} />
            </div>
          ))}
        </div>
      )
    }
    case "grid": {
      const columns = Math.max(1, Math.min(6, num(node.columns) ?? 2))
      return (
        <div data-widget-node="grid" style={{ display: "grid", gridTemplateColumns: `repeat(${String(columns)}, minmax(0, 1fr))`, gap: num(node.spacing) ?? 6, width: "100%", ...slot }}>
          {children(node).map((child, index) => (
            <Node key={String(index)} axis="column" context={context} node={child} scope={scope} />
          ))}
        </div>
      )
    }
    case "spacer":
      return <span data-widget-node="spacer" style={slot} />
    case "divider":
      return (
        <span
          data-widget-node="divider"
          style={{
            display: "block",
            background: color(node.color, theme, "color-mix(in srgb, currentColor 22%, transparent)"),
            ...(axis === "column" ? { height: 1, width: "100%" } : { width: 1, height: "100%" }),
            ...slot,
          }}
        />
      )
    case "box": {
      const border = isObject(node.border) ? node.border : null
      return (
        <div
          data-widget-node="box"
          style={{
            display: "flex",
            alignItems: "center",
            justifyContent: "center",
            padding: num(node.padding),
            borderRadius: num(node.radius),
            background: fill(node.background, theme),
            border: border === null ? undefined : `${String(num(border.width) ?? 1)}px solid ${color(border.color, theme, "transparent")}`,
            overflow: node.clip === true ? "hidden" : undefined,
            width: node.expand === true ? "100%" : undefined,
            height: node.expand === true ? "100%" : undefined,
            minWidth: 0,
            ...slot,
          }}
        >
          <Node axis="column" context={context} node={node.child ?? null} scope={scope} />
        </div>
      )
    }
    case "text":
      return (
        <span data-widget-node="text" style={{ ...textStyle(node, theme), ...slot }}>
          {render(str(node.content) ?? "", scope)}
        </span>
      )
    case "timer":
      return <Timer node={node} scope={scope} slot={slot} theme={theme} />
    case "icon":
      return (
        <span data-widget-node="icon" style={{ display: "inline-flex", ...slot, flex: "none" }}>
          <SymbolIcon color={color(node.color, theme, theme.text)} name={render(str(node.name) ?? "", scope)} size={num(node.size) ?? 16} />
        </span>
      )
    case "badge": {
      const tone = str(node.tone) ?? "neutral"
      const toned = tone === "accent" ? theme.accent : (TONES[tone] ?? theme.secondary)
      return (
        <span
          data-widget-node="badge"
          style={{
            color: color(node.color, theme, toned),
            background: color(node.background, theme, `color-mix(in srgb, ${toned} 16%, transparent)`),
            borderRadius: 999,
            padding: "3px 7px",
            fontSize: 11,
            fontWeight: 600,
            whiteSpace: "nowrap",
            lineHeight: 1.2,
            ...slot,
          }}
        >
          {render(str(node.label) ?? "", scope)}
        </span>
      )
    }
    case "progress":
      return <Progress node={node} scope={scope} slot={slot} theme={theme} />
    case "bar_chart":
      return <BarChart node={node} scope={scope} slot={slot} theme={theme} />
    case "sparkline":
      return <Sparkline node={node} scope={scope} slot={slot} theme={theme} />
    case "dot_grid":
      return <DotGrid node={node} scope={scope} slot={slot} theme={theme} />
    case "button":
      return <Button context={context} node={node} scope={scope} slot={slot} />
    case "toggle":
      return <Toggle context={context} node={node} scope={scope} slot={slot} />
    case "repeat": {
      const found = lookup(scope, str(node.items) ?? "")
      const items = Array.isArray(found) ? found.slice(0, num(node.limit) ?? found.length) : []
      const inner: Axis = node.direction === "horizontal" ? "row" : "column"
      const template = isObject(node.child) ? node.child : null
      if (template === null) return null
      return (
        <div data-widget-node="repeat" style={{ display: "flex", flexDirection: inner, gap: num(node.spacing) ?? 8, alignItems: inner === "column" ? "flex-start" : "center", minWidth: 0, maxWidth: "100%", ...slot }}>
          {items.map((item, index) => nested(template, index, inner, { ...scope, item, index }))}
        </div>
      )
    }
    default:
      return null
  }
}

function Progress({ node, scope, theme, slot }: { node: JsonObject; scope: Scope; theme: Theme; slot: CSSProperties }) {
  const value = Math.min(1, Math.max(0, numberOf(node.value, scope) ?? 0))
  const tint = color(node.color, theme, theme.accent)
  const track = color(node.track_color, theme, `color-mix(in srgb, ${tint} 20%, transparent)`)
  const label = str(node.label) === undefined ? null : render(str(node.label) ?? "", scope)
  if (node.style === "ring") {
    const size = num(node.size) ?? 44
    const stroke = size / 9
    const radius = (size - stroke) / 2
    const length = 2 * Math.PI * radius
    return (
      <div data-widget-node="progress" style={{ position: "relative", width: size, height: size, ...slot, flex: "none" }}>
        <svg height={size} viewBox={`0 0 ${String(size)} ${String(size)}`} width={size}>
          <circle cx={size / 2} cy={size / 2} fill="none" r={radius} stroke={track} strokeWidth={stroke} />
          <circle
            cx={size / 2}
            cy={size / 2}
            fill="none"
            r={radius}
            stroke={tint}
            strokeDasharray={`${String(length * value)} ${String(length)}`}
            strokeLinecap="round"
            strokeWidth={stroke}
            transform={`rotate(-90 ${String(size / 2)} ${String(size / 2)})`}
          />
        </svg>
        {label === null ? null : (
          <span style={{ position: "absolute", inset: 0, display: "flex", alignItems: "center", justifyContent: "center", fontSize: size / 4, fontWeight: 600 }}>{label}</span>
        )}
      </div>
    )
  }
  return (
    <div data-widget-node="progress" style={{ display: "flex", flexDirection: "column", gap: 3, width: "100%", ...slot }}>
      {label === null ? null : <span style={{ fontSize: 11, fontWeight: 500, color: theme.secondary }}>{label}</span>}
      <div style={{ height: num(node.size) ?? 6, borderRadius: 999, background: track, overflow: "hidden" }}>
        <div style={{ height: "100%", width: `${String(value * 100)}%`, borderRadius: 999, background: tint }} />
      </div>
    </div>
  )
}

function BarChart({ node, scope, theme, slot }: { node: JsonObject; scope: Scope; theme: Theme; slot: CSSProperties }) {
  const values = series(node.values, scope).filter((value): value is number => typeof value === "number")
  const labels = series(node.labels, scope).map(display)
  const peak = Math.max(...values, 1e-9)
  const height = num(node.height) ?? 60
  const tint = color(node.color, theme, theme.accent)
  return (
    <div data-widget-node="bar_chart" style={{ display: "flex", alignItems: "flex-end", gap: 4, width: "100%", ...slot }}>
      {values.map((value, index) => (
        <div key={String(index)} style={{ flex: "1 1 0", display: "flex", flexDirection: "column", alignItems: "stretch", gap: 2 }}>
          <div style={{ height, display: "flex", alignItems: "flex-end" }}>
            <div style={{ width: "100%", height: Math.max(2, (height * value) / peak), borderRadius: 3, background: tint }} />
          </div>
          {node.show_labels === true ? (
            <span style={{ fontSize: 9, fontWeight: 500, textAlign: "center", color: theme.secondary, lineHeight: 1.2 }}>{labels[index] ?? ""}</span>
          ) : null}
        </div>
      ))}
    </div>
  )
}

export function sparklinePoints(values: readonly number[], width: number, height: number): [number, number][] {
  if (values.length < 2) return []
  const low = Math.min(...values)
  const range = Math.max(Math.max(...values) - low, 1e-9)
  return values.map((value, index) => [(width * index) / (values.length - 1), height - (height * (value - low)) / range])
}

function Sparkline({ node, scope, theme, slot }: { node: JsonObject; scope: Scope; theme: Theme; slot: CSSProperties }) {
  const values = series(node.values, scope).filter((value): value is number => typeof value === "number")
  const height = num(node.height) ?? 40
  const width = 100
  const points = sparklinePoints(values, width, height)
  const tint = color(node.color, theme, theme.accent)
  const line = points.map(([x, y]) => `${x.toFixed(2)},${y.toFixed(2)}`).join(" ")
  return (
    <svg data-widget-node="sparkline" height={height} preserveAspectRatio="none" style={{ width: "100%", overflow: "visible", ...slot }} viewBox={`0 0 ${String(width)} ${String(height)}`}>
      {node.fill === true && points.length > 0 ? <polygon fill={tint} fillOpacity={0.22} points={`0,${String(height)} ${line} ${String(width)},${String(height)}`} /> : null}
      <polyline fill="none" points={line} stroke={tint} strokeLinecap="round" strokeLinejoin="round" strokeWidth={num(node.line_width) ?? 2} vectorEffect="non-scaling-stroke" />
    </svg>
  )
}

function DotGrid({ node, scope, theme, slot }: { node: JsonObject; scope: Scope; theme: Theme; slot: CSSProperties }) {
  const states = series(node.states, scope).map(display)
  const total = Math.min(400, Math.max(0, states.length > 0 ? states.length : (numberOf(node.total, scope) ?? 0)))
  const filled = numberOf(node.filled, scope) ?? 0
  const dot = num(node.dot_size) ?? 8
  const tint = color(node.color, theme, theme.accent)
  const empty = color(node.empty_color, theme, `color-mix(in srgb, ${theme.secondary} 25%, transparent)`)
  const palette = isObject(node.colors) ? node.colors : {}
  return (
    <div
      data-widget-node="dot_grid"
      style={{ display: "grid", gridTemplateColumns: `repeat(${String(Math.max(1, num(node.columns) ?? 7))}, ${String(dot)}px)`, gap: num(node.spacing) ?? 3, ...slot }}
    >
      {Array.from({ length: total }, (_, index) => (
        <span
          key={String(index)}
          data-dot={states.length > 0 ? states[index] : index < filled ? "filled" : "empty"}
          style={{
            width: dot,
            height: dot,
            borderRadius: 999,
            background: states.length > 0 ? color(palette[states[index] ?? ""], theme, empty) : index < filled ? tint : empty,
          }}
        />
      ))}
    </div>
  )
}

function luminance(value: string): number | null {
  if (!/^#[0-9a-f]{6}/i.test(value)) return null
  const raw = Number.parseInt(value.slice(1, 7), 16)
  return 0.299 * ((raw >> 16) & 255) + 0.587 * ((raw >> 8) & 255) + 0.114 * (raw & 255)
}

function Button({ node, scope, context, slot }: { node: JsonObject; scope: Scope; context: Context; slot: CSSProperties }) {
  const { theme, onAction } = context
  const tint = color(node.color, theme, theme.accent)
  const style = str(node.style) ?? "filled"
  const label = str(node.label)
  const icon = str(node.icon)
  const bright = luminance(tint)
  const action = isObject(node.action) ? node.action : null
  const look: CSSProperties =
    style === "tinted"
      ? { color: tint, background: `color-mix(in srgb, ${tint} 18%, transparent)` }
      : style === "bordered"
        ? { color: tint, boxShadow: `inset 0 0 0 1px ${tint}` }
        : style === "plain"
          ? { color: tint, padding: 0 }
          : { color: bright !== null && bright > 160 ? "#000000" : "#FFFFFF", background: tint }
  return (
    <button
      className={cx("inline-flex cursor-pointer items-center justify-center gap-1 rounded-full outline-none focus-visible:ring-2 focus-visible:ring-border-focus-ring", onAction === null && "cursor-default")}
      data-widget-action={action === null ? undefined : str(action.type)}
      data-widget-node="button"
      disabled={onAction === null || action === null}
      style={{ padding: "6px 10px", fontSize: 13, fontWeight: 600, lineHeight: 1.2, whiteSpace: "nowrap", ...look, ...slot }}
      type="button"
      onClick={() => {
        if (action !== null) onAction?.(resolve(action, scope) as JsonObject)
      }}
    >
      {icon === undefined ? null : <SymbolIcon name={render(icon, scope)} size={14} />}
      {label === undefined ? null : render(label, scope)}
      {isObject(node.child) ? <Node axis="row" context={context} node={node.child} scope={scope} /> : null}
    </button>
  )
}

function Toggle({ node, scope, context, slot }: { node: JsonObject; scope: Scope; context: Context; slot: CSSProperties }) {
  const { theme, onAction } = context
  const key = render(str(node.state_key) ?? "", scope)
  const on = truthy(lookup(scope, ["state", ...statePath(key)].join(".")))
  const tint = color(node.color, theme, theme.accent)
  const action = isObject(node.action) ? (resolve(node.action, scope) as JsonObject) : { type: "toggle_state", path: key }
  const label = render(str(node.label) ?? "", scope)
  return (
    <button
      aria-checked={on}
      aria-label={label}
      className="flex min-w-0 cursor-pointer items-center gap-1.5 text-start outline-none focus-visible:ring-2 focus-visible:ring-border-focus-ring"
      data-widget-node="toggle"
      disabled={onAction === null}
      role="checkbox"
      style={{ maxWidth: "100%", ...slot }}
      type="button"
      onClick={() => {
        onAction?.(action)
      }}
    >
      <span
        aria-hidden
        style={{
          width: 15,
          height: 15,
          flex: "none",
          borderRadius: 999,
          border: on ? "none" : `1.5px solid ${theme.secondary}`,
          background: on ? tint : "transparent",
          display: "inline-flex",
          alignItems: "center",
          justifyContent: "center",
          color: "#FFFFFF",
          fontSize: 10,
          fontWeight: 700,
        }}
      >
        {on ? "✓" : null}
      </span>
      <span style={{ fontSize: 13, color: on ? theme.secondary : theme.text, textDecoration: on ? "line-through" : undefined, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap", minWidth: 0 }}>
        {label}
      </span>
    </button>
  )
}

export type WidgetRendererProps = {
  spec: JsonObject
  size: WidgetSize
  onAction?: (action: JsonObject) => void
  className?: string
}

export function WidgetRenderer({ spec: stored, size, onAction, className }: WidgetRendererProps) {
  const now = useMinuteClock(useMemo(() => usesClock(stored), [stored]))
  const spec = rollSpec(stored, now)
  const theme = themeOf(spec)
  const scope: Scope = { state: spec.state ?? {}, data: spec.data ?? {}, now: nowScope(now, spec.timezone) }
  const layout = layoutFor(spec, size)
  const { width, height } = WIDGET_DIMENSIONS[size]
  const root = isObject(layout) ? greed(layout) : { x: false, y: false }
  const background = fill(isObject(spec.theme) ? spec.theme.background : undefined, theme)
  return (
    <div
      className={cx("relative shrink-0 overflow-hidden rounded-[22px] shadow-card", background === undefined && "bg-background-primary-default", className)}
      data-widget-size={size}
      data-widget-surface=""
      style={{ width, height, background, color: theme.text, fontFamily: "system-ui, -apple-system, sans-serif" }}
    >
      <div className="flex size-full flex-col items-center justify-center p-4">
        <div className="flex max-h-full max-w-full min-h-0 min-w-0 flex-col" style={{ width: root.x ? "100%" : undefined, height: root.y ? "100%" : undefined }}>
          <Node axis="column" context={{ theme, onAction: onAction ?? null }} node={layout} scope={scope} />
        </div>
      </div>
    </div>
  )
}
