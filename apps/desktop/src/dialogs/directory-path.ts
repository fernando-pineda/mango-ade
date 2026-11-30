export function expandHome(path: string, home: string | null): string {
  if (home === null) return path
  if (path === "~") return home
  return path.startsWith("~/") ? `${home.replace(/\/$/, "")}${path.slice(1)}` : path
}

export function splitTyped(typed: string): { parent: string; prefix: string } {
  const cut = typed.lastIndexOf("/") + 1
  return { parent: typed.slice(0, cut), prefix: typed.slice(cut) }
}

export function withoutTrailingSlash(path: string): string {
  return path.length > 1 && path.endsWith("/") ? path.slice(0, -1) : path
}

export function parentOf(path: string): string {
  const cut = path.lastIndexOf("/")
  return cut <= 0 ? "/" : path.slice(0, cut)
}

export function childOf(dir: string, name: string): string {
  return dir === "/" ? `/${name}` : `${dir}/${name}`
}

export function withTilde(path: string, home: string | null): string {
  if (home === null) return path
  const root = withoutTrailingSlash(home)
  if (path === root) return "~"
  return path.startsWith(`${root}/`) ? `~${path.slice(root.length)}` : path
}
