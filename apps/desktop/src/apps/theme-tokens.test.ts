import { afterEach, describe, expect, it, vi } from "vitest"

import { FIXED_TOKENS, readTheme, THEME_TOKENS } from "./theme-tokens"

function root(dark: boolean): Element {
  return { classList: { contains: (name: string) => dark && name === "dark" } } as unknown as Element
}

afterEach(() => {
  vi.unstubAllGlobals()
})

describe("theme tokens", () => {
  it("maps every --mango token from the live BoardUI tokens with font fallbacks", () => {
    const values: Record<string, string> = { "--color-background-full": " #0a0a0a ", "--color-accent-500": "oklch(0.7 0.2 50)" }
    vi.stubGlobal("getComputedStyle", () => ({ getPropertyValue: (name: string) => values[name] ?? "" }))
    const theme = readTheme(root(true))
    expect(theme.dark).toBe(true)
    expect(theme.tokens["--mango-bg"]).toBe("#0a0a0a")
    expect(theme.tokens["--mango-accent"]).toBe("oklch(0.7 0.2 50)")
    expect(theme.tokens["--mango-text"]).toBeUndefined()
    expect(theme.tokens["--mango-font"]).toContain("system-ui")
    expect(theme.tokens).toMatchObject(FIXED_TOKENS)
    expect(Object.keys(THEME_TOKENS).every((name) => name.startsWith("--mango-"))).toBe(true)
    expect(readTheme(root(false)).dark).toBe(false)
  })
})
