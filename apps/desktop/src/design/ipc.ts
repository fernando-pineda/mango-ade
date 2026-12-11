import { Channel, invoke } from "@tauri-apps/api/core"
import * as v from "valibot"

import type { PlaceId } from "@/lib/ipc"

import { BREAKPOINTS, NODE_KINDS, type Asset, type DesignNode, type LibraryItem, type NodeOp, type PageSummary, type Project, type ProjectSettings, type Version } from "./types"

const rectSchema = v.object({ x: v.number(), y: v.number(), width: v.number(), height: v.number() })

const DEFAULT_SETTINGS: ProjectSettings = { breakpoint: "desktop", theme: "light", repo: null }

const settingsSchema = v.object({
  breakpoint: v.optional(v.picklist(BREAKPOINTS), "desktop"),
  theme: v.optional(v.picklist(["light", "dark"]), "light"),
  repo: v.optional(v.nullable(v.object({ url: v.string(), branch: v.string() })), null),
})

const projectSchema = v.pipe(
  v.object({
    id: v.number(),
    name: v.string(),
    description: v.string(),
    settings: v.string(),
    pageCount: v.number(),
    createdAtMs: v.number(),
    updatedAtMs: v.number(),
  }),
  v.transform((wire): Project => {
    const parsed = v.safeParse(v.pipe(v.string(), v.parseJson(), settingsSchema), wire.settings)
    return { ...wire, settings: parsed.success ? parsed.output : DEFAULT_SETTINGS }
  }),
)

const summarySchema = v.object({
  id: v.number(),
  name: v.string(),
  position: v.number(),
  revision: v.number(),
  nodeCount: v.number(),
  bounds: v.nullable(rectSchema),
  updatedAtMs: v.number(),
})

const nodeSchema = v.object({
  id: v.string(),
  parent: v.nullable(v.string()),
  name: v.string(),
  kind: v.picklist(NODE_KINDS),
  x: v.number(),
  y: v.number(),
  width: v.number(),
  height: v.number(),
  visible: v.boolean(),
  locked: v.boolean(),
  style: v.object({
    fill: v.nullable(v.string()),
    stroke: v.nullable(v.object({ color: v.string(), width: v.number() })),
    radius: v.number(),
    opacity: v.number(),
  }),
  frame: v.nullable(v.object({ breakpoint: v.picklist(BREAKPOINTS), clip: v.boolean() })),
  layout: v.nullable(
    v.object({
      direction: v.picklist(["row", "column"]),
      gap: v.number(),
      padding: v.tuple([v.number(), v.number(), v.number(), v.number()]),
      align: v.picklist(["start", "center", "end", "stretch"]),
      justify: v.picklist(["start", "center", "end", "space_between"]),
      wrap: v.boolean(),
    }),
  ),
  text: v.nullable(
    v.object({ content: v.string(), fontSize: v.number(), fontWeight: v.number(), lineHeight: v.number(), align: v.picklist(["left", "center", "right"]) }),
  ),
  code: v.nullable(v.object({ language: v.picklist(["html", "jsx"]), source: v.string() })),
  component: v.nullable(v.number()),
  asset: v.nullable(v.number()),
})

const nodesSchema = v.pipe(v.string(), v.parseJson(), v.array(nodeSchema))

export function isNode(value: unknown): value is DesignNode {
  return v.is(nodeSchema, value)
}

const pageSchema = v.object({ summary: summarySchema, nodes: nodesSchema })

const libraryItemSchema = v.object({ id: v.number(), name: v.string(), category: v.string(), nodes: nodesSchema, createdAtMs: v.number() })

const assetSchema = v.object({ id: v.number(), name: v.string(), mime: v.string(), size: v.number(), createdAtMs: v.number() })

const versionSchema = v.object({ id: v.number(), name: v.string(), auto: v.boolean(), pageCount: v.number(), nodeCount: v.number(), createdAtMs: v.number() })

export type LoadedPage = { summary: PageSummary; nodes: DesignNode[] }

export const designEventSchema = v.union([
  v.object({ project_changed: projectSchema }),
  v.object({ project_deleted: v.number() }),
  v.object({ page_changed: v.object({ project: v.number(), page: summarySchema }) }),
  v.object({ page_deleted: v.object({ project: v.number(), page: v.number() }) }),
  v.object({ pages_reordered: v.object({ project: v.number(), order: v.array(v.number()) }) }),
  v.object({ nodes_changed: v.object({ project: v.number(), page: summarySchema, origin: v.string(), ops: v.nullable(v.string()) }) }),
  v.object({ library_changed: v.number() }),
  v.object({ assets_changed: v.number() }),
  v.object({ versions_changed: v.number() }),
  v.object({ restored: v.number() }),
  v.literal("resync"),
])

export type DesignEvent = v.InferOutput<typeof designEventSchema>

const watchMessageSchema = v.union([v.object({ event: designEventSchema }), v.object({ closed: v.string() })])

export type WatchMessage = v.InferOutput<typeof watchMessageSchema>

type NewPage = { name: string; index: number | null; nodes: DesignNode[]; placed: boolean }

async function design(place: PlaceId, request: unknown): Promise<unknown> {
  return invoke("design_request", { place, request })
}

function field<T extends v.GenericSchema>(key: string, schema: T, response: unknown): v.InferOutput<T> {
  return v.parse(v.object({ [key]: schema }), response)[key]
}

export async function listProjects(place: PlaceId): Promise<Project[]> {
  return field("projects", v.array(projectSchema), await design(place, "list_projects"))
}

export async function getProject(place: PlaceId, project: number): Promise<{ project: Project; pages: PageSummary[] }> {
  return field("detail", v.object({ project: projectSchema, pages: v.array(summarySchema) }), await design(place, { get_project: project }))
}

export async function createProject(place: PlaceId, name: string): Promise<Project> {
  return field("project", projectSchema, await design(place, { create_project: { name, description: "" } }))
}

export async function updateProject(place: PlaceId, project: number, patch: { name?: string; settings?: ProjectSettings }): Promise<Project> {
  const wire = { name: patch.name ?? null, description: null, settings: patch.settings === undefined ? null : JSON.stringify(patch.settings) }
  return field("project", projectSchema, await design(place, { update_project: { project, patch: wire } }))
}

export async function deleteProject(place: PlaceId, project: number): Promise<void> {
  await design(place, { delete_project: project })
}

export async function getPages(place: PlaceId, project: number, pages: readonly number[]): Promise<LoadedPage[]> {
  return field("pages", v.array(pageSchema), await design(place, { get_pages: { project, pages } }))
}

export async function createPages(place: PlaceId, project: number, pages: readonly NewPage[]): Promise<PageSummary[]> {
  const wire = pages.map((page) => ({ ...page, nodes: JSON.stringify(page.nodes) }))
  return field("summaries", v.array(summarySchema), await design(place, { create_pages: { project, pages: wire } }))
}

export async function renamePage(place: PlaceId, project: number, page: number, name: string): Promise<PageSummary> {
  return field("summary", summarySchema, await design(place, { rename_page: { project, page, name } }))
}

export async function movePage(place: PlaceId, project: number, page: number, index: number): Promise<void> {
  await design(place, { move_page: { project, page, index } })
}

export async function deletePage(place: PlaceId, project: number, page: number): Promise<void> {
  await design(place, { delete_page: { project, page } })
}

export async function mutateNodes(place: PlaceId, project: number, page: number, origin: string, ops: readonly NodeOp[]): Promise<PageSummary> {
  const request = { mutate_nodes: { project, page, origin, expected_revision: null, ops: JSON.stringify(ops) } }
  return field("summary", summarySchema, await design(place, request))
}

export async function listLibrary(place: PlaceId, project: number): Promise<LibraryItem[]> {
  return field("library", v.array(libraryItemSchema), await design(place, { list_library: project }))
}

export async function saveLibraryItem(place: PlaceId, project: number, name: string, category: string, nodes: readonly DesignNode[]): Promise<LibraryItem> {
  const request = { save_library_item: { project, name, category, nodes: JSON.stringify(nodes) } }
  return field("library_item", libraryItemSchema, await design(place, request))
}

export async function deleteLibraryItem(place: PlaceId, project: number, item: number): Promise<void> {
  await design(place, { delete_library_item: { project, item } })
}

export async function listAssets(place: PlaceId, project: number): Promise<Asset[]> {
  return field("assets", v.array(assetSchema), await design(place, { list_assets: project }))
}

export async function addAsset(place: PlaceId, project: number, name: string, base64: string): Promise<Asset> {
  return field("asset", assetSchema, await design(place, { add_asset: { project, name, bytes: base64 } }))
}

export async function getAsset(place: PlaceId, project: number, asset: number): Promise<{ asset: Asset; bytes: string }> {
  return field("asset_data", v.object({ asset: assetSchema, bytes: v.string() }), await design(place, { get_asset: { project, asset } }))
}

export async function deleteAsset(place: PlaceId, project: number, asset: number): Promise<void> {
  await design(place, { delete_asset: { project, asset } })
}

export async function listVersions(place: PlaceId, project: number): Promise<Version[]> {
  return field("versions", v.array(versionSchema), await design(place, { list_versions: project }))
}

export async function createVersion(place: PlaceId, project: number, name: string): Promise<Version> {
  return field("version", versionSchema, await design(place, { create_version: { project, name } }))
}

export async function restoreVersion(place: PlaceId, project: number, version: number): Promise<Version> {
  return field("version", versionSchema, await design(place, { restore_version: { project, version } }))
}

export async function watchDesign(place: PlaceId, project: number | null, onMessage: (message: WatchMessage) => void): Promise<() => void> {
  const messages = new Channel((raw) => {
    const parsed = v.safeParse(watchMessageSchema, raw)
    onMessage(parsed.success ? parsed.output : { event: "resync" })
  })
  const id = v.parse(v.number(), await invoke("design_watch", { place, project, messages }))
  return () => {
    void invoke("design_unwatch", { id })
  }
}
