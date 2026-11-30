export function expandHome(path: string, home: string | null): string {
  if (home === null) return path
  if (path === "~") return home
  return path.startsWith("~/") ? `${home.replace(/\/$/, "")}${path.slice(1)}` : path
}

export function splitTyped(typed: string): { parent: string; prefix: string } {
  const cut = typed.lastIndexOf("/") + 1
  return { parent: typed.slice(0, cut), prefix: typed.slice(cut) }
}

export function upOneLevel(path: string): string {
  const trimmed = path.slice(0, -1)
  return trimmed.slice(0, trimmed.lastIndexOf("/") + 1)
}

export function withoutTrailingSlash(path: string): string {
  return path.length > 1 && path.endsWith("/") ? path.slice(0, -1) : path
}
