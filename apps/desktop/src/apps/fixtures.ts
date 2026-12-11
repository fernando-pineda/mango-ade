import type { App } from "./ipc"

export function appFixture(slug: string, patch: Partial<App> = {}): App {
  return {
    slug,
    name: slug.replace(/-/g, " "),
    description: "",
    icon: "",
    entry: "index.html",
    tags: [],
    createdAtMs: 1,
    updatedAtMs: 1,
    createdByBot: null,
    fileCount: 1,
    totalBytes: 10,
    background: false,
    hasBackend: false,
    ...patch,
  }
}
