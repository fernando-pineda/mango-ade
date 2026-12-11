import type { FileInput } from "./ipc"

export type AppTemplate = "blank" | "starter"

export const APP_TEMPLATES: readonly { id: AppTemplate; label: string; description: string }[] = [
  { id: "blank", label: "Blank", description: "One empty page styled with Mango's theme." },
  { id: "starter", label: "Starter", description: "A counter that keeps its value with window.mango.storage." },
]

const BLANK = `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <title>{{name}}</title>
    <style>
      main { max-width: 640px; margin: 0 auto; padding: 32px 20px; }
      h1 { font-size: 20px; margin: 0 0 8px; }
      p { color: var(--mango-text-muted); margin: 0; }
    </style>
  </head>
  <body>
    <main>
      <h1>{{name}}</h1>
      <p>Edit this app from Code, or ask an agent to build it.</p>
    </main>
  </body>
</html>
`

const STARTER = `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <title>{{name}}</title>
    <style>
      main { max-width: 480px; margin: 0 auto; padding: 32px 20px; display: grid; gap: 16px; }
      h1 { font-size: 20px; margin: 0; }
      .card { background: var(--mango-surface-2); border: 1px solid var(--mango-border); border-radius: var(--mango-radius-lg); padding: 20px; display: grid; gap: 12px; }
      .count { font-size: 48px; font-weight: 600; font-variant-numeric: tabular-nums; }
      .row { display: flex; gap: 8px; }
      button { font: inherit; border: 0; border-radius: var(--mango-radius); padding: 8px 14px; cursor: pointer; }
      .primary { background: var(--mango-accent); color: var(--mango-accent-text); }
      .primary:hover { background: var(--mango-accent-hover); }
      .quiet { background: var(--mango-surface-3); color: var(--mango-text); }
      small { color: var(--mango-text-muted); }
    </style>
  </head>
  <body>
    <main>
      <h1>{{name}}</h1>
      <section class="card">
        <span class="count" id="count">0</span>
        <div class="row">
          <button class="primary" id="add" type="button">Add one</button>
          <button class="quiet" id="reset" type="button">Reset</button>
        </div>
        <small id="theme"></small>
      </section>
    </main>
    <script>
      const count = document.getElementById("count")
      const theme = document.getElementById("theme")
      const show = (value) => { count.textContent = String(value) }
      const showTheme = (name) => { theme.textContent = "Saved with window.mango.storage · " + name + " mode" }
      mango.storage.get("count").then((value) => show(value ?? 0))
      document.getElementById("add").addEventListener("click", async () => {
        const next = ((await mango.storage.get("count")) ?? 0) + 1
        await mango.storage.set("count", next)
        show(next)
      })
      document.getElementById("reset").addEventListener("click", async () => {
        await mango.storage.delete("count")
        show(0)
      })
      showTheme(mango.theme.current)
      mango.theme.onChange(showTheme)
    </script>
  </body>
</html>
`

function escapeHtml(text: string): string {
  return text.replace(/[&<>"']/g, (character) => `&#${String(character.charCodeAt(0))};`)
}

export function templateFiles(template: AppTemplate, name: string): FileInput[] {
  const source = template === "starter" ? STARTER : BLANK
  return [{ path: "index.html", text: source.replaceAll("{{name}}", escapeHtml(name)) }]
}

export function slugify(name: string): string {
  const slug = name
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 48)
    .replace(/-+$/g, "")
  return slug === "" ? "app" : slug
}

export function uniqueSlug(base: string, taken: ReadonlySet<string>): string {
  if (!taken.has(base)) return base
  for (let index = 2; ; index += 1) {
    const suffix = `-${String(index)}`
    const candidate = `${base.slice(0, 48 - suffix.length).replace(/-+$/g, "")}${suffix}`
    if (!taken.has(candidate)) return candidate
  }
}

export const SLUG_PATTERN = /^[a-z0-9]+(-[a-z0-9]+)*$/

export function isSlug(slug: string): boolean {
  return slug.length <= 48 && SLUG_PATTERN.test(slug)
}
