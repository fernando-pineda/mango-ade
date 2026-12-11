export type ThemeName = "light" | "dark"

export type FrameTheme = { dark: boolean; tokens: Record<string, string> }

export const THEME_TOKENS: Readonly<Record<string, string>> = {
  "--mango-bg": "--color-background-full",
  "--mango-surface": "--color-background-primary-default",
  "--mango-surface-2": "--color-background-secondary-default",
  "--mango-surface-3": "--color-background-tertiary-default",
  "--mango-hover": "--color-background-secondary-hover",
  "--mango-text": "--color-text-primary",
  "--mango-text-muted": "--color-text-secondary",
  "--mango-text-subtle": "--color-text-tertiary",
  "--mango-border": "--color-separator-border",
  "--mango-border-strong": "--color-separator-border-strong",
  "--mango-accent": "--color-accent-500",
  "--mango-accent-hover": "--color-accent-600",
  "--mango-accent-text": "--color-text-white",
  "--mango-focus": "--color-border-focus-ring",
  "--mango-danger": "--color-text-destructive",
  "--mango-success": "--color-state-success-text",
  "--mango-warning": "--color-status-yellow-text",
  "--mango-font": "--font-sans",
  "--mango-mono": "--font-mono",
}

export const FIXED_TOKENS: Readonly<Record<string, string>> = {
  "--mango-radius-sm": "8px",
  "--mango-radius": "12px",
  "--mango-radius-lg": "20px",
}

const FALLBACK_FONTS: Readonly<Record<string, string>> = {
  "--mango-font": "ui-sans-serif, system-ui, sans-serif",
  "--mango-mono": "ui-monospace, SFMono-Regular, Menlo, monospace",
}

export function themeName(root: Element = document.documentElement): ThemeName {
  return root.classList.contains("dark") ? "dark" : "light"
}

export function readTheme(root: Element = document.documentElement): FrameTheme {
  const computed = getComputedStyle(root)
  const tokens: Record<string, string> = { ...FIXED_TOKENS }
  for (const [name, source] of Object.entries(THEME_TOKENS)) {
    const value = computed.getPropertyValue(source).trim()
    const fallback = FALLBACK_FONTS[name]
    if (value !== "") tokens[name] = value
    else if (fallback !== undefined) tokens[name] = fallback
  }
  return { dark: themeName(root) === "dark", tokens }
}

export function subscribeTheme(onChange: (theme: FrameTheme) => void, root: Element = document.documentElement): () => void {
  let last = JSON.stringify(readTheme(root))
  const observer = new MutationObserver(() => {
    const theme = readTheme(root)
    const next = JSON.stringify(theme)
    if (next === last) return
    last = next
    onChange(theme)
  })
  observer.observe(root, { attributes: true, attributeFilter: ["class", "data-accent"] })
  return () => {
    observer.disconnect()
  }
}
