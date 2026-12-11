import { describe, expect, it } from "vitest"

import { CONTEXT_FILE, contextAttachment, designContext } from "./agent-context"
import { DESIGN_SYSTEMS, designSystem, systemComponents, withSystem } from "./design-systems"
import { removedSkill, savedSkill, skillId, toggled, enabledSkills } from "./skills"
import { DEFAULT_TOKENS } from "./tokens"
import { indexNodes } from "./tree"
import type { DesignNode, Project } from "./types"

function node(id: string, parent: string | null, extra: Partial<DesignNode> = {}): DesignNode {
  return { id, parent, name: id, kind: "rect", x: 10, y: 20, width: 120, height: 40, visible: true, locked: false, style: { fill: null, stroke: null, radius: 0, opacity: 1 }, frame: null, layout: null, text: null, code: null, component: null, asset: null, ...extra }
}

const project: Project = {
  id: 3,
  name: "Shop",
  description: "",
  settings: { breakpoint: "desktop", theme: "light", repo: null, tokens: DEFAULT_TOKENS, designSystem: "shadcn-slate", skills: { enabled: ["accessibility", "brand"], custom: [{ id: "brand", name: "Brand voice", body: "Use   orange\naccents." }] } },
  settingsRaw: "{}",
  pageCount: 1,
  createdAtMs: 0,
  updatedAtMs: 0,
}

describe("agent design context", () => {
  it("names the project, page, selection, design system and enabled skills", () => {
    const nodes = [node("frame", null, { name: "Home", kind: "frame" }), node("hero", "frame", { name: "Hero", kind: "group" }), node("title", "hero", { name: "Title", kind: "text", text: { content: "Welcome", fontSize: 32, fontWeight: 700, lineHeight: 1.2, align: "left" } })]
    const entry = { revision: 4, nodes, index: indexNodes(nodes) }
    const page = { id: 12, name: "Home", position: 0, revision: 4, nodeCount: 3, bounds: null, updatedAtMs: 0 }
    const text = designContext({ project, page, entry, selection: ["hero", "title", "gone"] })
    expect(text).toContain('Project: "Shop" (id 3)')
    expect(text).toContain('Active page: "Home" (id 12, revision 4, 3 layers)')
    expect(text).toContain("Selected layers (2):")
    expect(text).toContain('- `hero` "Hero" group 120x40 at (10, 20) in Home (frame), 1 children')
    expect(text).toContain('text "Welcome"')
    expect(text).toContain("Design system: Shadcn Slate (shadcn-slate)")
    expect(text).toContain("- Brand voice: Use orange accents.")
    expect(text).toContain("- Accessibility:")
    expect(text).toContain('design_get_page {"project": 3, "page": 12}, then change hero, title')
    const attachment = contextAttachment(text)
    expect(attachment.name).toBe(CONTEXT_FILE)
    expect(new TextDecoder().decode(Uint8Array.from(atob(attachment.dataBase64), (char) => char.charCodeAt(0)))).toBe(text)
  })

  it("says when nothing is selected", () => {
    expect(designContext({ project, page: null, entry: undefined, selection: [] })).toContain("Selected layers: none")
  })
})

describe("skills", () => {
  it("toggles, saves, edits and removes custom skills", () => {
    let skills = { enabled: [], custom: [] } as Project["settings"]["skills"]
    skills = toggled(skills, "responsive", true)
    expect(skills.enabled).toEqual(["responsive"])
    const id = skillId("Brand Voice!", ["brand-voice"])
    expect(id).toBe("brand-voice-2")
    skills = savedSkill(skills, { id, name: "Brand", body: "Orange" })
    expect(skills.enabled).toEqual(["responsive", id])
    skills = savedSkill(skills, { id, name: "Brand", body: "Orange accents" })
    expect(skills.custom).toEqual([{ id, name: "Brand", body: "Orange accents" }])
    expect(enabledSkills(skills).map((skill) => skill.id)).toEqual(["responsive", id])
    skills = removedSkill(toggled(skills, "responsive", false), id)
    expect(skills).toEqual({ enabled: [], custom: [] })
  })
})

describe("design systems", () => {
  it("swap preset tokens and keep custom ones", () => {
    const material = designSystem("material-3")
    if (material === undefined) throw new Error("missing preset")
    const merged = withSystem({ ...DEFAULT_TOKENS, colors: { ...DEFAULT_TOKENS.colors, mine: "#123456" } }, material)
    expect(merged.colors.brand).toBe("#6750a4")
    expect(merged.colors.mine).toBe("#123456")
    expect(DESIGN_SYSTEMS.map((system) => system.id)).toEqual(["mango", "tailwind-neutral", "shadcn-slate", "apple-hig", "material-3"])
    for (const system of DESIGN_SYSTEMS) expect(Object.keys(system.tokens.colors).sort()).toEqual(Object.keys(DEFAULT_TOKENS.colors).sort())
  })

  it("seed token-bound library components with one root each", () => {
    for (const item of systemComponents()) {
      expect(item.nodes.filter((entry) => entry.parent === null)).toHaveLength(1)
      expect(JSON.stringify(item.nodes)).toContain("var(--ds-color-")
    }
  })
})
