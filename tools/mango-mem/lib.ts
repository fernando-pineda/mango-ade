import { join } from "node:path";
import { MEMORY_ROOT, markMemorySaved } from "../core/paths.ts";
import {
  createStore,
  normalizePaths,
  StoreError,
  type ScopeInput,
  type SearchMatchLine,
  type SetInput,
  type StoreMatch,
  type StoreRecord,
  type StoreSearchHit,
  type StoreSummary,
  type WriteHook,
} from "../core/store.ts";

export type MemoryType = "user" | "feedback" | "project" | "reference";
export type MemoryScope = "project" | "global";
export type ScalarValue = string | number | boolean | null;
export type ScalarMeta = Record<string, ScalarValue>;

export type MemorySummary = StoreSummary;
export type MemoryRecord = StoreRecord;
export type MemoryMatch = StoreMatch;
export type MemorySearchHit = StoreSearchHit;
export type { ScopeInput, SearchMatchLine, SetInput, WriteHook };

export const MemError = StoreError;
export type MemError = StoreError;

export const GLOBAL_BUCKET = join(MEMORY_ROOT, "_global");
const MEMORY_TYPES: readonly MemoryType[] = ["user", "feedback", "project", "reference"];

const store = createStore({
  root: MEMORY_ROOT,
  label: "memory",
  plural: "memories",
  indexFile: "MEMORY.md",
  types: MEMORY_TYPES,
  defaultType: "project",
  requireDescription: true,
  globalBucket: GLOBAL_BUCKET,
  onSaved: markMemorySaved,
});

export function parseMemoryType(value: string): MemoryType {
  if (!(MEMORY_TYPES as readonly string[]).includes(value)) {
    throw new MemError(`invalid type ${JSON.stringify(value)}; expected one of ${MEMORY_TYPES.join(", ")}`, 2);
  }
  return value as MemoryType;
}

export const bucketInfo = store.bucketInfo;
export const listMemories = store.list;
export const getMemory = store.get;
export const memoriesFor = store.forPaths;
export const searchMemories = store.search;
export const setMemory = store.set;
export const removeMemory = store.remove;
export const reindexMemories = store.reindex;
export const formatSummaryLine = store.formatSummaryLine;
export const formatRecord = store.formatRecord;
export const formatForOutput = store.formatForOutput;
export const formatSearchHits = store.formatSearchHits;
export const normalizeId = store.normalizeId;
export { normalizePaths };
