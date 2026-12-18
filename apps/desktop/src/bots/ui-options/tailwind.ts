import { compile } from "tailwindcss"
import tailwindCss from "tailwindcss/index.css?raw"

const MAX_CACHED = 32

const INPUT = `@import "tailwindcss";
@custom-variant dark (&:where(.dark, .dark *));
@theme inline {
  --color-mango-bg: var(--mango-bg);
  --color-mango-surface: var(--mango-surface);
  --color-mango-surface-2: var(--mango-surface-2);
  --color-mango-surface-3: var(--mango-surface-3);
  --color-mango-hover: var(--mango-hover);
  --color-mango-text: var(--mango-text);
  --color-mango-text-muted: var(--mango-text-muted);
  --color-mango-text-subtle: var(--mango-text-subtle);
  --color-mango-border: var(--mango-border);
  --color-mango-border-strong: var(--mango-border-strong);
  --color-mango-accent: var(--mango-accent);
  --color-mango-accent-hover: var(--mango-accent-hover);
  --color-mango-accent-text: var(--mango-accent-text);
  --color-mango-danger: var(--mango-danger);
  --color-mango-success: var(--mango-success);
  --color-mango-warning: var(--mango-warning);
  --font-sans: var(--mango-font);
  --font-mono: var(--mango-mono);
  --radius-mango-sm: var(--mango-radius-sm);
  --radius-mango: var(--mango-radius);
  --radius-mango-lg: var(--mango-radius-lg);
}
`

const cache = new Map<string, Promise<string>>()

async function build(classes: readonly string[]): Promise<string> {
  const compiler = await compile(INPUT, {
    loadStylesheet: (id) => {
      if (id !== "tailwindcss") return Promise.reject(new Error(`${id} is not available offline`))
      return Promise.resolve({ path: "tailwindcss/index.css", base: "", content: tailwindCss })
    },
  })
  return compiler.build([...classes])
}

export function tailwindCssFor(classes: readonly string[]): Promise<string> {
  const key = classes.join(" ")
  const cached = cache.get(key)
  if (cached !== undefined) {
    cache.delete(key)
    cache.set(key, cached)
    return cached
  }
  const css = build(classes)
  cache.set(key, css)
  css.catch(() => {
    if (cache.get(key) === css) cache.delete(key)
  })
  for (const stale of cache.keys()) {
    if (cache.size <= MAX_CACHED) break
    cache.delete(stale)
  }
  return css
}
