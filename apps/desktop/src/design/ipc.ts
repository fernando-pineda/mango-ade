import { Channel, invoke } from "@tauri-apps/api/core"
import * as v from "valibot"

import type { PlaceId } from "@/lib/ipc"

import { applyTokenPatch, DEFAULT_TOKENS, type TokenPatch } from "./tokens"
import {
  BINDABLE,
  BLEND_MODES,
  BREAKPOINTS,
  EASINGS,
  FONT_UNITS,
  LINE_HEIGHT_UNITS,
  MOTION_PRESETS,
  MOTION_TRIGGERS,
  NODE_KINDS,
  SHADER_PRESETS,
  type Asset,
  type DesignNode,
  type DesignTokens,
  type LibraryItem,
  type NodeOp,
  type PageSummary,
  type Project,
  type ProjectSettings,
  type RepoFile,
  type RepoStatus,
  type Version,
} from "./types"

const rectSchema = v.object({ x: v.number(), y: v.number(), width: v.number(), height: v.number() })

const DEFAULT_SETTINGS: ProjectSettings = { breakpoint: "desktop", theme: "light", repo: null, tokens: DEFAULT_TOKENS, designSystem: null, skills: { enabled: [], custom: [] } }

function entries<T extends v.GenericSchema>(schema: T) {
  return v.pipe(
    v.record(v.string(), v.unknown()),
    v.transform((record) => Object.fromEntries(Object.entries(record).filter(([, value]) => v.is(schema, value))) as Record<string, v.InferOutput<T>>),
  )
}

const typographyTokenSchema = v.object({ family: v.string(), size: v.number(), weight: v.optional(v.number(), 400), lineHeight: v.optional(v.number(), 1.4) })

const tokensSchema = v.pipe(
  v.object({
    colors: v.optional(entries(v.string()), DEFAULT_TOKENS.colors),
    spacing: v.optional(entries(v.number()), DEFAULT_TOKENS.spacing),
    radii: v.optional(entries(v.number()), DEFAULT_TOKENS.radii),
    typography: v.optional(entries(typographyTokenSchema), DEFAULT_TOKENS.typography),
    shadows: v.optional(entries(v.string()), DEFAULT_TOKENS.shadows),
  }),
  v.transform((tokens): DesignTokens => tokens),
)

const settingsSchema = v.object({
  breakpoint: v.optional(v.picklist(BREAKPOINTS), "desktop"),
  theme: v.optional(v.picklist(["light", "dark"]), "light"),
  repo: v.optional(v.nullable(v.object({ url: v.string(), branch: v.string() })), null),
  tokens: v.optional(tokensSchema, DEFAULT_TOKENS),
  designSystem: v.optional(v.nullable(v.string()), null),
  skills: v.optional(
    v.object({
      enabled: v.optional(v.array(v.string()), []),
      custom: v.optional(v.array(v.object({ id: v.string(), name: v.string(), body: v.string() })), []),
    }),
    { enabled: [], custom: [] },
  ),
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
    return { ...wire, settings: parsed.success ? parsed.output : DEFAULT_SETTINGS, settingsRaw: wire.settings }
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

const pairSchema = v.optional(v.nullable(v.tuple([v.number(), v.number()])))
const pointSchema = v.object({ x: v.number(), y: v.number() })

const shaderSchema = v.object({
  enabled: v.boolean(),
  preset: v.picklist(SHADER_PRESETS),
  refract: v.number(),
  depth: v.number(),
  chroma: v.number(),
  frost: v.number(),
  tint: v.string(),
  opacity: v.number(),
  speed: v.number(),
  fragmentSource: v.optional(v.nullable(v.string())),
  uniforms: v.optional(v.nullable(v.record(v.string(), v.nullable(v.number())))),
})

const vectorSchema = v.object({
  viewBox: v.object({ width: v.number(), height: v.number() }),
  paths: v.array(
    v.object({
      id: v.string(),
      closed: v.boolean(),
      points: v.array(
        v.object({
          x: v.number(),
          y: v.number(),
          inHandle: v.optional(v.nullable(pointSchema)),
          outHandle: v.optional(v.nullable(pointSchema)),
          pointType: v.picklist(["corner", "smooth", "symmetric"]),
        }),
      ),
    }),
  ),
  fillRule: v.picklist(["nonzero", "evenodd"]),
  strokeLinecap: v.picklist(["butt", "round", "square"]),
  strokeLinejoin: v.picklist(["miter", "round", "bevel"]),
  strokeDasharray: v.optional(v.nullable(v.string())),
  strokeDashoffset: v.optional(v.nullable(v.number())),
})

const motionSchema = v.object({
  name: v.string(),
  preset: v.picklist(MOTION_PRESETS),
  trigger: v.picklist(MOTION_TRIGGERS),
  durationMs: v.number(),
  delayMs: v.number(),
  iterations: v.number(),
  direction: v.picklist(["normal", "reverse", "alternate"]),
  easing: v.picklist(EASINGS),
  overshoot: v.number(),
  cubicBezier: v.optional(v.nullable(v.tuple([v.number(), v.number(), v.number(), v.number()]))),
  opacity: pairSchema,
  scale: pairSchema,
  translateX: pairSchema,
  translateY: pairSchema,
  rotate: pairSchema,
  svgDraw: pairSchema,
  blur: pairSchema,
})

const shadowSchema = v.object({ x: v.number(), y: v.number(), blur: v.number(), spread: v.number(), color: v.string(), inset: v.boolean() })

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
    stroke: v.nullable(v.object({ color: v.string(), width: v.number(), style: v.optional(v.nullable(v.picklist(["solid", "dashed", "dotted"]))) })),
    radius: v.number(),
    opacity: v.number(),
    corners: v.optional(v.nullable(v.tuple([v.number(), v.number(), v.number(), v.number()]))),
    shadows: v.optional(v.nullable(v.array(shadowSchema))),
    blur: v.optional(v.nullable(v.number())),
    backdropBlur: v.optional(v.nullable(v.number())),
    blendMode: v.optional(v.nullable(v.picklist(BLEND_MODES))),
  }),
  frame: v.nullable(v.object({ breakpoint: v.picklist(BREAKPOINTS), clip: v.boolean() })),
  layout: v.nullable(
    v.object({
      mode: v.optional(v.nullable(v.picklist(["flex", "grid", "masonry"]))),
      direction: v.picklist(["row", "column"]),
      gap: v.number(),
      padding: v.tuple([v.number(), v.number(), v.number(), v.number()]),
      align: v.picklist(["start", "center", "end", "stretch"]),
      justify: v.picklist(["start", "center", "end", "space_between"]),
      wrap: v.boolean(),
      rowGap: v.optional(v.nullable(v.number())),
      columnGap: v.optional(v.nullable(v.number())),
      columns: v.optional(v.nullable(v.string())),
      rows: v.optional(v.nullable(v.string())),
      autoFlow: v.optional(v.nullable(v.picklist(["row", "column", "dense"]))),
    }),
  ),
  text: v.nullable(
    v.object({
      content: v.string(),
      fontSize: v.number(),
      fontWeight: v.number(),
      lineHeight: v.number(),
      align: v.picklist(["left", "center", "right", "justify"]),
      fontSizeUnit: v.optional(v.nullable(v.picklist(FONT_UNITS))),
      lineHeightUnit: v.optional(v.nullable(v.picklist(LINE_HEIGHT_UNITS))),
      letterSpacing: v.optional(v.nullable(v.number())),
      letterSpacingUnit: v.optional(v.nullable(v.picklist(FONT_UNITS))),
      fontFamily: v.optional(v.nullable(v.string())),
      transform: v.optional(v.nullable(v.picklist(["none", "uppercase", "lowercase", "capitalize"]))),
      decoration: v.optional(v.nullable(v.picklist(["none", "underline", "line-through"]))),
    }),
  ),
  code: v.nullable(v.object({ language: v.picklist(["html", "jsx"]), source: v.string() })),
  component: v.nullable(v.number()),
  asset: v.nullable(v.number()),
  gridItem: v.optional(v.nullable(v.object({ colSpan: v.number(), rowSpan: v.number() }))),
  bindings: v.optional(v.nullable(v.record(v.picklist(BINDABLE), v.nullable(v.string())))),
  shader: v.optional(v.nullable(shaderSchema)),
  vector: v.optional(v.nullable(vectorSchema)),
  motion: v.optional(v.nullable(motionSchema)),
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
  v.object({ repo_changed: v.number() }),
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

function mergedSettings(current: Project, patch: Partial<Omit<ProjectSettings, "tokens">>, tokens: TokenPatch): string {
  const parsed: unknown = JSON.parse(current.settingsRaw)
  const base = typeof parsed === "object" && parsed !== null && !Array.isArray(parsed) ? parsed : {}
  return JSON.stringify({ ...base, ...patch, tokens: applyTokenPatch(current.settings.tokens, tokens) })
}

export async function updateProject(place: PlaceId, project: number, patch: { name?: string; settings?: Partial<Omit<ProjectSettings, "tokens">>; tokens?: TokenPatch }): Promise<Project> {
  const settings = patch.settings === undefined && patch.tokens === undefined ? null : mergedSettings((await getProject(place, project)).project, patch.settings ?? {}, patch.tokens ?? {})
  const wire = { name: patch.name ?? null, description: null, settings }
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

const repoStatusSchema = v.object({
  path: v.string(),
  dir: v.string(),
  branch: v.string(),
  branches: v.array(v.string()),
  remoteBranches: v.array(v.string()),
  remote: v.nullable(v.string()),
  upstream: v.boolean(),
  ahead: v.number(),
  added: v.number(),
  deleted: v.number(),
  changes: v.array(v.object({ path: v.string(), status: v.string(), added: v.number(), deleted: v.number() })),
})

const repoSchema = v.nullable(repoStatusSchema)
const repoFileSchema = v.object({ path: v.string(), text: v.string() })

export async function getRepo(place: PlaceId, project: number): Promise<RepoStatus | null> {
  return field("repo", repoSchema, await design(place, { get_repo: project }))
}

export async function linkRepo(place: PlaceId, project: number, path: string, dir: string): Promise<RepoStatus | null> {
  return field("repo", repoSchema, await design(place, { link_repo: { project, path, dir } }))
}

export async function unlinkRepo(place: PlaceId, project: number): Promise<void> {
  await design(place, { unlink_repo: project })
}

export async function listRepoFiles(place: PlaceId, project: number): Promise<string[]> {
  return field("repo_files", v.array(v.string()), await design(place, { list_repo_files: project }))
}

export async function readRepoFile(place: PlaceId, project: number, path: string): Promise<RepoFile> {
  return field("repo_file", repoFileSchema, await design(place, { read_repo_file: { project, path } }))
}

export async function writeRepoFiles(place: PlaceId, project: number, files: readonly RepoFile[]): Promise<RepoStatus | null> {
  return field("repo", repoSchema, await design(place, { write_repo_files: { project, files } }))
}

export async function switchBranch(place: PlaceId, project: number, branch: string, create: boolean): Promise<RepoStatus | null> {
  return field("repo", repoSchema, await design(place, { switch_branch: { project, branch, create } }))
}

export async function commitRepo(place: PlaceId, project: number, message: string): Promise<RepoStatus | null> {
  return field("repo", repoSchema, await design(place, { commit_repo: { project, message } }))
}

export async function pushRepo(place: PlaceId, project: number): Promise<RepoStatus | null> {
  return field("repo", repoSchema, await design(place, { push_repo: project }))
}

export async function createPullRequest(place: PlaceId, project: number, title: string, body: string, base: string): Promise<string> {
  return field("pull_request", v.string(), await design(place, { create_pull_request: { project, title, body, base } }))
}

export async function fetchFigmaFile(file: string, nodes: string | null, token: string): Promise<unknown> {
  return JSON.parse(v.parse(v.string(), await invoke("design_figma_fetch", { file, nodes, token }))) as unknown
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
