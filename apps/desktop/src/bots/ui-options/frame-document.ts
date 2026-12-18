import interFont from "@fontsource-variable/inter/files/inter-latin-wght-normal.woff2?inline"

import type { FrameTheme } from "@/apps/theme-tokens"

export const MOCKUP_CSP = "default-src 'none'; style-src 'unsafe-inline'; img-src data: https:; font-src data:;"

function styleText(css: string): string {
  return css.replace(/<\/(style)/gi, "<\\/$1")
}

export function mockupDocument(markup: string, css: string, theme: FrameTheme): string {
  const tokens = Object.entries(theme.tokens)
    .map(([name, value]) => `${name}: ${value};`)
    .join(" ")
  const scheme = theme.dark ? "dark" : "light"
  const base = `@font-face { font-family: "Inter Variable"; font-style: normal; font-display: block; font-weight: 100 900; src: url(${interFont}) format("woff2-variations"); } :root { ${tokens} color-scheme: ${scheme}; } html { background: var(--mango-bg); color: var(--mango-text); } body { margin: 0; font-family: var(--mango-font); }`
  return `<!doctype html><html class="${scheme}"><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="${MOCKUP_CSP}"><meta name="viewport" content="width=device-width, initial-scale=1"><style>${styleText(base)}</style><style>${styleText(css)}</style></head><body>${markup}</body></html>`
}
