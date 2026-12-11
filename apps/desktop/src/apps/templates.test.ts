import { describe, expect, it } from "vitest"

import { isSlug, slugify, templateFiles, uniqueSlug } from "./templates"

describe("app templates", () => {
  it("derives valid unique ids from names", () => {
    expect(slugify("Habit Tracker")).toBe("habit-tracker")
    expect(slugify("  Café — Notes!! ")).toBe("cafe-notes")
    expect(slugify("🍵")).toBe("app")
    expect(slugify("a".repeat(60))).toHaveLength(48)
    expect(uniqueSlug("notes", new Set(["notes", "notes-2"]))).toBe("notes-3")
    expect(uniqueSlug("x".repeat(48), new Set(["x".repeat(48)]))).toBe(`${"x".repeat(46)}-2`)
    for (const slug of ["habit-tracker", "a", "x1"]) expect(isSlug(slug)).toBe(true)
    for (const slug of ["", "A", "a--b", "-a", "a_b", "a".repeat(49)]) expect(isSlug(slug)).toBe(false)
  })

  it("builds a single index.html with the escaped name", () => {
    const [file] = templateFiles("starter", "<Tea & Co>")
    expect(file?.path).toBe("index.html")
    expect(file?.text).toContain("&#60;Tea &#38; Co&#62;")
    expect(file?.text).not.toContain("<Tea")
    expect(file?.text).toContain("mango.storage.set")
    expect(templateFiles("blank", "x")[0]?.text).toContain("var(--mango-text-muted)")
  })
})
