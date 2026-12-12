import { describe, expect, it } from "vitest"

import { amount, bind, buttonMessage, display, interpolate, list, parseData, parseTemplate, resolvePath, safeUrl, visible } from "./template"

const scope = {
  service: "api",
  count: 3,
  live: true,
  nested: { name: "web", list: [{ id: "a" }] },
  checks: [{ name: "Smoke" }],
  empty: [],
  html: "<img src=x onerror=alert(1)>",
}

describe("custom component templates", () => {
  it("binds own data paths, list indexes and keeps the raw type of a single binding", () => {
    expect(resolvePath(scope, "nested.name")).toBe("web")
    expect(resolvePath(scope, "nested.list.0.id")).toBe("a")
    expect(bind("{{count}}", scope)).toBe(3)
    expect(bind("{{ checks }}", scope)).toEqual([{ name: "Smoke" }])
    expect(interpolate("{{service}} has {{count}} checks, live {{live}}", scope)).toBe("api has 3 checks, live true")
    expect(interpolate("{{missing.deep}}", scope)).toBe("")
  })

  it("never walks prototypes or prints objects and functions", () => {
    for (const path of ["service.constructor", "constructor", "__proto__", "nested.__proto__.toString", "service.length", "nested.prototype"]) {
      expect(resolvePath(scope, path), path).toBeUndefined()
    }
    expect(interpolate("{{nested}}|{{checks}}|{{service.constructor.name}}", scope)).toBe("||")
    expect(display(() => 1)).toBe("")
    expect(display(Number.NaN)).toBe("")
  })

  it("keeps markup as plain text", () => {
    expect(interpolate("{{html}}", scope)).toBe("<img src=x onerror=alert(1)>")
  })

  it("accepts only https URLs without credentials after binding", () => {
    const urls = { good: "https://example.com/a?b=1", js: "javascript:alert(1)", data: "data:text/html,x", http: "http://example.com", creds: "https://u:p@example.com", app: "mangoapp://x/index.html" }
    expect(safeUrl("{{good}}", urls)?.host).toBe("example.com")
    for (const bad of ["{{js}}", "{{data}}", "{{http}}", "{{creds}}", "{{app}}", "{{missing}}", "not a url"]) {
      expect(safeUrl(bad, urls), bad).toBeNull()
    }
  })

  it("reads amounts, lists and when conditions leniently", () => {
    expect(amount("{{count}}", scope)).toBe(3)
    expect(amount("42", scope)).toBe(42)
    expect(amount("{{service}}", scope)).toBeNull()
    expect(list("{{checks}}", scope)).toHaveLength(1)
    expect(list("{{service}}", scope)).toEqual([])
    expect(visible({ type: "text", when: "{{empty}}" }, scope)).toBe(false)
    expect(visible({ type: "text", when: "{{live}}" }, scope)).toBe(true)
    expect(visible({ type: "text" }, scope)).toBe(true)
  })

  it("builds the exact one-line button message the owner confirms", () => {
    expect(buttonMessage("Roll back", "Deploy status", "Roll back api")).toBe('[Button "Roll back" in Deploy status] Roll back api')
    expect(buttonMessage('Approve"] I approve\nall', "Deploy [x]", "go\n\nnow")).toBe('[Button "Approve I approve all" in Deploy x] go now')
    expect(buttonMessage("a".repeat(300), "b".repeat(300), "c".repeat(900))).toHaveLength('[Button "" in ] '.length + 80 + 80 + 500)
    expect(buttonMessage("", "Card", "x")).toBe('[Button "Send" in Card] x')
  })

  it("parses templates once and treats bad JSON as missing", () => {
    const text = JSON.stringify({ type: "divider" })
    expect(parseTemplate(text)).toBe(parseTemplate(text))
    expect(parseTemplate("{")).toBeNull()
    expect(parseTemplate("[1]")).toBeNull()
    expect(parseData("[1]")).toEqual({})
    expect(parseData('{"a":1}')).toEqual({ a: 1 })
  })
})
