import { describe, expect, it } from "vitest"

import { TOKEN_PLACEHOLDERS } from "./tokens-panel"

import { applyTokenPatch, DEFAULT_TOKENS, mergeTokenPatch, tokenPatch } from "./tokens"

describe("token patches", () => {
  it("sends only changed and removed tokens", () => {
    const next = { ...DEFAULT_TOKENS, colors: { ...DEFAULT_TOKENS.colors, brand: "#00aa55", fresh: "#123456" } }
    delete (next.colors as Record<string, string>).danger
    expect(tokenPatch(DEFAULT_TOKENS, next)).toEqual({ colors: { danger: null, brand: "#00aa55", fresh: "#123456" } })
  })

  it("keeps tokens another writer added since the local copy was read", () => {
    const remote = { ...DEFAULT_TOKENS, colors: { ...DEFAULT_TOKENS.colors, agent: "#ff00ff" } }
    const patch = tokenPatch(DEFAULT_TOKENS, { ...DEFAULT_TOKENS, colors: { ...DEFAULT_TOKENS.colors, brand: "#000000" } })
    expect(applyTokenPatch(remote, patch).colors).toMatchObject({ agent: "#ff00ff", brand: "#000000" })
  })

  it("merges queued patches with the latest value winning", () => {
    const merged = mergeTokenPatch({ colors: { brand: "#111111" } }, { colors: { brand: "#222222" }, radii: { md: 10 } })
    expect(merged).toEqual({ colors: { brand: "#222222" }, radii: { md: 10 } })
    expect(applyTokenPatch(DEFAULT_TOKENS, { colors: { brand: null } }).colors).not.toHaveProperty("brand")
  })
})

describe("token placeholders", () => {
  it("suggest a name that fits each category", () => {
    expect(TOKEN_PLACEHOLDERS).toEqual({ colors: "brand-dark", spacing: "section-gap", radii: "card", typography: "heading", shadows: "elevated" })
  })
})
