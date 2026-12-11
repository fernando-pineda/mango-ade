import { DEFAULT_TOKENS } from "./tokens"
import type { DesignNode, DesignTokens, TypographyToken } from "./types"

export type DesignSystem = { id: string; name: string; description: string; tokens: DesignTokens }

const font = (family: string, size: number, weight: number, lineHeight: number): TypographyToken => ({ family, size, weight, lineHeight })

function scale(family: string, sizes: [number, number, number, number]): DesignTokens["typography"] {
  return { caption: font(family, sizes[0], 500, 1.4), body: font(family, sizes[1], 400, 1.5), title: font(family, sizes[2], 600, 1.25), display: font(family, sizes[3], 700, 1.1) }
}

export const DESIGN_SYSTEMS: readonly DesignSystem[] = [
  { id: "mango", name: "Mango", description: "Orange accent, soft neutrals, Inter.", tokens: DEFAULT_TOKENS },
  {
    id: "tailwind-neutral",
    name: "Tailwind Neutral",
    description: "Tailwind neutral palette with a blue accent.",
    tokens: {
      colors: { brand: "#2563eb", danger: "#dc2626", ink: "#171717", "ink-muted": "#737373", line: "#e5e5e5", success: "#16a34a", surface: "#ffffff", "surface-muted": "#f5f5f5" },
      spacing: { "1": 4, "2": 8, "3": 12, "4": 16, "6": 24, "8": 32 },
      radii: { full: 9999, lg: 8, md: 6, sm: 4 },
      typography: scale("ui-sans-serif, system-ui, sans-serif", [12, 16, 24, 48]),
      shadows: { lg: "0 10px 15px -3px rgb(0 0 0 / 0.1), 0 4px 6px -4px rgb(0 0 0 / 0.1)", md: "0 4px 6px -1px rgb(0 0 0 / 0.1), 0 2px 4px -2px rgb(0 0 0 / 0.1)", sm: "0 1px 2px 0 rgb(0 0 0 / 0.05)" },
    },
  },
  {
    id: "shadcn-slate",
    name: "Shadcn Slate",
    description: "Slate grays, near-black primary, compact radii.",
    tokens: {
      colors: { brand: "#0f172a", danger: "#ef4444", ink: "#020817", "ink-muted": "#64748b", line: "#e2e8f0", success: "#22c55e", surface: "#ffffff", "surface-muted": "#f1f5f9" },
      spacing: { "1": 4, "2": 8, "3": 12, "4": 16, "6": 24, "8": 32 },
      radii: { full: 9999, lg: 8, md: 6, sm: 4 },
      typography: scale("Inter, sans-serif", [12, 14, 20, 36]),
      shadows: { lg: "0 10px 15px -3px rgb(15 23 42 / 0.1)", md: "0 4px 6px -1px rgb(15 23 42 / 0.1)", sm: "0 1px 2px 0 rgb(15 23 42 / 0.05)" },
    },
  },
  {
    id: "apple-hig",
    name: "Apple HIG",
    description: "System blue, grouped backgrounds, SF type scale.",
    tokens: {
      colors: { brand: "#007aff", danger: "#ff3b30", ink: "#000000", "ink-muted": "#8e8e93", line: "#c6c6c8", success: "#34c759", surface: "#ffffff", "surface-muted": "#f2f2f7" },
      spacing: { "1": 4, "2": 8, "3": 12, "4": 16, "6": 20, "8": 32 },
      radii: { full: 9999, lg: 14, md: 10, sm: 6 },
      typography: { caption: font("-apple-system, SF Pro Text, sans-serif", 12, 400, 1.35), body: font("-apple-system, SF Pro Text, sans-serif", 17, 400, 1.3), title: font("-apple-system, SF Pro Display, sans-serif", 28, 700, 1.2), display: font("-apple-system, SF Pro Display, sans-serif", 34, 700, 1.2) },
      shadows: { lg: "0 12px 40px rgb(0 0 0 / 0.18)", md: "0 4px 16px rgb(0 0 0 / 0.12)", sm: "0 1px 3px rgb(0 0 0 / 0.1)" },
    },
  },
  {
    id: "material-3",
    name: "Material 3",
    description: "Baseline purple, tonal surfaces, Roboto.",
    tokens: {
      colors: { brand: "#6750a4", danger: "#b3261e", ink: "#1d1b20", "ink-muted": "#49454f", line: "#cac4d0", success: "#386a20", surface: "#fef7ff", "surface-muted": "#f3edf7" },
      spacing: { "1": 4, "2": 8, "3": 12, "4": 16, "6": 24, "8": 32 },
      radii: { full: 9999, lg: 16, md: 12, sm: 8 },
      typography: { caption: font("Roboto, sans-serif", 12, 500, 1.33), body: font("Roboto, sans-serif", 16, 400, 1.5), title: font("Roboto, sans-serif", 22, 500, 1.27), display: font("Roboto, sans-serif", 45, 400, 1.16) },
      shadows: { lg: "0 4px 8px 3px rgb(0 0 0 / 0.15), 0 1px 3px rgb(0 0 0 / 0.3)", md: "0 2px 6px 2px rgb(0 0 0 / 0.15), 0 1px 2px rgb(0 0 0 / 0.3)", sm: "0 1px 3px 1px rgb(0 0 0 / 0.15), 0 1px 2px rgb(0 0 0 / 0.3)" },
    },
  },
]

export function designSystem(id: string | null): DesignSystem | undefined {
  return DESIGN_SYSTEMS.find((system) => system.id === id)
}

export function withSystem(current: DesignTokens, system: DesignSystem): DesignTokens {
  return {
    colors: { ...current.colors, ...system.tokens.colors },
    spacing: { ...current.spacing, ...system.tokens.spacing },
    radii: { ...current.radii, ...system.tokens.radii },
    typography: { ...current.typography, ...system.tokens.typography },
    shadows: { ...current.shadows, ...system.tokens.shadows },
  }
}

function base(id: string, name: string, kind: DesignNode["kind"], parent: string | null, width: number, height: number): DesignNode {
  return { id, parent, name, kind, x: 0, y: 0, width, height, visible: true, locked: false, style: { fill: null, stroke: null, radius: 0, opacity: 1 }, frame: null, layout: null, text: null, code: null, component: null, asset: null }
}

function label(id: string, parent: string, content: string, token: string, color: string, width: number, height: number): DesignNode {
  return {
    ...base(id, "Label", "text", parent, width, height),
    style: { fill: `var(--ds-color-${color})`, stroke: null, radius: 0, opacity: 1 },
    text: { content, fontSize: 14, fontWeight: 500, lineHeight: 1.4, align: "left" },
    bindings: { fontSize: token, fontFamily: token },
  }
}

function row(id: string, name: string, width: number, height: number, fill: string, padding: [number, number, number, number]): DesignNode {
  return {
    ...base(id, name, "group", null, width, height),
    style: { fill, stroke: null, radius: 8, opacity: 1 },
    layout: { mode: "flex", direction: "row", gap: 8, padding, align: "center", justify: "center", wrap: false },
    bindings: { radius: "md", padding: "3" },
  }
}

export function systemComponents(): { name: string; category: string; nodes: DesignNode[] }[] {
  const card: DesignNode = {
    ...base("card", "Card", "group", null, 320, 168),
    style: { fill: "var(--ds-color-surface)", stroke: { color: "var(--ds-color-line)", width: 1 }, radius: 12, opacity: 1 },
    layout: { mode: "flex", direction: "column", gap: 8, padding: [20, 20, 20, 20], align: "stretch", justify: "start", wrap: false },
    bindings: { radius: "lg", shadow: "md", gap: "2", padding: "6" },
  }
  const input: DesignNode = { ...row("input", "Input", 280, 40, "var(--ds-color-surface)", [0, 12, 0, 12]), style: { fill: "var(--ds-color-surface)", stroke: { color: "var(--ds-color-line)", width: 1 }, radius: 8, opacity: 1 } }
  if (input.layout !== null) input.layout = { ...input.layout, justify: "start" }
  return [
    { name: "Button", category: "Design system", nodes: [row("button", "Button", 120, 40, "var(--ds-color-brand)", [0, 16, 0, 16]), label("button-label", "button", "Button", "body", "surface", 60, 20)] },
    { name: "Card", category: "Design system", nodes: [card, label("card-title", "card", "Card title", "title", "ink", 280, 30), label("card-body", "card", "Supporting text for this card.", "body", "ink-muted", 280, 48)] },
    { name: "Input", category: "Design system", nodes: [input, label("input-placeholder", "input", "Placeholder", "body", "ink-muted", 200, 20)] },
    { name: "Badge", category: "Design system", nodes: [{ ...row("badge", "Badge", 72, 24, "var(--ds-color-surface-muted)", [0, 8, 0, 8]), bindings: { radius: "full" } }, label("badge-label", "badge", "Badge", "caption", "ink", 44, 16)] },
  ]
}
