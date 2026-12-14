import { designSystem } from "./design-systems"
import { enabledSkills } from "./skills"
import { toBase64, type PageEntry } from "./store"
import { childrenOf } from "./tree"
import type { DesignNode, PageSummary, Project } from "./types"

export const CONTEXT_FILE = "design-context.md"
const MAX_SELECTED = 24
const MAX_CONTEXT = 24_000
const CODE_RUNTIME = "Code layers: html renders live with Tailwind CSS classes (dark: follows the canvas theme), Lucide icons (<i data-lucide=\"name\"></i>), the --ds-* tokens above and CDN libraries (cdn.jsdelivr.net, unpkg.com, esm.sh, cdnjs.cloudflare.com); a single <svg> renders inline and transparent."

export type ContextInput = { project: Project; page: PageSummary | null; entry: PageEntry | undefined; selection: readonly string[] }

function size(value: number): string {
  return String(Math.round(value))
}

function describe(node: DesignNode, entry: PageEntry): string {
  const parent = node.parent === null ? "page" : `${entry.index.byId.get(node.parent)?.name ?? node.parent} (${node.parent})`
  const kids = childrenOf(entry.index, node.id).length
  const extra = node.text !== null ? `, text "${node.text.content.slice(0, 80)}"` : node.layout !== null ? `, ${node.layout.mode ?? "flex"} ${node.layout.direction} layout` : ""
  return `- \`${node.id}\` "${node.name}" ${node.kind} ${size(node.width)}x${size(node.height)} at (${size(node.x)}, ${size(node.y)}) in ${parent}, ${String(kids)} children${extra}`
}

export function designContext({ project, page, entry, selection }: ContextInput): string {
  const lines = ["# Mango Design context", "", `Project: "${project.name}" (id ${String(project.id)})`]
  if (page !== null) lines.push(`Active page: "${page.name}" (id ${String(page.id)}, revision ${String(page.revision)}, ${String(page.nodeCount)} layers)`)
  const selected = entry === undefined ? [] : selection.map((id) => entry.index.byId.get(id)).filter((node): node is DesignNode => node !== undefined)
  lines.push("")
  if (selected.length === 0 || entry === undefined) lines.push("Selected layers: none (the request is about the page or project).")
  else {
    lines.push(`Selected layers (${String(selected.length)}):`)
    for (const node of selected.slice(0, MAX_SELECTED)) lines.push(describe(node, entry))
    if (selected.length > MAX_SELECTED) lines.push(`- and ${String(selected.length - MAX_SELECTED)} more`)
  }
  const system = designSystem(project.settings.designSystem)
  const tokens = project.settings.tokens
  lines.push("", `Design system: ${system === undefined ? "project tokens" : `${system.name} (${system.id})`}`)
  lines.push(`Color tokens: ${Object.entries(tokens.colors).map(([name, value]) => `--ds-color-${name} ${value}`).join(", ")}`)
  lines.push(`Spacing: ${Object.keys(tokens.spacing).join(", ")}; radii: ${Object.keys(tokens.radii).join(", ")}; type: ${Object.keys(tokens.typography).join(", ")}; shadows: ${Object.keys(tokens.shadows).join(", ")}`)
  lines.push(CODE_RUNTIME)
  const skills = enabledSkills(project.settings.skills)
  if (skills.length > 0) {
    lines.push("", "Enabled skills (follow them):")
    for (const skill of skills) lines.push(`- ${skill.name}: ${skill.body.replace(/\s+/g, " ").trim()}`)
  }
  if (page !== null) {
    const ids = selected.length === 0 ? "" : `, then change ${selected.map((node) => node.id).slice(0, 4).join(", ")}`
    lines.push("", `Read the layers with design_get_page {"project": ${String(project.id)}, "page": ${String(page.id)}}${ids} in one design_mutate_nodes batch.`)
  }
  return lines.join("\n").slice(0, MAX_CONTEXT)
}

export function contextAttachment(text: string): { mimeType: string; name: string; dataBase64: string } {
  return { mimeType: "text/markdown", name: CONTEXT_FILE, dataBase64: toBase64(new TextEncoder().encode(text)) }
}
