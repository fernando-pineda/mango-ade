import tailwindUrl from "@tailwindcss/browser?url"
import { convertFileSrc, isTauri } from "@tauri-apps/api/core"
import lucideUrl from "lucide/dist/umd/lucide.min.js?url"
import type { CSSProperties } from "react"

import FRAME_SHELL from "./frame-shell.html?raw"

export const DESIGN_SCHEME = "mangodesign"
export { FRAME_SHELL }

const READY = "mango-design:ready"
const RENDER = "mango-design:render"
const READY_INTERVAL_MS = 1000
const THEME_PREFIXES = ["--color-", "--font-", "--radius-", "--shadow-", "--text-"]
const TAILWIND = /\bclass\s*=|text\/tailwindcss/i
const LUCIDE = /\bdata-lucide\s*=/i

export type CodeTheme = { dark: boolean; vars: string }
export type CodeRuntime = { tailwind: string; lucide: string }

function frameBase(): string | null {
  return isTauri() ? convertFileSrc("", DESIGN_SCHEME) : null
}

export function frameSource(): string | null {
  const base = frameBase()
  return base === null ? null : base + "frame"
}

function assetUrl(path: string): string {
  const base = frameBase()
  return base !== null && !import.meta.env.DEV ? base + path.replace(/^\//, "") : new URL(path, location.href).href
}

export function codeRuntime(): CodeRuntime {
  return { tailwind: assetUrl(tailwindUrl), lucide: assetUrl(lucideUrl) }
}

export function codeDocument(source: string, theme: CodeTheme, runtime: CodeRuntime): string {
  const scheme = theme.dark ? "dark" : "light"
  const tailwind = TAILWIND.test(source) ? `<script src="${runtime.tailwind}"></script><style type="text/tailwindcss">@custom-variant dark (&:where(.dark, .dark *));</style>` : ""
  const icons = LUCIDE.test(source) ? `<script src="${runtime.lucide}"></script><script>lucide.createIcons()</script>` : ""
  return `<!doctype html><html class="${scheme}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><style>:root{color-scheme:${scheme};${theme.vars}}*,*::before,*::after{box-sizing:border-box}html,body{margin:0;background:transparent}body{font-family:var(--font-sans,system-ui,sans-serif);color:var(--color-text-primary,inherit)}</style>${tailwind}</head><body>${source}${icons}</body></html>`
}

let themeNames: readonly string[] | null = null
const themeCache = new Map<string, string>()

function collectNames(rules: CSSRuleList, into: Set<string>) {
  for (const rule of rules) {
    if (rule instanceof CSSStyleRule) {
      for (const name of rule.style) if (THEME_PREFIXES.some((prefix) => name.startsWith(prefix))) into.add(name)
    }
    if ("cssRules" in rule && rule.cssRules instanceof CSSRuleList) collectNames(rule.cssRules, into)
  }
}

function appThemeNames(): readonly string[] {
  if (themeNames !== null) return themeNames
  const names = new Set<string>()
  for (const sheet of document.styleSheets) {
    if (sheet.href !== null && new URL(sheet.href, location.href).origin !== location.origin) continue
    collectNames(sheet.cssRules, names)
  }
  themeNames = [...names]
  return themeNames
}

export function themeVariables(dark: boolean): string {
  const key = `${String(dark)}:${document.documentElement.className}`
  const cached = themeCache.get(key)
  if (cached !== undefined) return cached
  const probe = document.createElement("div")
  probe.className = dark ? "dark" : "light"
  probe.hidden = true
  document.body.append(probe)
  const computed = getComputedStyle(probe)
  let vars = ""
  for (const name of appThemeNames()) {
    const value = computed.getPropertyValue(name).trim()
    if (value !== "") vars += `${name}:${value};`
  }
  probe.remove()
  themeCache.set(key, vars)
  return vars
}

export function cssVariables(style: CSSProperties | undefined): string {
  if (style === undefined) return ""
  return Object.entries(style)
    .filter(([name, value]) => name.startsWith("--") && (typeof value === "string" || typeof value === "number"))
    .map(([name, value]) => `${name}:${String(value)};`)
    .join("")
}

type Frame = { html: string; answeredAt: number }

const frames = new Map<MessageEventSource, Frame>()

function onMessage(event: MessageEvent) {
  if (event.origin !== "null" || event.source === null) return
  const data: unknown = event.data
  if (typeof data !== "object" || data === null || (data as { type?: unknown }).type !== READY) return
  const frame = frames.get(event.source)
  if (frame === undefined) return
  const now = performance.now()
  if (now - frame.answeredAt < READY_INTERVAL_MS) return
  frame.answeredAt = now
  ;(event.source as Window).postMessage({ type: RENDER, html: frame.html }, "*")
}

export function registerCodeFrame(target: Window, html: string): () => void {
  if (frames.size === 0) window.addEventListener("message", onMessage)
  frames.set(target, { html, answeredAt: Number.NEGATIVE_INFINITY })
  return () => {
    frames.delete(target)
    if (frames.size === 0) window.removeEventListener("message", onMessage)
  }
}

export function frameKey(html: string): string {
  let hash = 0x811c9dc5
  for (let at = 0; at < html.length; at += 1) hash = Math.imul(hash ^ html.charCodeAt(at), 0x01000193)
  return (hash >>> 0).toString(36) + ":" + String(html.length)
}
