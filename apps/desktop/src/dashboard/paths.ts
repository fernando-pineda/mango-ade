import { childOf, withoutTrailingSlash } from "@/dialogs/directory-path"

export type Crumb = { label: string; path: string }

export function pathCrumbs(dir: string, home: string | null): Crumb[] {
  const root = home === null ? null : withoutTrailingSlash(home)
  const underHome = root !== null && (dir === root || dir.startsWith(`${root}/`))
  const crumbs: Crumb[] = underHome ? [{ label: "~", path: root }] : [{ label: "/", path: "/" }]
  const rest = underHome ? dir.slice(root.length) : dir
  for (const name of rest.split("/")) {
    if (name === "") continue
    const parent = crumbs[crumbs.length - 1]?.path ?? "/"
    crumbs.push({ label: name, path: childOf(parent, name) })
  }
  return crumbs
}

export function baseName(path: string): string {
  return path === "/" ? "/" : (withoutTrailingSlash(path).split("/").pop() ?? path)
}
