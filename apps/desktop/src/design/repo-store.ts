import { useEffect } from "react"

import { createStore } from "@/lib/store"

import { componentName, fileName, pageSource, tokensCss } from "./codegen-tsx"
import * as ipc from "./ipc"
import { repoSignal } from "./signals"
import { openPage } from "./pages-panel"
import { designStore, openProject, reportError } from "./store"
import type { RepoFile, RepoStatus } from "./types"

export type RepoState = { project: number | null; status: RepoStatus | null; loaded: boolean; busy: string | null }

export const repoStore = createStore<RepoState>({ project: null, status: null, loaded: false, busy: null })

function target(): { place: string; project: number } | null {
  const { place, project } = designStore.get()
  return place === null || project === null ? null : { place, project: project.id }
}

function apply(project: number, status: RepoStatus | null) {
  if (designStore.get().project?.id !== project) return
  repoStore.set({ ...repoStore.get(), project, status, loaded: true })
}

async function run<T>(label: string, work: (place: string, project: number) => Promise<T>): Promise<T | undefined> {
  const current = target()
  if (current === null) return undefined
  repoStore.set({ ...repoStore.get(), busy: label })
  try {
    return await work(current.place, current.project)
  } catch (error) {
    reportError(error)
    return undefined
  } finally {
    repoStore.set({ ...repoStore.get(), busy: null })
  }
}

export async function refreshRepo() {
  const current = target()
  if (current === null) return
  try {
    apply(current.project, await ipc.getRepo(current.place, current.project))
  } catch (error) {
    apply(current.project, repoStore.get().project === current.project ? repoStore.get().status : null)
    reportError(error)
  }
}

export function useRepo(): RepoState {
  const project = designStore.use((state) => state.project?.id ?? null)
  const signal = repoSignal.use((value) => value)
  useEffect(() => {
    if (project === null) return
    if (repoStore.get().project !== project) repoStore.set({ project, status: null, loaded: false, busy: null })
    void refreshRepo()
  }, [project, signal])
  return repoStore.use((state) => state)
}

export function linkRepo(path: string, dir: string) {
  return run("Linking", async (place, project) => {
    apply(project, await ipc.linkRepo(place, project, path, dir))
    return true
  })
}

export function unlinkRepo() {
  return run("Unlinking", async (place, project) => {
    await ipc.unlinkRepo(place, project)
    apply(project, null)
  })
}

export function switchBranch(branch: string, create: boolean) {
  return run(create ? "Creating branch" : "Switching branch", async (place, project) => {
    apply(project, await ipc.switchBranch(place, project, branch, create))
    return true
  })
}

export function commitRepo(message: string) {
  return run("Committing", async (place, project) => {
    apply(project, await ipc.commitRepo(place, project, message))
    return true
  })
}

export function pushRepo() {
  return run("Pushing", async (place, project) => {
    apply(project, await ipc.pushRepo(place, project))
    return true
  })
}

export function createPullRequest(title: string, body: string, base: string) {
  return run("Opening pull request", (place, project) => ipc.createPullRequest(place, project, title, body, base))
}

export function listRepoFiles() {
  return run("Listing files", (place, project) => ipc.listRepoFiles(place, project))
}

function join(dir: string, name: string): string {
  return dir === "" ? name : `${dir.replace(/\/+$/, "")}/${name}`
}

export async function syncFiles(pageIds: readonly number[]): Promise<RepoFile[]> {
  const { place, project, pages, library, assets } = designStore.get()
  const status = repoStore.get().status
  if (place === null || project === null || status === null) return []
  const wanted = pages.filter((page) => pageIds.includes(page.id))
  const loaded = new Map<number, ipc.LoadedPage>()
  for (let missing = wanted.map((page) => page.id); missing.length > 0; missing = missing.filter((id) => !loaded.has(id))) {
    const got = await ipc.getPages(place, project.id, missing.slice(0, 32))
    if (got.length === 0) throw new Error(`could not load page ${String(missing[0])} to sync`)
    for (const page of got) loaded.set(page.summary.id, page)
  }
  const context = { library, assetName: (id: number) => assets.find((asset) => asset.id === id)?.name ?? `asset-${String(id)}` }
  const used = new Set<string>()
  const files: RepoFile[] = [{ path: join(status.dir, "design-tokens.css"), text: tokensCss(project.settings.tokens) }]
  for (const page of wanted) {
    const nodes = loaded.get(page.id)?.nodes
    if (nodes === undefined) throw new Error(`could not load page ${page.name} to sync`)
    let name = fileName(page.name)
    for (let at = 2; used.has(name); at += 1) name = `${componentName(page.name)}${String(at)}.tsx`
    used.add(name)
    files.push({ path: join(status.dir, name), text: pageSource(name.replace(/\.tsx$/, ""), nodes, context) })
  }
  return files
}

const MAX_BATCH_FILES = 100
const MAX_BATCH_BYTES = 4 * 1024 * 1024

export function writeBatches(files: readonly RepoFile[]): RepoFile[][] {
  const batches: RepoFile[][] = []
  let bytes = 0
  for (const file of files) {
    const last = batches.at(-1)
    const size = new TextEncoder().encode(file.text).length
    if (last === undefined || last.length >= MAX_BATCH_FILES || bytes + size > MAX_BATCH_BYTES) {
      batches.push([file])
      bytes = size
    } else {
      last.push(file)
      bytes += size
    }
  }
  return batches
}

export function syncPages(pageIds: readonly number[]) {
  return run("Syncing", async (place, project) => {
    const files = await syncFiles(pageIds)
    if (files.length === 0) return 0
    for (const batch of writeBatches(files)) apply(project, await ipc.writeRepoFiles(place, project, batch))
    return files.length - 1
  })
}

export function importRepoFile(path: string) {
  return run("Importing", async (place, project) => {
    const [{ importTsx }, file] = await Promise.all([import("./import-tsx"), ipc.readRepoFile(place, project, path)])
    const imported = await importTsx(file.text, file.path)
    const [summary] = await ipc.createPages(place, project, [{ name: imported.name, index: null, nodes: imported.nodes, placed: false }])
    if (summary !== undefined) {
      await openProject(project, true)
      openPage(summary)
    }
    return imported.warnings
  })
}
