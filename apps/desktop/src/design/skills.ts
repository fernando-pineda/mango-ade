import type { CustomSkill, Skills } from "./types"

export type Skill = { id: string; name: string; description: string; body: string }

export const BUILTIN_SKILLS: readonly Skill[] = [
  { id: "accessibility", name: "Accessibility", description: "Contrast, focus and hit targets", body: "Keep text contrast at WCAG AA (4.5:1 body, 3:1 large), hit targets at least 44x44, visible focus states, and never rely on color alone." },
  { id: "responsive", name: "Responsive", description: "Desktop, tablet and mobile frames", body: "When you add or change a screen, keep matching Desktop 1440, Tablet 768 and Mobile 390 frames in sync, using auto layout so content reflows." },
  { id: "tokens-only", name: "Tokens only", description: "Bind colors, spacing and type to tokens", body: "Use the project design tokens for every color (var(--ds-color-<name>)), gap, padding, radius, font and shadow through bindings; never hard-code a value a token covers." },
  { id: "auto-layout", name: "Auto layout", description: "Flex and grid over absolute positions", body: "Build containers with flex or grid layouts, gaps and padding instead of absolutely positioned children, so they export as clean React + Tailwind." },
  { id: "motion-subtle", name: "Subtle motion", description: "Short, purposeful animations", body: "Prefer motion specs of 150 to 300 ms with ease_out or spring easing; animate opacity and transform only, and give each screen at most one hero animation." },
  { id: "copywriting", name: "Real copy", description: "Realistic text, no lorem ipsum", body: "Write short, specific, realistic copy for every text layer; no lorem ipsum, no placeholder names." },
]

export const SKILL_ID = /^[a-z0-9][a-z0-9-]{0,47}$/
export const MAX_CUSTOM_SKILLS = 16
export const MAX_SKILL_BODY = 2000

export function skillId(name: string, taken: readonly string[]): string {
  const stem = name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 40) || "skill"
  let id = stem
  for (let at = 2; taken.includes(id); at += 1) id = `${stem}-${String(at)}`
  return id
}

export function allSkills(custom: readonly CustomSkill[]): Skill[] {
  return [...BUILTIN_SKILLS, ...custom.map((skill) => ({ ...skill, description: "Custom skill" }))]
}

export function enabledSkills(skills: Skills): Skill[] {
  return allSkills(skills.custom).filter((skill) => skills.enabled.includes(skill.id))
}

export function toggled(skills: Skills, id: string, on: boolean): Skills {
  const enabled = skills.enabled.filter((item) => item !== id)
  return { ...skills, enabled: on ? [...enabled, id] : enabled }
}

export function savedSkill(skills: Skills, skill: CustomSkill): Skills {
  const exists = skills.custom.some((item) => item.id === skill.id)
  const custom = exists ? skills.custom.map((item) => (item.id === skill.id ? skill : item)) : [...skills.custom, skill]
  return { custom, enabled: exists || skills.enabled.includes(skill.id) ? skills.enabled : [...skills.enabled, skill.id] }
}

export function removedSkill(skills: Skills, id: string): Skills {
  return { custom: skills.custom.filter((item) => item.id !== id), enabled: skills.enabled.filter((item) => item !== id) }
}
