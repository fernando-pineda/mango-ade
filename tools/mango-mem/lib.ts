import { existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { MEMORY_ROOT, dirAnchor, gitTopLevel, mainRoot, markMemorySaved, projectRoot, realPath, slug } from "../core/paths.ts";

export type MemoryType = "user" | "feedback" | "project" | "reference";
export type MemoryScope = "project" | "global";
export type ScopeInput = { cwd?: string; project?: string; global?: boolean };
export type ScalarValue = string | number | boolean | null;
export type ScalarMeta = Record<string, ScalarValue>;
type YamlValue = ScalarValue | YamlValue[] | { [key: string]: YamlValue };
type YamlMap = { [key: string]: YamlValue };

export type MemorySummary = {
  id: string;
  name: string;
  description: string;
  type: MemoryType;
  paths: string[];
  scope: MemoryScope;
  file: string;
};
export type MemoryRecord = MemorySummary & {
  body: string;
  metadata?: ScalarMeta;
};
export type MemoryMatch = MemoryRecord & {
  match: "path" | "wide";
  matchedPatterns: string[];
};
export type SearchMatchLine = {
  field: "id" | "name" | "description" | "paths" | "body";
  line?: number;
  text: string;
};
export type MemorySearchHit = MemoryRecord & {
  matches: SearchMatchLine[];
};
export type WriteHook = (path: string, before: string | null, after: string | null) => void;
export type SetInput = ScopeInput & {
  id: string;
  body?: string;
  description?: string;
  type?: string;
  name?: string;
  paths?: string[];
  clearPaths?: boolean;
  onWrite?: WriteHook;
};

export class MemError extends Error {
  readonly code: number;
  constructor(message: string, code = 2) {
    super(message);
    this.code = code;
  }
}

export const GLOBAL_BUCKET = join(MEMORY_ROOT, "_global");
const MEMORY_TYPES: readonly MemoryType[] = ["user", "feedback", "project", "reference"];
const SEGMENT = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;
const FRONTMATTER = /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)([\s\S]*)$/;
const INDEX_FILE = "MEMORY.md";
const MAX_SUMMARY_PATHS = 2;
const MAX_PATHS_CHARS = 60;

function toYamlValue(value: ReturnType<typeof Bun.YAML.parse>): YamlValue {
  if (value === null || value === undefined) return null;
  if (typeof value === "string" || typeof value === "number" || typeof value === "boolean") return value;
  if (Array.isArray(value)) return value.map(toYamlValue);
  if (typeof value === "object") {
    const out: YamlMap = {};
    for (const [k, v] of Object.entries(value)) out[k] = toYamlValue(v);
    return out;
  }
  return String(value);
}

function isYamlMap(value: YamlValue | undefined): value is YamlMap {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isMemoryType(value: string): value is MemoryType {
  return (MEMORY_TYPES as readonly string[]).includes(value);
}

export function parseMemoryType(value: string): MemoryType {
  if (!isMemoryType(value)) throw new MemError(`invalid type ${JSON.stringify(value)}; expected one of ${MEMORY_TYPES.join(", ")}`, 2);
  return value;
}

function cleanRel(raw: string): string {
  const normalized = raw.trim().replaceAll("\\", "/").replace(/^\.\//, "").replace(/\/+$/, "");
  return normalized === "." ? "" : normalized;
}

function assertSingleLine(label: string, value: string): string {
  if (/[\r\n]/.test(value)) throw new MemError(`${label} must be a single line without newlines`, 2);
  return value;
}

export function normalizePaths(input: readonly string[] | undefined): string[] {
  if (!input) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of input) {
    const cleaned = cleanRel(raw);
    if (!cleaned || seen.has(cleaned)) continue;
    seen.add(cleaned);
    out.push(cleaned);
  }
  return out;
}

export function normalizeId(raw: string): string {
  const trimmed = raw.trim().replaceAll("\\", "/").replace(/^\.\//, "").replace(/\.md$/i, "");
  if (!trimmed) throw new MemError("memory id is required", 2);
  if (trimmed.startsWith("/") || trimmed.startsWith("~")) throw new MemError(`invalid memory id ${JSON.stringify(raw)}: must be relative`, 2);
  if (trimmed.toUpperCase() === "MEMORY") throw new MemError(`invalid memory id ${JSON.stringify(raw)}: MEMORY is reserved`, 2);
  const parts = trimmed.split("/");
  for (const part of parts) {
    if (!part || part === "." || part === ".." || part.startsWith(".") || !SEGMENT.test(part)) {
      throw new MemError(`invalid memory id ${JSON.stringify(raw)}: bad segment ${JSON.stringify(part)}`, 2);
    }
  }
  return parts.join("/");
}

function assertNoSymlinks(bucketDir: string, id: string): void {
  const parts = `${id}.md`.split("/");
  let current = resolve(bucketDir);
  for (const part of parts) {
    current = join(current, part);
    try {
      if (lstatSync(current).isSymbolicLink()) {
        throw new MemError(`memory path must not traverse a symlink: ${id}`, 2);
      }
    } catch (error) {
      if (error instanceof MemError) throw error;
      if (typeof error === "object" && error !== null && "code" in error && (error as { code?: string }).code === "ENOENT") return;
      throw error;
    }
  }
}

function assertInside(bucketDir: string, id: string): string {
  const base = resolve(bucketDir);
  const full = resolve(base, `${id}.md`);
  if (!full.startsWith(`${base}${sep}`)) throw new MemError(`memory id escapes bucket: ${id}`, 2);
  assertNoSymlinks(base, id);
  const realBase = realPath(base);
  const realFull = realPath(full);
  if (!realFull.startsWith(`${realBase}${sep}`)) throw new MemError(`memory path escapes bucket via symlink: ${id}`, 2);
  return full;
}

export function bucketInfo(opts: ScopeInput = {}): { dir: string; index: string; scope: MemoryScope; projectRoot: string; mainRoot: string } {
  if (opts.global && opts.project) throw new MemError("cannot combine --global with --project", 2);
  if (opts.global) return { dir: GLOBAL_BUCKET, index: join(GLOBAL_BUCKET, INDEX_FILE), scope: "global", projectRoot: "", mainRoot: "" };
  const target = opts.project ?? opts.cwd ?? process.cwd();
  const anchor = dirAnchor(target);
  const proj = projectRoot(anchor);
  const main = mainRoot(anchor);
  const dir = join(MEMORY_ROOT, slug(main));
  return { dir, index: join(dir, INDEX_FILE), scope: "project", projectRoot: proj, mainRoot: main };
}

function toScalarMeta(raw: YamlMap | undefined): ScalarMeta | undefined {
  if (!raw) return undefined;
  const out: ScalarMeta = {};
  for (const [k, v] of Object.entries(raw)) {
    if (typeof v === "string" || typeof v === "number" || typeof v === "boolean" || v === null) out[k] = v;
  }
  return Object.keys(out).length ? out : undefined;
}

function fallbackDescription(body: string): string {
  for (const line of body.split(/\r?\n/)) {
    const cleaned = line.replace(/^#+\s*/, "").replace(/^[-*]\s*/, "").trim();
    if (cleaned) return cleaned.length > 120 ? `${cleaned.slice(0, 117)}...` : cleaned;
  }
  return "";
}

type ParsedFile = {
  record: MemoryRecord;
  extra: YamlMap;
  rawMeta?: YamlMap;
};

function parseFile(file: string, id: string, scope: MemoryScope): ParsedFile {
  const raw = readFileSync(file, "utf8");
  const matched = raw.match(FRONTMATTER);
  if (!matched) {
    const body = raw.trim();
    return {
      record: { id, name: id, description: fallbackDescription(body), type: "project", paths: [], scope, file, body },
      extra: {},
    };
  }
  let parsed: YamlValue;
  try {
    parsed = toYamlValue(Bun.YAML.parse(matched[1]));
  } catch (error) {
    throw new MemError(`corrupt frontmatter in ${file}: ${error instanceof Error ? error.message : String(error)}`, 1);
  }
  const fm: YamlMap = isYamlMap(parsed) ? parsed : {};
  const rawMeta = isYamlMap(fm.metadata) ? fm.metadata : undefined;
  const meta = toScalarMeta(rawMeta);
  const rawType = typeof fm.type === "string" ? fm.type : typeof rawMeta?.type === "string" ? rawMeta.type : "project";
  const type: MemoryType = isMemoryType(rawType) ? rawType : "project";
  const name = typeof fm.name === "string" && fm.name.trim() ? fm.name.trim() : id;
  const body = matched[2].replace(/^\r?\n/, "").replace(/\s+$/, "");
  const description = typeof fm.description === "string" && fm.description.trim() ? fm.description.trim() : fallbackDescription(body);
  const rawPaths = Array.isArray(fm.paths)
    ? fm.paths.filter((item): item is string => typeof item === "string")
    : typeof fm.paths === "string"
      ? [fm.paths]
      : [];
  const paths = normalizePaths(rawPaths);
  const extra: YamlMap = {};
  for (const [k, v] of Object.entries(fm)) {
    if (k !== "name" && k !== "description" && k !== "type" && k !== "paths" && k !== "metadata") extra[k] = v;
  }
  return {
    record: { id, name, description, type, paths, scope, file, body, ...(meta ? { metadata: meta } : {}) },
    extra,
    rawMeta,
  };
}

function serializeFile(record: MemoryRecord, extra: YamlMap, rawMeta?: YamlMap): string {
  const fm: YamlMap = {
    name: record.name,
    description: record.description,
    type: record.type,
  };
  if (record.paths.length > 0) fm.paths = record.paths;
  if (rawMeta && Object.keys(rawMeta).length > 0) {
    const nextMeta: YamlMap = { ...rawMeta };
    if ("type" in nextMeta) nextMeta.type = record.type;
    if ("modified" in nextMeta) nextMeta.modified = new Date().toISOString();
    fm.metadata = nextMeta;
  }
  for (const [k, v] of Object.entries(extra)) fm[k] = v;
  const yaml = Bun.YAML.stringify(fm, null, 2).trimEnd();
  const body = record.body.replace(/\s+$/, "");
  return `---\n${yaml}\n---\n\n${body}\n`;
}

function walkBucket(bucketDir: string, scope: MemoryScope): MemoryRecord[] {
  if (!existsSync(bucketDir)) return [];
  const realBase = realPath(bucketDir);
  const out: MemoryRecord[] = [];
  const visit = (dir: string, prefix: string) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (entry.name.startsWith(".") || entry.isSymbolicLink()) continue;
      const full = join(dir, entry.name);
      const realFull = realPath(full);
      if (!realFull.startsWith(`${realBase}${sep}`)) continue;
      if (entry.isDirectory()) {
        visit(full, prefix ? `${prefix}/${entry.name}` : entry.name);
      } else if (entry.isFile() && entry.name.endsWith(".md")) {
        if (!prefix && entry.name.toLowerCase() === INDEX_FILE.toLowerCase()) continue;
        const stem = entry.name.slice(0, -3);
        const id = prefix ? `${prefix}/${stem}` : stem;
        try {
          out.push(parseFile(full, id, scope).record);
        } catch (error) {
          console.error(`mango-mem skipped corrupt file ${full}: ${error instanceof Error ? error.message : String(error)}`);
        }
      }
    }
  };
  visit(bucketDir, "");
  return out.sort((a, b) => a.id.localeCompare(b.id));
}

function toSummary(record: MemoryRecord): MemorySummary {
  return { id: record.id, name: record.name, description: record.description, type: record.type, paths: record.paths, scope: record.scope, file: record.file };
}

function summarizePaths(paths: readonly string[]): string {
  if (paths.length === 0) return "";
  const head = paths.slice(0, MAX_SUMMARY_PATHS).join(", ");
  const extra = paths.length > MAX_SUMMARY_PATHS ? ` (+${paths.length - MAX_SUMMARY_PATHS})` : "";
  const combined = `${head}${extra}`;
  return combined.length > MAX_PATHS_CHARS ? `${combined.slice(0, MAX_PATHS_CHARS - 3)}...` : combined;
}

function sanitizeIndexText(text: string): string {
  return text.replace(/[\r\n]+/g, " ").trim();
}

function escapeLinkLabel(label: string): string {
  return sanitizeIndexText(label).replace(/([\[\]])/g, "\\$1");
}

function renderIndex(records: readonly MemoryRecord[]): string {
  const wide = records.filter((r) => r.paths.length === 0).sort((a, b) => a.id.localeCompare(b.id));
  const scoped = records.filter((r) => r.paths.length > 0).sort((a, b) => a.id.localeCompare(b.id));
  return [...wide, ...scoped]
    .map((r) => {
      const label = escapeLinkLabel(r.name);
      const desc = sanitizeIndexText(r.description);
      return r.paths.length > 0
        ? `- [${label}](${r.id}.md) \`${summarizePaths(r.paths)}\`: ${desc}`
        : `- [${label}](${r.id}.md): ${desc}`;
    })
    .join("\n") + "\n";
}

function writeIndex(bucketDir: string, scope: MemoryScope, onWrite?: WriteHook): MemorySummary[] {
  const index = join(bucketDir, INDEX_FILE);
  const before = existsSync(index) ? readFileSync(index, "utf8") : null;
  const records = walkBucket(bucketDir, scope);
  if (records.length === 0) {
    if (before !== null) {
      onWrite?.(index, before, null);
      rmSync(index, { force: true });
    }
    return [];
  }
  const after = renderIndex(records);
  if (after !== before) {
    onWrite?.(index, before, after);
    mkdirSync(bucketDir, { recursive: true });
    writeFileSync(index, after);
  }
  return records.map(toSummary);
}

function bucketsForRead(opts: ScopeInput & { includeGlobal?: boolean } = {}): Array<{ dir: string; scope: MemoryScope }> {
  const primary = bucketInfo(opts);
  const list: Array<{ dir: string; scope: MemoryScope }> = [{ dir: primary.dir, scope: primary.scope }];
  if (!opts.global && opts.includeGlobal !== false) list.push({ dir: GLOBAL_BUCKET, scope: "global" });
  return list;
}

export function listMemories(opts: ScopeInput & { type?: string; scoped?: boolean; includeGlobal?: boolean } = {}): MemorySummary[] {
  const wantedType = opts.type ? parseMemoryType(opts.type) : undefined;
  const all = bucketsForRead(opts).flatMap(({ dir, scope }) => walkBucket(dir, scope));
  return all
    .filter((r) => (wantedType ? r.type === wantedType : true))
    .filter((r) => (opts.scoped === undefined ? true : opts.scoped ? r.paths.length > 0 : r.paths.length === 0))
    .map(toSummary);
}

export function getMemory(rawId: string, opts: ScopeInput = {}): MemoryRecord | null {
  const id = normalizeId(rawId);
  const primary = bucketInfo(opts);
  const primaryFile = assertInside(primary.dir, id);
  if (existsSync(primaryFile)) return parseFile(primaryFile, id, primary.scope).record;
  if (!opts.global && !opts.project) {
    const globalFile = assertInside(GLOBAL_BUCKET, id);
    if (existsSync(globalFile)) return parseFile(globalFile, id, "global").record;
  }
  return null;
}

function matchPattern(pattern: string, rel: string, isDir: boolean): boolean {
  const pat = cleanRel(pattern);
  if (!pat) return false;
  if (!rel) return isDir;
  if (new Bun.Glob(pat).match(rel)) return true;
  if (pat.endsWith("/**")) {
    const dirPat = pat.slice(0, -3);
    if (dirPat && new Bun.Glob(dirPat).match(rel)) return true;
  } else if (new Bun.Glob(`${pat}/**`).match(rel)) {
    return true;
  }
  if (isDir) {
    if (pat.startsWith("**/")) return true;
    const staticPrefix = pat.split(/[*?[{]/)[0].replace(/\/+$/, "");
    if (staticPrefix && (staticPrefix === rel || staticPrefix.startsWith(`${rel}/`))) return true;
  }
  return false;
}

function resolveTarget(rawPath: string, opts: ScopeInput): { input: string; rel: string; isDir: boolean; bucketDir: string; scope: MemoryScope } {
  if (opts.global && opts.project) throw new MemError("cannot combine --global with --project", 2);
  const baseCwd = realPath(opts.cwd ?? process.cwd());
  let abs: string;
  if (isAbsolute(rawPath)) {
    abs = realPath(rawPath);
  } else if (opts.project) {
    abs = realPath(resolve(opts.project, rawPath));
  } else {
    const fromCwd = realPath(resolve(baseCwd, rawPath));
    const cwdGitRoot = gitTopLevel(dirAnchor(baseCwd));
    if (cwdGitRoot && cwdGitRoot !== baseCwd && !existsSync(fromCwd) && existsSync(resolve(cwdGitRoot, rawPath))) {
      abs = realPath(resolve(cwdGitRoot, rawPath));
    } else {
      abs = fromCwd;
    }
  }
  const isDir = existsSync(abs) ? statSync(abs).isDirectory() : rawPath.endsWith("/") || rawPath.endsWith("\\") || !/\.[^/\\]+$/.test(rawPath);
  if (opts.global) {
    return { input: rawPath, rel: cleanRel(rawPath), isDir, bucketDir: GLOBAL_BUCKET, scope: "global" };
  }
  let worktreeRoot: string;
  let bucketDir: string;
  if (opts.project) {
    const anchor = dirAnchor(opts.project);
    worktreeRoot = realPath(projectRoot(anchor));
    bucketDir = join(MEMORY_ROOT, slug(mainRoot(anchor)));
  } else {
    const anchor = dirAnchor(abs);
    const gitRoot = gitTopLevel(anchor);
    if (gitRoot) {
      worktreeRoot = realPath(gitRoot);
      bucketDir = join(MEMORY_ROOT, slug(mainRoot(anchor)));
    } else if (abs === baseCwd || abs.startsWith(`${baseCwd}${sep}`)) {
      worktreeRoot = baseCwd;
      bucketDir = join(MEMORY_ROOT, slug(baseCwd));
    } else {
      worktreeRoot = realPath(anchor);
      bucketDir = join(MEMORY_ROOT, slug(anchor));
    }
  }
  const relRaw = relative(worktreeRoot, abs);
  const rel = relRaw.startsWith("..") ? cleanRel(rawPath) : cleanRel(relRaw);
  return { input: rawPath, rel, isDir, bucketDir, scope: "project" };
}

export function memoriesFor(rawPaths: string[], opts: ScopeInput & { includeGlobal?: boolean } = {}): {
  targets: Array<{ input: string; rel: string; isDir: boolean; bucketDir: string }>;
  results: MemoryMatch[];
} {
  if (rawPaths.length === 0) throw new MemError("at least one path is required", 2);
  const resolved = rawPaths.map((p) => resolveTarget(p, opts));
  const targets = resolved.map(({ input, rel, isDir, bucketDir }) => ({ input, rel, isDir, bucketDir }));
  const bucketDirs = [...new Set(resolved.map((t) => t.bucketDir))];
  const buckets: Array<{ dir: string; scope: MemoryScope }> = bucketDirs.map((dir) => ({ dir, scope: dir === GLOBAL_BUCKET ? "global" : "project" }));
  if (!opts.global && opts.includeGlobal !== false && !bucketDirs.includes(GLOBAL_BUCKET)) {
    buckets.push({ dir: GLOBAL_BUCKET, scope: "global" });
  }
  const pathHits: MemoryMatch[] = [];
  const wideHits: MemoryMatch[] = [];
  for (const { dir, scope } of buckets) {
    const applicable = scope === "global" ? resolved : resolved.filter((t) => t.bucketDir === dir);
    for (const record of walkBucket(dir, scope)) {
      if (record.paths.length === 0) {
        wideHits.push({ ...record, match: "wide", matchedPatterns: [] });
        continue;
      }
      const matchedPatterns = record.paths.filter((pat) => applicable.some((t) => matchPattern(pat, t.rel, t.isDir)));
      if (matchedPatterns.length > 0) pathHits.push({ ...record, match: "path", matchedPatterns });
    }
  }
  const order = (a: MemoryMatch, b: MemoryMatch) => (a.scope === b.scope ? a.id.localeCompare(b.id) : a.scope === "project" ? -1 : 1);
  return { targets, results: [...pathHits.sort(order), ...wideHits.sort(order)] };
}

export function searchMemories(query: string, opts: ScopeInput & { type?: string; regex?: boolean; includeGlobal?: boolean } = {}): MemorySearchHit[] {
  if (!query.trim()) throw new MemError("search query is required", 2);
  const wantedType = opts.type ? parseMemoryType(opts.type) : undefined;
  let matcher: (text: string) => boolean;
  if (opts.regex) {
    try {
      const re = new RegExp(query, "i");
      matcher = (text) => re.test(text);
    } catch (error) {
      throw new MemError(`invalid regex ${JSON.stringify(query)}: ${error instanceof Error ? error.message : String(error)}`, 2);
    }
  } else {
    const needle = query.toLowerCase();
    matcher = (text) => text.toLowerCase().includes(needle);
  }
  const hits: MemorySearchHit[] = [];
  for (const { dir, scope } of bucketsForRead(opts)) {
    for (const record of walkBucket(dir, scope)) {
      if (wantedType && record.type !== wantedType) continue;
      const matches: SearchMatchLine[] = [];
      if (matcher(record.id)) matches.push({ field: "id", text: record.id });
      if (matcher(record.name)) matches.push({ field: "name", text: record.name });
      if (matcher(record.description)) matches.push({ field: "description", text: record.description });
      for (const p of record.paths) if (matcher(p)) matches.push({ field: "paths", text: p });
      record.body.split(/\r?\n/).forEach((line, idx) => {
        if (matcher(line)) matches.push({ field: "body", line: idx + 1, text: line.trim() });
      });
      if (matches.length > 0) hits.push({ ...record, matches });
    }
  }
  return hits;
}

export function setMemory(input: SetInput): MemoryRecord {
  const id = normalizeId(input.id);
  const info = bucketInfo(input);
  const file = assertInside(info.dir, id);
  const exists = existsSync(file);
  const existing = exists ? parseFile(file, id, info.scope) : null;
  const body = input.body !== undefined ? input.body.replace(/\s+$/, "") : existing?.record.body;
  if (!body || !body.trim()) throw new MemError("body is required when creating a memory", 2);
  const descriptionRaw = input.description !== undefined ? input.description.trim() : existing?.record.description;
  if (!descriptionRaw) throw new MemError("description is required when creating a memory", 2);
  const description = assertSingleLine("description", descriptionRaw);
  const type = input.type !== undefined ? parseMemoryType(input.type) : (existing?.record.type ?? "project");
  const nameRaw = input.name !== undefined && input.name.trim() ? input.name.trim() : (existing?.record.name ?? id);
  const name = assertSingleLine("name", nameRaw);
  const paths = input.clearPaths ? [] : input.paths !== undefined ? normalizePaths(input.paths) : (existing?.record.paths ?? []);
  const record: MemoryRecord = {
    id,
    name,
    description,
    type,
    paths,
    scope: info.scope,
    file,
    body,
    ...(existing?.record.metadata ? { metadata: existing.record.metadata } : {}),
  };
  const before = exists ? readFileSync(file, "utf8") : null;
  const after = serializeFile(record, existing?.extra ?? {}, existing?.rawMeta);
  input.onWrite?.(file, before, after);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, after);
  writeIndex(info.dir, info.scope, input.onWrite);
  markMemorySaved(info.dir);
  return parseFile(file, id, info.scope).record;
}

function pruneEmptyDirs(dir: string, stopAt: string): void {
  const boundary = resolve(stopAt);
  let current = resolve(dir);
  while (current !== boundary && current.startsWith(`${boundary}${sep}`)) {
    if (!existsSync(current) || readdirSync(current).length > 0) break;
    rmSync(current, { recursive: true, force: true });
    current = dirname(current);
  }
}

export function removeMemory(rawId: string, opts: ScopeInput & { onWrite?: WriteHook } = {}): { id: string; file: string } {
  const id = normalizeId(rawId);
  const info = bucketInfo(opts);
  const file = assertInside(info.dir, id);
  if (!existsSync(file)) throw new MemError(`memory not found: ${id}`, 1);
  const before = readFileSync(file, "utf8");
  opts.onWrite?.(file, before, null);
  rmSync(file);
  pruneEmptyDirs(dirname(file), info.dir);
  writeIndex(info.dir, info.scope, opts.onWrite);
  markMemorySaved(info.dir);
  return { id, file };
}

export function reindexMemories(opts: ScopeInput & { onWrite?: WriteHook } = {}): MemorySummary[] {
  const info = bucketInfo(opts);
  const list = writeIndex(info.dir, info.scope, opts.onWrite);
  markMemorySaved(info.dir);
  return list;
}

export function formatSummaryLine(item: MemorySummary): string {
  const badge = item.scope === "global" ? `${item.type}, global` : item.type;
  const pathsPart = item.paths.length > 0 ? ` \`${summarizePaths(item.paths)}\`` : "";
  return `${item.id} [${badge}]${pathsPart} ${item.description}`;
}

export function formatRecord(item: MemoryRecord): string {
  const badge = item.scope === "global" ? `${item.type}, global` : item.type;
  const lines = [`# ${item.id} [${badge}]`, `description: ${item.description}`];
  if (item.paths.length > 0) lines.push(`paths: ${item.paths.join(", ")}`);
  lines.push("", item.body);
  return lines.join("\n");
}

export function formatForOutput(results: MemoryMatch[], opts: { full?: boolean; brief?: boolean } = {}): string {
  const pathHits = results.filter((r) => r.match === "path");
  const wideHits = results.filter((r) => r.match === "wide");
  const sections: string[] = [];
  if (pathHits.length > 0) {
    const content = opts.brief ? pathHits.map(formatSummaryLine).join("\n") : pathHits.map(formatRecord).join("\n\n---\n\n");
    sections.push(`## Path memories (${pathHits.length})\n${content}`);
  }
  if (wideHits.length > 0) {
    const content = opts.full ? wideHits.map(formatRecord).join("\n\n---\n\n") : wideHits.map(formatSummaryLine).join("\n");
    sections.push(`## Project memories (${wideHits.length})\n${content}`);
  }
  return sections.join("\n\n") || "(no memories)";
}

export function formatSearchHits(hits: MemorySearchHit[]): string {
  if (hits.length === 0) return "(no matches)";
  return hits
    .map((hit) => {
      const badge = hit.scope === "global" ? `${hit.type}, global` : hit.type;
      const lines = hit.matches.slice(0, 5).map((m) => (m.line ? `  L${m.line}: ${m.text}` : `  ${m.field}: ${m.text}`));
      return [`${hit.id} [${badge}]`, ...lines].join("\n");
    })
    .join("\n\n");
}
