import type { PlaceId } from "@/lib/ipc"
import { createStore } from "@/lib/store"

import { History } from "./history"
import { newNodeId, newOrigin } from "./ids"
import * as ipc from "./ipc"
import { DesignOpError, applyOps, subtreeIds } from "./ops"
import { applyTokenPatch, mergeTokenPatch, tokenPatch, type TokenPatch } from "./tokens"
import { indexNodes, type PageIndex } from "./tree"
import { noteAgentEdit, repoSignal } from "./signals"
import { BREAKPOINT_SIZES, type Asset, type Breakpoint, type CanvasTheme, type DesignNode, type DesignTokens, type LibraryItem, type NodeOp, type PageSummary, type Project, type ProjectSettings, type Skills, type Version } from "./types"

export type Tool = "select" | "frame" | "rect" | "ellipse" | "text" | "code" | "pen" | "hand"

export type PageEntry = { revision: number; nodes: DesignNode[]; index: PageIndex }

export type DesignState = {
  place: PlaceId | null
  projects: Project[] | null
  project: Project | null
  pages: PageSummary[]
  cache: ReadonlyMap<number, PageEntry>
  activePage: number | null
  selection: readonly string[]
  tool: Tool
  editing: string | null
  library: LibraryItem[]
  assets: Asset[]
  versions: Version[]
  error: string | null
  canUndo: boolean
  canRedo: boolean
}

const INITIAL: DesignState = {
  place: null,
  projects: null,
  project: null,
  pages: [],
  cache: new Map(),
  activePage: null,
  selection: [],
  tool: "select",
  editing: null,
  library: [],
  assets: [],
  versions: [],
  error: null,
  canUndo: false,
  canRedo: false,
}

export const designStore = createStore<DesignState>(INITIAL)

export const origin = newOrigin()
export const AGENT_ORIGIN = "agent"
const history = new History()
const pending = new Map<number, number>()
const stale = new Set<number>()
const loading = new Set<number>()
const sending = new Map<number, Promise<void>>()
const LOAD_BATCH = 32

function update(change: (state: DesignState) => Partial<DesignState>) {
  const state = designStore.get()
  designStore.set({ ...state, ...change(state) })
}

function syncHistory() {
  update(() => ({ canUndo: history.canUndo, canRedo: history.canRedo }))
}

export function reportError(error: unknown) {
  update(() => ({ error: error instanceof Error ? error.message : String(error) }))
}

export function clearError() {
  update(() => ({ error: null }))
}

function context(): { place: PlaceId; project: number } | null {
  const { place, project } = designStore.get()
  return place === null || project === null ? null : { place, project: project.id }
}

function entry(nodes: DesignNode[], revision: number): PageEntry {
  return { revision, nodes, index: indexNodes(nodes) }
}

function withCache(change: (cache: Map<number, PageEntry>) => void): Pick<DesignState, "cache"> {
  const cache = new Map(designStore.get().cache)
  change(cache)
  return { cache }
}

function upsertSummary(pages: readonly PageSummary[], summary: PageSummary): PageSummary[] {
  const found = pages.some((page) => page.id === summary.id)
  const next = found ? pages.map((page) => (page.id === summary.id ? summary : page)) : [...pages, summary]
  return next.sort((a, b) => a.position - b.position)
}

export function setPlace(place: PlaceId | null) {
  if (designStore.get().place === place) return
  history.clear()
  designStore.set({ ...INITIAL, place })
  if (place !== null) void loadProjects()
}

export async function loadProjects() {
  const place = designStore.get().place
  if (place === null) return
  try {
    const projects = await ipc.listProjects(place)
    if (designStore.get().place !== place) return
    update(() => ({ projects }))
  } catch (error) {
    reportError(error)
  }
}

export async function openProject(id: number, keepSelection = false) {
  const place = designStore.get().place
  if (place === null) return
  try {
    const detail = await ipc.getProject(place, id)
    if (designStore.get().place !== place) return
    loading.clear()
    stale.clear()
    const sameProject = designStore.get().project?.id === id
    if (!sameProject) history.clear()
    update((state) => ({
      project: detail.project,
      pages: detail.pages,
      cache: new Map(),
      activePage: sameProject && detail.pages.some((page) => page.id === state.activePage) ? state.activePage : (detail.pages[0]?.id ?? null),
      selection: keepSelection ? state.selection : [],
      editing: null,
      canUndo: history.canUndo,
      canRedo: history.canRedo,
    }))
    await Promise.all([loadLibrary(), loadAssets()])
  } catch (error) {
    reportError(error)
  }
}

export function closeProject() {
  history.clear()
  update(() => ({ project: null, pages: [], cache: new Map(), activePage: null, selection: [], library: [], assets: [], versions: [] }))
}

export async function createProject(name: string) {
  const place = designStore.get().place
  if (place === null) return
  try {
    const project = await ipc.createProject(place, name)
    update((state) => ({ projects: [project, ...(state.projects ?? []).filter((item) => item.id !== project.id)] }))
    await openProject(project.id)
  } catch (error) {
    reportError(error)
  }
}

export async function renameProject(name: string) {
  const target = context()
  if (target === null) return
  try {
    applyProject(await ipc.updateProject(target.place, target.project, { name }))
  } catch (error) {
    reportError(error)
  }
}

type SettingsChange = { settings: Partial<Omit<ProjectSettings, "tokens">>; tokens: TokenPatch }
type SettingsQueue = { pending: SettingsChange | null; chain: Promise<void> }

const settingsQueues = new Map<string, SettingsQueue>()

function patchSettings(change: SettingsChange): Promise<void> {
  const target = context()
  const project = designStore.get().project
  if (target === null || project === null) return Promise.resolve()
  applyProject({ ...project, settings: { ...project.settings, ...change.settings, tokens: applyTokenPatch(project.settings.tokens, change.tokens) } })
  const key = target.place + ":" + String(target.project)
  const queue = settingsQueues.get(key) ?? { pending: null, chain: Promise.resolve() }
  settingsQueues.set(key, queue)
  const waiting = queue.pending !== null
  queue.pending = queue.pending === null ? change : { settings: { ...queue.pending.settings, ...change.settings }, tokens: mergeTokenPatch(queue.pending.tokens, change.tokens) }
  if (waiting) return queue.chain
  const idle = () => queue.pending === null
  queue.chain = queue.chain.then(async () => {
    const next = queue.pending
    queue.pending = null
    if (next === null) return
    try {
      const saved = await ipc.updateProject(target.place, target.project, next)
      if (idle() && designStore.get().project?.id === target.project) applyProject(saved)
    } catch (error) {
      reportError(error)
      if (idle()) void openProject(target.project, true)
    }
  })
  return queue.chain
}

export async function setCanvasTheme(theme: CanvasTheme) {
  await patchSettings({ settings: { theme }, tokens: {} })
}

export async function setTokens(tokens: DesignTokens) {
  const project = designStore.get().project
  if (project === null) return
  await patchSettings({ settings: {}, tokens: tokenPatch(project.settings.tokens, tokens) })
}

export async function setDesignSystem(id: string, tokens: DesignTokens) {
  const project = designStore.get().project
  if (project === null) return
  await patchSettings({ settings: { designSystem: id }, tokens: tokenPatch(project.settings.tokens, tokens) })
}

export async function setSkills(skills: Skills) {
  await patchSettings({ settings: { skills }, tokens: {} })
}

export async function addLibraryItems(items: readonly { name: string; category: string; nodes: DesignNode[] }[]) {
  const target = context()
  if (target === null) return
  try {
    for (const item of items) await ipc.saveLibraryItem(target.place, target.project, item.name, item.category, remapIds(item.nodes))
    await loadLibrary()
  } catch (error) {
    reportError(error)
  }
}

export async function removeProject(id: number) {
  const place = designStore.get().place
  if (place === null) return
  try {
    await ipc.deleteProject(place, id)
    dropProject(id)
  } catch (error) {
    reportError(error)
  }
}

function applyProject(project: Project) {
  update((state) => ({
    projects: state.projects === null ? null : [project, ...state.projects.filter((item) => item.id !== project.id)].sort((a, b) => b.updatedAtMs - a.updatedAtMs),
    project: state.project?.id === project.id ? project : state.project,
  }))
}

function dropProject(id: number) {
  if (designStore.get().project?.id === id) closeProject()
  update((state) => ({ projects: state.projects?.filter((item) => item.id !== id) ?? null }))
}

export async function ensurePages(ids: readonly number[]) {
  const target = context()
  if (target === null) return
  const { cache, pages } = designStore.get()
  const known = new Set(pages.map((page) => page.id))
  const wanted = ids.filter((id) => known.has(id) && !cache.has(id) && !loading.has(id))
  for (let start = 0; start < wanted.length; start += LOAD_BATCH) {
    const batch = wanted.slice(start, start + LOAD_BATCH)
    for (const id of batch) loading.add(id)
    try {
      const loaded = await ipc.getPages(target.place, target.project, batch)
      if (context()?.project !== target.project) return
      update(() =>
        withCache((next) => {
          for (const page of loaded) if (loading.has(page.summary.id)) next.set(page.summary.id, entry(page.nodes, page.summary.revision))
        }),
      )
    } catch (error) {
      reportError(error)
    } finally {
      for (const id of batch) loading.delete(id)
    }
  }
}

async function refetch(page: number) {
  const target = context()
  if (target === null) return
  stale.delete(page)
  try {
    const [loaded] = await ipc.getPages(target.place, target.project, [page])
    if (loaded === undefined || context()?.project !== target.project) return
    if ((pending.get(page) ?? 0) > 0) {
      stale.add(page)
      return
    }
    update((state) => ({
      ...withCache((next) => next.set(page, entry(loaded.nodes, loaded.summary.revision))),
      pages: upsertSummary(state.pages, loaded.summary),
    }))
  } catch (error) {
    reportError(error)
  }
}

function send(page: number, ops: readonly NodeOp[]) {
  const target = context()
  if (target === null || ops.length === 0) return
  pending.set(page, (pending.get(page) ?? 0) + 1)
  const run = (sending.get(page) ?? Promise.resolve())
    .then(() => ipc.mutateNodes(target.place, target.project, page, origin, ops))
    .then((summary) => {
      if (context()?.project !== target.project) return
      update((state) => {
        const current = state.cache.get(page)
        return {
          pages: upsertSummary(state.pages, summary),
          ...(current === undefined ? {} : withCache((next) => next.set(page, { ...current, revision: Math.max(current.revision, summary.revision) }))),
        }
      })
    })
    .catch((error: unknown) => {
      reportError(error)
      stale.add(page)
    })
    .finally(() => {
      const left = (pending.get(page) ?? 1) - 1
      if (left > 0) pending.set(page, left)
      else pending.delete(page)
      if (sending.get(page) === run) sending.delete(page)
      if (left <= 0 && stale.has(page)) void refetch(page)
    })
  sending.set(page, run)
}

function applyLocal(page: number, ops: readonly NodeOp[]): ReturnType<typeof applyOps> | null {
  const current = designStore.get().cache.get(page)
  if (current === undefined) return null
  try {
    const applied = applyOps(current.nodes, ops)
    update((state) => {
      const ids = new Set(applied.nodes.map((node) => node.id))
      return {
        ...withCache((next) => next.set(page, entry(applied.nodes, current.revision))),
        selection: state.activePage === page ? state.selection.filter((id) => ids.has(id)) : state.selection,
      }
    })
    return applied
  } catch (error) {
    if (error instanceof DesignOpError) reportError(error)
    else throw error
    return null
  }
}

export function commit(page: number, ops: readonly NodeOp[], key: string | null = null): boolean {
  const applied = applyLocal(page, ops)
  if (applied === null) return false
  history.push({ page, ops: [...ops], inverse: applied.inverse, key, at: Date.now() })
  syncHistory()
  send(page, ops)
  return true
}

function replay(take: () => ReturnType<History["undo"]>, pick: (entry: NonNullable<ReturnType<History["undo"]>>) => NodeOp[]) {
  const step = take()
  syncHistory()
  if (step === undefined) return
  const ops = pick(step)
  if (applyLocal(step.page, ops) === null) {
    history.forgetPage(step.page)
    syncHistory()
    void refetch(step.page)
    return
  }
  update(() => ({ activePage: step.page }))
  send(step.page, ops)
}

export function undo() {
  replay(
    () => history.undo(),
    (step) => step.inverse,
  )
}

export function redo() {
  replay(
    () => history.redo(),
    (step) => step.ops,
  )
}

function touchedIds(ops: string): string[] {
  try {
    return (JSON.parse(ops) as NodeOp[]).map((op) => (op.op === "insert" ? op.node.id : op.id))
  } catch {
    return []
  }
}

export function handleEvent(event: ipc.DesignEvent) {
  const current = designStore.get().project?.id ?? null
  if (event === "resync") {
    void loadProjects()
    if (current !== null) void openProject(current, true)
    return
  }
  if ("project_changed" in event) {
    applyProject(event.project_changed)
    return
  }
  if ("project_deleted" in event) {
    dropProject(event.project_deleted)
    return
  }
  if ("page_changed" in event) {
    if (event.page_changed.project === current) update((state) => ({ pages: upsertSummary(state.pages, event.page_changed.page) }))
    return
  }
  if ("page_deleted" in event) {
    if (event.page_deleted.project !== current) return
    const page = event.page_deleted.page
    history.forgetPage(page)
    update((state) => {
      const pages = state.pages.filter((item) => item.id !== page)
      return {
        pages,
        ...withCache((next) => next.delete(page)),
        activePage: state.activePage === page ? (pages[0]?.id ?? null) : state.activePage,
        selection: state.activePage === page ? [] : state.selection,
        canUndo: history.canUndo,
        canRedo: history.canRedo,
      }
    })
    return
  }
  if ("pages_reordered" in event) {
    if (event.pages_reordered.project !== current) return
    const order = event.pages_reordered.order
    update((state) => ({
      pages: state.pages
        .map((page) => ({ ...page, position: order.indexOf(page.id) }))
        .filter((page) => page.position >= 0)
        .sort((a, b) => a.position - b.position),
    }))
    return
  }
  if ("nodes_changed" in event) {
    const change = event.nodes_changed
    if (change.project !== current) return
    const page = change.page.id
    update((state) => ({ pages: upsertSummary(state.pages, change.page) }))
    if (change.origin === origin) return
    if (change.origin === AGENT_ORIGIN) noteAgentEdit(page, change.ops === null ? [] : touchedIds(change.ops))
    const cached = designStore.get().cache.get(page)
    if (cached === undefined) return
    if ((pending.get(page) ?? 0) > 0) {
      stale.add(page)
      return
    }
    if (change.ops !== null && cached.revision === change.page.revision - 1) {
      try {
        const ops = JSON.parse(change.ops) as NodeOp[]
        const applied = applyOps(cached.nodes, ops)
        const touched = new Set(ops.map((op) => (op.op === "insert" ? op.node.id : op.id)))
        if (!applied.nodes.every((node) => !touched.has(node.id) || ipc.isNode(node))) {
          void refetch(page)
          return
        }
        update((state) => {
          const ids = new Set(applied.nodes.map((node) => node.id))
          return {
            ...withCache((next) => next.set(page, entry(applied.nodes, change.page.revision))),
            selection: state.activePage === page ? state.selection.filter((id) => ids.has(id)) : state.selection,
          }
        })
        return
      } catch {
        void refetch(page)
        return
      }
    }
    void refetch(page)
    return
  }
  if ("library_changed" in event) {
    if (event.library_changed === current) void loadLibrary()
    return
  }
  if ("assets_changed" in event) {
    if (event.assets_changed === current) void loadAssets()
    return
  }
  if ("versions_changed" in event) {
    if (event.versions_changed === current) void loadVersions()
    return
  }
  if ("repo_changed" in event) {
    if (event.repo_changed === current) repoSignal.set(repoSignal.get() + 1)
    return
  }
  if (event.restored === current) {
    history.clear()
    void openProject(current, false)
  }
}

export function setActivePage(page: number | null) {
  update((state) => (state.activePage === page ? {} : { activePage: page, selection: [], editing: null }))
}

export function select(ids: readonly string[], page?: number) {
  update((state) => ({ selection: ids, activePage: page ?? state.activePage, editing: null }))
}

export function setTool(tool: Tool) {
  update(() => ({ tool, editing: null }))
}

export function setEditing(id: string | null) {
  update(() => ({ editing: id }))
}

export function frameNode(name: string, breakpoint: Breakpoint, x = 0, y = 0, size?: { width: number; height: number }): DesignNode {
  const preset = breakpoint === "custom" ? (size ?? { width: 800, height: 600 }) : BREAKPOINT_SIZES[breakpoint]
  return {
    id: newNodeId(),
    parent: null,
    name,
    kind: "frame",
    x,
    y,
    width: size?.width ?? preset.width,
    height: size?.height ?? preset.height,
    visible: true,
    locked: false,
    style: { fill: "#ffffff", stroke: null, radius: 0, opacity: 1 },
    frame: { breakpoint, clip: true },
    layout: null,
    text: null,
    code: null,
    component: null,
    asset: null,
  }
}

export async function addPage(name: string, breakpoint: Breakpoint = designStore.get().project?.settings.breakpoint ?? "desktop") {
  const target = context()
  if (target === null) return
  try {
    const [summary] = await ipc.createPages(target.place, target.project, [{ name, index: null, nodes: [frameNode(breakpointName(breakpoint), breakpoint)], placed: false }])
    if (summary !== undefined) {
      update((state) => ({ pages: upsertSummary(state.pages, summary), activePage: summary.id, selection: [] }))
    }
    return summary
  } catch (error) {
    reportError(error)
    return undefined
  }
}

function breakpointName(breakpoint: Breakpoint): string {
  return breakpoint === "desktop" ? "Desktop" : breakpoint === "tablet" ? "Tablet" : breakpoint === "mobile" ? "Mobile" : "Frame"
}

export function remapIds(nodes: readonly DesignNode[]): DesignNode[] {
  const ids = new Map(nodes.map((node) => [node.id, newNodeId()]))
  return nodes.map((node) => ({ ...node, id: ids.get(node.id) ?? newNodeId(), parent: node.parent === null ? null : (ids.get(node.parent) ?? null) }))
}

export async function duplicatePage(page: number) {
  const target = context()
  const summary = designStore.get().pages.find((item) => item.id === page)
  if (target === null || summary === undefined) return
  try {
    await ensurePages([page])
    const nodes = designStore.get().cache.get(page)?.nodes
    if (nodes === undefined) return
    const [created] = await ipc.createPages(target.place, target.project, [{ name: `${summary.name} copy`, index: summary.position + 1, nodes: remapIds(nodes), placed: false }])
    if (created !== undefined) update((state) => ({ pages: upsertSummary(state.pages, created), activePage: created.id }))
  } catch (error) {
    reportError(error)
  }
}

export async function renamePageTo(page: number, name: string) {
  const target = context()
  if (target === null) return
  try {
    const summary = await ipc.renamePage(target.place, target.project, page, name)
    update((state) => ({ pages: upsertSummary(state.pages, summary) }))
  } catch (error) {
    reportError(error)
  }
}

export async function movePageTo(page: number, index: number) {
  const target = context()
  if (target === null) return
  update((state) => {
    const order = state.pages.filter((item) => item.id !== page)
    const moved = state.pages.find((item) => item.id === page)
    if (moved === undefined) return {}
    order.splice(Math.min(index, order.length), 0, moved)
    return { pages: order.map((item, position) => ({ ...item, position })) }
  })
  try {
    await ipc.movePage(target.place, target.project, page, index)
  } catch (error) {
    reportError(error)
    void openProject(target.project, true)
  }
}

export async function removePage(page: number) {
  const target = context()
  if (target === null) return
  try {
    await ipc.deletePage(target.place, target.project, page)
    handleEvent({ page_deleted: { project: target.project, page } })
  } catch (error) {
    reportError(error)
  }
}

export async function loadLibrary() {
  const target = context()
  if (target === null) return
  try {
    const library = await ipc.listLibrary(target.place, target.project)
    if (context()?.project === target.project) update(() => ({ library }))
  } catch (error) {
    reportError(error)
  }
}

export async function saveComponent(page: number, root: string, name: string) {
  const target = context()
  const nodes = designStore.get().cache.get(page)?.nodes
  if (target === null || nodes === undefined) return
  const inside = subtreeIds(nodes, root)
  const component = nodes.filter((node) => inside.has(node.id)).map((node) => (node.id === root ? { ...node, parent: null, x: 0, y: 0 } : node))
  try {
    const item = await ipc.saveLibraryItem(target.place, target.project, name, "Components", component)
    update((state) => ({ library: [...state.library.filter((existing) => existing.id !== item.id), item] }))
  } catch (error) {
    reportError(error)
  }
}

export async function removeLibraryItem(item: number) {
  const target = context()
  if (target === null) return
  try {
    await ipc.deleteLibraryItem(target.place, target.project, item)
    update((state) => ({ library: state.library.filter((existing) => existing.id !== item) }))
  } catch (error) {
    reportError(error)
  }
}

export async function loadAssets() {
  const target = context()
  if (target === null) return
  try {
    const assets = await ipc.listAssets(target.place, target.project)
    if (context()?.project === target.project) update(() => ({ assets }))
  } catch (error) {
    reportError(error)
  }
}

export async function uploadAsset(name: string, bytes: ArrayBuffer): Promise<Asset | undefined> {
  const target = context()
  if (target === null) return undefined
  try {
    const asset = await ipc.addAsset(target.place, target.project, name, toBase64(new Uint8Array(bytes)))
    update((state) => ({ assets: [asset, ...state.assets.filter((existing) => existing.id !== asset.id)] }))
    return asset
  } catch (error) {
    reportError(error)
    return undefined
  }
}

export function toBase64(bytes: Uint8Array): string {
  let binary = ""
  const chunk = 0x8000
  for (let start = 0; start < bytes.length; start += chunk) binary += String.fromCharCode(...bytes.subarray(start, start + chunk))
  return btoa(binary)
}

export async function removeAsset(asset: number) {
  const target = context()
  if (target === null) return
  try {
    await ipc.deleteAsset(target.place, target.project, asset)
    update((state) => ({ assets: state.assets.filter((existing) => existing.id !== asset) }))
  } catch (error) {
    reportError(error)
  }
}

export async function loadVersions() {
  const target = context()
  if (target === null) return
  try {
    const versions = await ipc.listVersions(target.place, target.project)
    if (context()?.project === target.project) update(() => ({ versions }))
  } catch (error) {
    reportError(error)
  }
}

export async function saveVersion(name: string) {
  const target = context()
  if (target === null) return
  try {
    await ipc.createVersion(target.place, target.project, name)
    await loadVersions()
  } catch (error) {
    reportError(error)
  }
}

export async function restore(version: number) {
  const target = context()
  if (target === null) return
  try {
    await ipc.restoreVersion(target.place, target.project, version)
    history.clear()
    await openProject(target.project, false)
    await loadVersions()
  } catch (error) {
    reportError(error)
  }
}

export type ProjectExport = {
  format: "mango-design"
  version: 1
  project: { name: string; description: string }
  pages: { name: string; nodes: DesignNode[] }[]
  library: { id: number; name: string; category: string; nodes: DesignNode[] }[]
}

export async function exportProject(): Promise<ProjectExport | null> {
  const target = context()
  const state = designStore.get()
  if (target === null || state.project === null) return null
  const pages: ProjectExport["pages"] = []
  for (let start = 0; start < state.pages.length; start += LOAD_BATCH) {
    let ids = state.pages.slice(start, start + LOAD_BATCH).map((page) => page.id)
    while (ids.length > 0) {
      const loaded = await ipc.getPages(target.place, target.project, ids)
      if (loaded.length === 0) throw new Error("the daemon returned no pages to export")
      pages.push(...loaded.map((page) => ({ name: page.summary.name, nodes: page.nodes })))
      const done = new Set(loaded.map((page) => page.summary.id))
      ids = ids.filter((id) => !done.has(id))
    }
  }
  return {
    format: "mango-design",
    version: 1,
    project: { name: state.project.name, description: state.project.description },
    pages,
    library: state.library.map((item) => ({ id: item.id, name: item.name, category: item.category, nodes: item.nodes })),
  }
}

export async function importProject(data: ProjectExport) {
  const place = designStore.get().place
  if (place === null) return
  try {
    const project = await ipc.createProject(place, `${data.project.name} (imported)`)
    const detail = await ipc.getProject(place, project.id)
    const components = new Map<number, number>()
    for (const item of data.library) {
      const saved = await ipc.saveLibraryItem(place, project.id, item.name, item.category, item.nodes)
      components.set(item.id, saved.id)
    }
    const relink = (node: DesignNode): DesignNode => (node.component === null ? node : { ...node, component: components.get(node.component) ?? node.component })
    for (let start = 0; start < data.pages.length; start += 16) {
      await ipc.createPages(
        place,
        project.id,
        data.pages.slice(start, start + 16).map((page) => ({ name: page.name, index: null, nodes: page.nodes.map(relink), placed: true })),
      )
    }
    for (const page of detail.pages) await ipc.deletePage(place, project.id, page.id)
    await loadProjects()
    await openProject(project.id)
  } catch (error) {
    reportError(error)
  }
}
