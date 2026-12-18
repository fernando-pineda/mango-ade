import { afterEach, describe, expect, it, vi } from "vitest"

import { tailwindCssFor } from "./tailwind"

describe("tailwindCssFor", () => {
  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it("compiles real Tailwind v4 utilities offline, with class-based dark mode and the Mango theme colors", async () => {
    const fetch = vi.fn()
    vi.stubGlobal("fetch", fetch)
    const css = await tailwindCssFor([
      "bg-[#123456]",
      "bg-gradient-to-r",
      "bg-mango-surface",
      "dark:bg-zinc-900",
      "flex",
      "from-orange-500",
      "grid-cols-2",
      "md:grid-cols-3",
      "not-a-utility",
      "p-4",
      "rounded-mango",
      "rounded-xl",
      "text-mango-text",
    ])
    expect(fetch).not.toHaveBeenCalled()
    for (const rule of [
      /\.flex\s*\{\s*display: flex;/,
      /\.grid-cols-2\s*\{\s*grid-template-columns: repeat\(2, minmax\(0, 1fr\)\);/,
      /\.p-4\s*\{\s*padding: calc\(var\(--spacing\) \* 4\);/,
      /\.rounded-xl\s*\{\s*border-radius: var\(--radius-xl\);/,
      /\.bg-\\\[\\#123456\\\]\s*\{\s*background-color: #123456;/,
      /\.dark\\:bg-zinc-900\s*\{\s*&:where\(\.dark, \.dark \*\)|\.dark\\:bg-zinc-900:where\(\.dark, \.dark \*\)/,
      /\.bg-mango-surface\s*\{\s*background-color: var\(--mango-surface\);/,
      /\.text-mango-text\s*\{\s*color: var\(--mango-text\);/,
      /\.rounded-mango\s*\{\s*border-radius: var\(--mango-radius\);/,
      /@media \(width >= 48rem\)/,
      /--color-orange-500:/,
    ]) {
      expect(css).toMatch(rule)
    }
    expect(css).toContain("box-sizing: border-box")
    expect(css).not.toContain("not-a-utility")
  })

  it("reuses the CSS of a class set it already built", async () => {
    const first = tailwindCssFor(["flex", "gap-2"])
    expect(tailwindCssFor(["flex", "gap-2"])).toBe(first)
    expect(await first).toMatch(/\.gap-2\s*\{/)
  })
})
