import type { PlaceId } from "@/lib/ipc"
import { createStore } from "@/lib/store"
import { schemeStore } from "@/state/theme"

import * as ipc from "./ipc"
import { allNodes, branchOf } from "./view"
import type { DesignComment, DesignEvent, Journey, JourneySummary, Mode, Theme } from "./types"

export type Draft = { kind: "pin"; nodeId: string; xPct: number; yPct: number } | { kind: "bulk"; nodeIds: string[] }

export type DesignState = {
  place: PlaceId | null
  journeys: JourneySummary[] | null
  journey: Journey | null
  comments: DesignComment[]
  mode: Mode
  theme: Theme | null
  selection: readonly string[]
  expanded: readonly string[]
  draft: Draft | null
  thread: number | null
  drawer: boolean
  showResolved: boolean
  detail: string | null
  palette: boolean
  minimap: boolean
  error: string | null
  notice: string | null
  busy: boolean
}

const INITIAL: DesignState = {
  place: null,
  journeys: null,
  journey: null,
  comments: [],
  mode: "comment",
  theme: null,
  selection: [],
  expanded: [],
  draft: null,
  thread: null,
  drawer: false,
  showResolved: false,
  detail: null,
  palette: false,
  minimap: true,
  error: null,
  notice: null,
  busy: false,
}

export const designStore = createStore<DesignState>(INITIAL)

export function useTheme(): Theme {
  const scheme = schemeStore.use((value) => value)
  return designStore.use((state) => state.theme) ?? scheme
}

export function update(change: (state: DesignState) => Partial<DesignState>) {
  const state = designStore.get()
  designStore.set({ ...state, ...change(state) })
}

export function reportError(error: unknown) {
  update(() => ({ error: error instanceof Error ? error.message : String(error), busy: false }))
}

export function notify(notice: string | null) {
  update(() => ({ notice }))
}

export function clearError() {
  update(() => ({ error: null }))
}

export function setPlace(place: PlaceId | null) {
  if (designStore.get().place === place) return
  designStore.set({ ...INITIAL, place, theme: designStore.get().theme, minimap: designStore.get().minimap })
  if (place !== null) void loadJourneys()
}

let opening = 0
let openingId: number | null = null

function missingJourneyMessage(id: number): string {
  return `no journey ${String(id)}`
}

function isMissingJourney(id: number, error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error)
  return message === missingJourneyMessage(id)
}

function clearActive(): Partial<DesignState> {
  return { journey: null, comments: [], selection: [], expanded: [], draft: null, thread: null, drawer: false, detail: null, palette: false }
}

export async function loadJourneys() {
  const place = designStore.get().place
  if (place === null) return
  try {
    const journeys = await ipc.listJourneys(place)
    if (designStore.get().place !== place) return
    const active = designStore.get().journey
    if (active === null || journeys.some((item) => item.id === active.id)) {
      update(() => ({ journeys }))
      return
    }
    if (openingId === active.id) opening += 1
    update((current) => ({ journeys, ...clearActive(), error: current.error === missingJourneyMessage(active.id) ? null : current.error }))
  } catch (error) {
    reportError(error)
  }
}

export async function resync() {
  const place = designStore.get().place
  if (place === null) return
  const ticket = opening
  const id = designStore.get().journey?.id ?? null
  await loadJourneys()
  const state = designStore.get()
  const active = state.journey
  if (opening !== ticket || state.place !== place || active?.id !== id || state.journeys?.some((item) => item.id === id) !== true) return
  await openJourney(id)
}

function mergeComments(local: readonly DesignComment[], fetched: readonly DesignComment[], since: number): DesignComment[] {
  const merged = fetched.map((comment) => {
    const mine = local.find((item) => item.id === comment.id)
    return mine !== undefined && mine.updatedAtMs > comment.updatedAtMs ? mine : comment
  })
  return [...merged, ...local.filter((item) => item.createdAtMs >= since && !fetched.some((comment) => comment.id === item.id))]
}

function keepFrames(state: DesignState, journey: Journey): Partial<DesignState> {
  const ids = new Set(allNodes(journey).map((node) => node.id))
  const draft = state.draft === null ? null : state.draft.kind === "pin" ? (ids.has(state.draft.nodeId) ? state.draft : null) : { ...state.draft, nodeIds: state.draft.nodeIds.filter((id) => ids.has(id)) }
  return {
    expanded: state.expanded.filter((branch) => journey.branches.some((item) => item.id === branch)),
    selection: state.selection.filter((id) => ids.has(id)),
    draft: draft?.kind === "bulk" && draft.nodeIds.length === 0 ? null : draft,
    detail: state.detail !== null && ids.has(state.detail) ? state.detail : null,
  }
}

export async function openJourney(id: number) {
  const place = designStore.get().place
  if (place === null) return
  opening += 1
  openingId = id
  const ticket = opening
  const since = Date.now()
  try {
    const [journey, comments] = await Promise.all([ipc.getJourney(place, id), ipc.listComments(place, id)])
    if (ticket !== opening || designStore.get().place !== place) return
    update((state) =>
      state.journey?.id === id
        ? { journey, comments: mergeComments(state.comments, comments, since), ...keepFrames(state, journey) }
        : { journey, comments, selection: [], expanded: [], draft: null, thread: null, detail: null },
    )
  } catch (error) {
    if (ticket !== opening || designStore.get().place !== place) return
    if (isMissingJourney(id, error)) dropJourney(id)
    else reportError(error)
  }
}

export async function removeJourney(id: number) {
  const place = designStore.get().place
  if (place === null) return
  try {
    await ipc.deleteJourney(place, id)
    if (designStore.get().place !== place) return
    dropJourney(id)
  } catch (error) {
    if (designStore.get().place !== place) return
    if (isMissingJourney(id, error)) dropJourney(id)
    else reportError(error)
  }
}

function dropJourney(id: number) {
  if (openingId === id) opening += 1
  update((state) => ({
    journeys: state.journeys?.filter((item) => item.id !== id) ?? null,
    ...(state.journey?.id === id ? { ...clearActive(), error: state.error === missingJourneyMessage(id) ? null : state.error } : {}),
  }))
}

function upsertSummary(list: JourneySummary[] | null, summary: JourneySummary): JourneySummary[] {
  const rest = (list ?? []).filter((item) => item.id !== summary.id)
  return [summary, ...rest].sort((a, b) => b.updatedAtMs - a.updatedAtMs || b.id - a.id)
}

function upsertComment(list: readonly DesignComment[], comment: DesignComment): DesignComment[] {
  const found = list.some((item) => item.id === comment.id)
  return found ? list.map((item) => (item.id === comment.id ? comment : item)) : [...list, comment]
}

export function applyComment(comment: DesignComment) {
  update((state) => (state.journey?.id === comment.journeyId ? { comments: upsertComment(state.comments, comment) } : {}))
}

export function handleEvent(event: DesignEvent) {
  const state = designStore.get()
  if (event === "resync") {
    void resync()
    return
  }
  if ("journey_created" in event) update((current) => ({ journeys: upsertSummary(current.journeys, event.journey_created) }))
  else if ("journey_updated" in event) {
    const summary = event.journey_updated
    update((current) => ({ journeys: upsertSummary(current.journeys, summary) }))
    if (state.journey?.id === summary.id && state.journey.updatedAtMs !== summary.updatedAtMs) void openJourney(summary.id)
  } else if ("journey_deleted" in event) dropJourney(event.journey_deleted)
  else if ("comment_added" in event) applyComment(event.comment_added)
  else if ("comment_updated" in event) applyComment(event.comment_updated)
  else if ("comment_resolved" in event) applyComment(event.comment_resolved)
  else {
    const { journey, comment } = event.comment_deleted
    update((current) => (current.journey?.id === journey ? { comments: current.comments.filter((item) => item.id !== comment), thread: current.thread === comment ? null : current.thread } : {}))
  }
}

export function setMode(mode: Mode) {
  update((state) => ({ mode, draft: state.draft?.kind === "pin" ? null : state.draft }))
}

export function setTheme(theme: Theme) {
  update(() => ({ theme }))
}

export function selectFrame(id: string, additive: boolean) {
  update((state) => {
    if (!additive) return { selection: [id], draft: null }
    const has = state.selection.includes(id)
    return { selection: has ? state.selection.filter((item) => item !== id) : [...state.selection, id], draft: null }
  })
}

export function selectFrames(ids: readonly string[], additive: boolean) {
  update((state) => ({ selection: additive ? [...new Set([...state.selection, ...ids])] : [...ids], draft: null }))
}

export function clearSelection() {
  update(() => ({ selection: [], draft: null }))
}

export function startPin(nodeId: string, xPct: number, yPct: number) {
  update(() => ({ draft: { kind: "pin", nodeId, xPct: round(xPct), yPct: round(yPct) }, thread: null }))
}

export function startBulk() {
  update((state) => (state.selection.length === 0 ? {} : { draft: { kind: "bulk", nodeIds: [...state.selection] }, thread: null }))
}

export function cancelDraft() {
  update(() => ({ draft: null }))
}

export function openThread(comment: number | null) {
  update(() => ({ thread: comment, draft: null }))
}

export function toggleDrawer(open?: boolean) {
  update((state) => ({ drawer: open ?? !state.drawer }))
}

export function setDetail(node: string | null) {
  update(() => ({ detail: node, draft: null, palette: false }))
}

export function togglePalette(open?: boolean) {
  update((state) => ({ palette: open ?? !state.palette }))
}

export function toggleMinimap() {
  update((state) => ({ minimap: !state.minimap }))
}

export function toggleResolved() {
  update((state) => ({ showResolved: !state.showResolved }))
}

export function setBranch(branch: string, open: boolean) {
  update((state) => ({ expanded: open ? [...new Set([...state.expanded, branch])] : state.expanded.filter((item) => item !== branch) }))
}

export function revealNode(id: string) {
  const journey = designStore.get().journey
  const branch = journey === null ? undefined : branchOf(journey, id)
  if (branch !== undefined) setBranch(branch.id, true)
}

export function frameTitle(journey: Journey, id: string): string {
  return allNodes(journey).find((node) => node.id === id)?.title ?? id
}

function round(value: number): number {
  return Math.round(Math.min(100, Math.max(0, value)) * 10) / 10
}
