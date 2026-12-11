import type { CSSProperties } from "react"

import type { Bindable, DesignTokens, TypographyToken } from "./types"

export type TokenCategory = keyof DesignTokens

export const TOKEN_CATEGORIES: readonly { id: TokenCategory; label: string }[] = [

  { id: "colors", label: "Colors" },
  { id: "spacing", label: "Spacing" },
  { id: "radii", label: "Radii" },
  { id: "typography", label: "Typography" },
  { id: "shadows", label: "Shadows" },
]

export type TokenPatch = Partial<{ [K in TokenCategory]: Record<string, DesignTokens[K][string] | null> }>

export function tokenPatch(before: DesignTokens, after: DesignTokens): TokenPatch {
  const patch: TokenPatch = {}
  for (const { id: category } of TOKEN_CATEGORIES) {
    const entries: Record<string, unknown> = {}
    for (const name of Object.keys(before[category])) if (!(name in after[category])) entries[name] = null
    for (const [name, value] of Object.entries(after[category])) if (JSON.stringify(before[category][name]) !== JSON.stringify(value)) entries[name] = value
    if (Object.keys(entries).length > 0) Object.assign(patch, { [category]: entries })
  }
  return patch
}

export function mergeTokenPatch(first: TokenPatch, second: TokenPatch): TokenPatch {
  const merged: TokenPatch = { ...first }
  for (const { id: category } of TOKEN_CATEGORIES) if (second[category] !== undefined) Object.assign(merged, { [category]: { ...first[category], ...second[category] } })
  return merged
}

export function applyTokenPatch(tokens: DesignTokens, patch: TokenPatch): DesignTokens {
  const next = { ...tokens }
  for (const { id: category } of TOKEN_CATEGORIES) {
    const entries = patch[category]
    if (entries === undefined) continue
    const values: Record<string, unknown> = { ...tokens[category] }
    for (const [name, value] of Object.entries(entries)) {
      if (value === null) values[name] = undefined
      else values[name] = value
    }
    Object.assign(next, { [category]: Object.fromEntries(Object.entries(values).filter(([, value]) => value !== undefined)) })
  }
  return next
}

const font = (family: string, size: number, weight: number, lineHeight: number): TypographyToken => ({ family, size, weight, lineHeight })

export const DEFAULT_TOKENS: DesignTokens = {
  colors: { brand: "#ff6b00", danger: "#dc2626", ink: "#111214", "ink-muted": "#5f6672", line: "#e4e6eb", success: "#16a34a", surface: "#ffffff", "surface-muted": "#f4f5f7" },
  spacing: { "1": 4, "2": 8, "3": 12, "4": 16, "6": 24, "8": 32 },
  radii: { full: 999, lg: 16, md: 10, sm: 6 },
  typography: { body: font("Inter", 16, 400, 1.5), caption: font("Inter", 12, 500, 1.4), display: font("Inter", 48, 700, 1.1), title: font("Inter", 24, 600, 1.25) },
  shadows: { lg: "0 24px 60px -20px rgb(0 0 0 / 0.35)", md: "0 8px 24px -8px rgb(0 0 0 / 0.18)", sm: "0 1px 2px rgb(0 0 0 / 0.08)" },
}

export const TOKEN_NAME = /^[a-z0-9][a-z0-9-]{0,47}$/

const PREFIX: Record<Exclude<TokenCategory, "typography">, string> = { colors: "color", spacing: "space", radii: "radius", shadows: "shadow" }

export function tokenVar(category: Exclude<TokenCategory, "typography">, name: string): string {
  return `--ds-${PREFIX[category]}-${name}`
}

export function fontVar(name: string, part: "family" | "size" | "weight" | "line-height"): string {
  return `--ds-font-${name}-${part}`
}

export function tokenStyle(tokens: DesignTokens): CSSProperties {
  const vars: Record<string, string> = {}
  for (const [name, value] of Object.entries(tokens.colors)) vars[tokenVar("colors", name)] = value
  for (const [name, value] of Object.entries(tokens.spacing)) vars[tokenVar("spacing", name)] = `${String(value)}px`
  for (const [name, value] of Object.entries(tokens.radii)) vars[tokenVar("radii", name)] = `${String(value)}px`
  for (const [name, value] of Object.entries(tokens.shadows)) vars[tokenVar("shadows", name)] = value
  for (const [name, value] of Object.entries(tokens.typography)) {
    vars[fontVar(name, "family")] = value.family
    vars[fontVar(name, "size")] = `${String(value.size)}px`
    vars[fontVar(name, "weight")] = String(value.weight)
    vars[fontVar(name, "line-height")] = String(value.lineHeight)
  }
  return vars
}

export const BINDING_CATEGORY: Record<Bindable, TokenCategory> = {
  gap: "spacing",
  rowGap: "spacing",
  columnGap: "spacing",
  padding: "spacing",
  radius: "radii",
  fontSize: "typography",
  lineHeight: "typography",
  letterSpacing: "spacing",
  fontFamily: "typography",
  fontWeight: "typography",
  shadow: "shadows",
}

export function boundVar(binding: Bindable, token: string): string {
  if (binding === "fontSize") return `var(${fontVar(token, "size")})`
  if (binding === "lineHeight") return `var(${fontVar(token, "line-height")})`
  if (binding === "fontFamily") return `var(${fontVar(token, "family")})`
  if (binding === "fontWeight") return `var(${fontVar(token, "weight")})`
  const category = BINDING_CATEGORY[binding]
  return `var(${tokenVar(category === "typography" ? "spacing" : category, token)})`
}

export function colorToken(fill: string | null | undefined): string | null {
  const match = /^var\(--ds-color-([a-z0-9-]+)\)$/.exec(fill ?? "")
  return match?.[1] ?? null
}

export function tokenNames(tokens: DesignTokens, category: TokenCategory): string[] {
  return Object.keys(tokens[category]).sort()
}
