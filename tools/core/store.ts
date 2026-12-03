import { existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { dirAnchor, gitTopLevel, mainRoot, projectRoot, realPath, slug } from "./paths.ts";

export type ScopeInput = { cwd?: string; project?: string; global?: boolean };
export type ScalarValue = string | number | boolean | null;
export type ScalarMeta = Record<string, ScalarValue>;
type YamlValue = ScalarValue | YamlValue[] | { [key: string]: YamlValue };
type YamlMap = { [key: string]: YamlValue };

export type StoreSummary = {
  id: string;
  name: string;
  description: string;
  type: string;
  paths: string[];
  scope: string;
  file: string;
};
export type StoreRecord = StoreSummary & {
  body: string;
  metadata?: ScalarMeta;
};
export type StoreMatch = StoreRecord & {
  match: "path" | "wide";
  matchedPatterns: string[];
};
export type SearchMatchLine = {
  field: "id" | "name" | "description" | "paths" | "body";
  line?: number;
  text: string;
};
export type StoreSearchHit = StoreRecord & {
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
export type BucketInfo = {
  dir: string;
  index: string | null;
  scope: string;
  projectRoot: string;
  mainRoot: string;
  base: string;
};
export type ReadBucket = { dir: string; scope: string; base: string };
type Target = { input: string; abs: string; isDir: boolean; bucketDir: string; scope: string; base: string; rel: string };

export class StoreError extends Error {
  readonly code: number;
  constructor(message: string, code = 2) {
    super(message);
    this.code = code;
  }
}

export type StoreOptions = {
  root: string;
  label: string;
  plural?: string;
  indexFile?: string;
  types?: readonly string[];
  defaultType?: string;
  requireDescription?: boolean;
  globalBucket?: string;
  extraReadBuckets?: (opts: ScopeInput, primary: BucketInfo) => ReadBucket[];
  briefFirst?: (id: string, scope: string) => boolean;
  onSaved?: (bucketDir: string) => void;
};

const SEGMENT = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;
const FRONTMATTER = /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)([\s\S]*)$/;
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

function cleanRel(raw: string): string {
  const normalized = raw.trim().replaceAll("\\", "/").replace(/^\.\//, "").replace(/\/+$/, "");
  return normalized === "." ? "" : normalized;
}

function assertSingleLine(label: string, value: string): string {
  if (/[\r\n]/.test(value)) throw new StoreError(`${label} must be a single line without newlines`, 2);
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

export function createStore(options: StoreOptions) {
  const { root, label, indexFile, types, defaultType = "project", requireDescription = true, globalBucket, extraReadBuckets, briefFirst, onSaved } = options;
  const plural = options.plural ?? `${label}s`;
  const reserved = indexFile ? indexFile.replace(/\.md$/i, "").toUpperCase() : null;

  function normalizeId(raw: string): string {
    const trimmed = raw.trim().replaceAll("\\", "/").replace(/^\.\//, "").replace(/\.md$/i, "");
    if (!trimmed) throw new StoreError(`${label} id is required`, 2);
    if (trimmed.startsWith("/") || trimmed.startsWith("~")) throw new StoreError(`invalid ${label} id ${JSON.stringify(raw)}: must be relative`, 2);
    if (reserved && trimmed.toUpperCase() === reserved) throw new StoreError(`invalid ${label} id ${JSON.stringify(raw)}: ${reserved} is reserved`, 2);
    const parts = trimmed.split("/");
    for (const part of parts) {
      if (!part || part === "." || part === ".." || part.startsWith(".") || !SEGMENT.test(part)) {
        throw new StoreError(`invalid ${label} id ${JSON.stringify(raw)}: bad segment ${JSON.stringify(part)}`, 2);
      }
    }
    return parts.join("/");
  }

  function parseType(value: string): string {
    if (!types) return value;
    if (!types.includes(value)) throw new StoreError(`invalid type ${JSON.stringify(value)}; expected one of ${types.join(", ")}`, 2);
    return value;
  }

  function assertNoSymlinks(bucketDir: string, id: string): void {
    const parts = `${id}.md`.split("/");
    let current = resolve(bucketDir);
    for (const part of parts) {
      current = join(current, part);
      try {
        if (lstatSync(current).isSymbolicLink()) {
          throw new StoreError(`${label} path must not traverse a symlink: ${id}`, 2);
        }
      } catch (error) {
        if (error instanceof StoreError) throw error;
        if (typeof error === "object" && error !== null && "code" in error && (error as { code?: string }).code === "ENOENT") return;
        throw error;
      }
    }
  }

  function assertInside(bucketDir: string, id: string): string {
    const base = resolve(bucketDir);
    const full = resolve(base, `${id}.md`);
    if (!full.startsWith(`${base}${sep}`)) throw new StoreError(`${label} id escapes bucket: ${id}`, 2);
    assertNoSymlinks(base, id);
    const realBase = realPath(base);
    const realFull = realPath(full);
    if (!realFull.startsWith(`${realBase}${sep}`)) throw new StoreError(`${label} path escapes bucket via symlink: ${id}`, 2);
    return full;
  }

  function bucketInfo(opts: ScopeInput = {}): BucketInfo {
    if (opts.global && opts.project) throw new StoreError("cannot combine --global with --project", 2);
    if (opts.global) {
      return { dir: globalBucket ?? join(root, "_global"), index: indexFile ? join(globalBucket ?? join(root, "_global"), indexFile) : null, scope: "global", projectRoot: "", mainRoot: "", base: "" };
    }
    const target = opts.project ?? opts.cwd ?? process.cwd();
    const anchor = dirAnchor(target);
    const proj = projectRoot(anchor);
    const main = mainRoot(anchor);
    const dir = join(root, slug(main));
    return { dir, index: indexFile ? join(dir, indexFile) : null, scope: "project", projectRoot: proj, mainRoot: main, base: main };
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
    record: StoreRecord;
    extra: YamlMap;
    rawMeta?: YamlMap;
  };

  function parseFile(file: string, id: string, scope: string): ParsedFile {
    const raw = readFileSync(file, "utf8");
    const matched = raw.match(FRONTMATTER);
    if (!matched) {
      const body = raw.trim();
      return {
        record: { id, name: id, description: fallbackDescription(body), type: defaultType, paths: [], scope, file, body },
        extra: {},
      };
    }
    let parsed: YamlValue;
    try {
      parsed = toYamlValue(Bun.YAML.parse(matched[1]));
    } catch (error) {
      throw new StoreError(`corrupt frontmatter in ${file}: ${error instanceof Error ? error.message : String(error)}`, 1);
    }
    const fm: YamlMap = isYamlMap(parsed) ? parsed : {};
    const rawMeta = isYamlMap(fm.metadata) ? fm.metadata : undefined;
    const meta = toScalarMeta(rawMeta);
    const rawType = typeof fm.type === "string" ? fm.type : typeof rawMeta?.type === "string" ? rawMeta.type : defaultType;
    const type = types ? (types.includes(rawType) ? rawType : defaultType) : rawType;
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

  function serializeFile(record: StoreRecord, extra: YamlMap, rawMeta?: YamlMap): string {
    const fm: YamlMap = {
      name: record.name,
      description: record.description,
    };
    if (types) fm.type = record.type;
    if (record.paths.length > 0) fm.paths = record.paths;
    if (rawMeta && Object.keys(rawMeta).length > 0) {
      const nextMeta: YamlMap = { ...rawMeta };
      if (types && "type" in nextMeta) nextMeta.type = record.type;
      if ("modified" in nextMeta) nextMeta.modified = new Date().toISOString();
      fm.metadata = nextMeta;
    }
    for (const [k, v] of Object.entries(extra)) fm[k] = v;
    const yaml = Bun.YAML.stringify(fm, null, 2).trimEnd();
    const body = record.body.replace(/\s+$/, "");
    return `---\n${yaml}\n---\n\n${body}\n`;
  }

  function walkBucket(bucketDir: string, scope: string): StoreRecord[] {
    if (!existsSync(bucketDir)) return [];
    const realBase = realPath(bucketDir);
    const out: StoreRecord[] = [];
    const visit = (dir: string, prefix: string) => {
      for (const entry of readdirSync(dir, { withFileTypes: true })) {
        if (entry.name.startsWith(".") || entry.isSymbolicLink()) continue;
        const full = join(dir, entry.name);
        const realFull = realPath(full);
        if (!realFull.startsWith(`${realBase}${sep}`)) continue;
        if (entry.isDirectory()) {
          visit(full, prefix ? `${prefix}/${entry.name}` : entry.name);
        } else if (entry.isFile() && entry.name.endsWith(".md")) {
          if (!prefix && indexFile && entry.name.toLowerCase() === indexFile.toLowerCase()) continue;
          const stem = entry.name.slice(0, -3);
          const id = prefix ? `${prefix}/${stem}` : stem;
          try {
            out.push(parseFile(full, id, scope).record);
          } catch (error) {
            console.error(`mango-tools skipped corrupt file ${full}: ${error instanceof Error ? error.message : String(error)}`);
          }
        }
      }
    };
    visit(bucketDir, "");
    return out.sort((a, b) => a.id.localeCompare(b.id));
  }

  function toSummary(record: StoreRecord): StoreSummary {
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

  function escapeLinkLabel(text: string): string {
    return sanitizeIndexText(text).replace(/([\[\]])/g, "\\$1");
  }

  function renderIndex(records: readonly StoreRecord[]): string {
    const wide = records.filter((r) => r.paths.length === 0).sort((a, b) => a.id.localeCompare(b.id));
    const scoped = records.filter((r) => r.paths.length > 0).sort((a, b) => a.id.localeCompare(b.id));
    return [...wide, ...scoped]
      .map((r) => {
        const name = escapeLinkLabel(r.name);
        const desc = sanitizeIndexText(r.description);
        return r.paths.length > 0
          ? `- [${name}](${r.id}.md) \`${summarizePaths(r.paths)}\`: ${desc}`
          : `- [${name}](${r.id}.md): ${desc}`;
      })
      .join("\n") + "\n";
  }

  function writeIndex(bucketDir: string, scope: string, onWrite?: WriteHook): StoreSummary[] {
    if (!indexFile) return walkBucket(bucketDir, scope).map(toSummary);
    const index = join(bucketDir, indexFile);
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

  function readBucketsFor(opts: ScopeInput & { includeGlobal?: boolean } = {}): ReadBucket[] {
    const primary = bucketInfo(opts);
    const list: ReadBucket[] = [{ dir: primary.dir, scope: primary.scope, base: primary.scope === "global" ? "" : primary.base }];
    if (primary.scope !== "global") {
      if (globalBucket && opts.includeGlobal !== false) list.push({ dir: globalBucket, scope: "global", base: "" });
      for (const extra of extraReadBuckets?.(opts, primary) ?? []) list.push(extra);
    }
    return list;
  }

  function list(opts: ScopeInput & { type?: string; scoped?: boolean; includeGlobal?: boolean } = {}): StoreSummary[] {
    const wantedType = opts.type ? parseType(opts.type) : undefined;
    const all = readBucketsFor(opts).flatMap(({ dir, scope }) => walkBucket(dir, scope));
    return all
      .filter((r) => (wantedType ? r.type === wantedType : true))
      .filter((r) => (opts.scoped === undefined ? true : opts.scoped ? r.paths.length > 0 : r.paths.length === 0))
      .map(toSummary);
  }

  function get(rawId: string, opts: ScopeInput = {}): StoreRecord | null {
    const id = normalizeId(rawId);
    const primary = bucketInfo(opts);
    const primaryFile = assertInside(primary.dir, id);
    if (existsSync(primaryFile)) return parseFile(primaryFile, id, primary.scope).record;
    if (primary.scope !== "global") {
      for (const bucket of readBucketsFor({ ...opts, includeGlobal: opts.includeGlobal }).slice(1)) {
        const file = assertInside(bucket.dir, id);
        if (existsSync(file)) return parseFile(file, id, bucket.scope).record;
      }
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

  function resolveTarget(rawPath: string, opts: ScopeInput): Target {
    if (opts.global && opts.project) throw new StoreError("cannot combine --global with --project", 2);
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
      return { input: rawPath, abs, isDir, bucketDir: globalBucket ?? join(root, "_global"), scope: "global", base: "", rel: cleanRel(rawPath) };
    }
    if (opts.project) {
      const pAnchor = dirAnchor(opts.project);
      const pMain = mainRoot(pAnchor);
      const bucketDir = join(root, slug(pMain));
      const tAnchor = dirAnchor(abs);
      if (mainRoot(tAnchor) === pMain) {
        const tRoot = realPath(gitTopLevel(tAnchor) ?? tAnchor);
        const relRaw = relative(tRoot, abs);
        const rel = relRaw.startsWith("..") ? cleanRel(rawPath) : cleanRel(relRaw);
        return { input: rawPath, abs, isDir, bucketDir, scope: "project", base: pMain, rel };
      }
      return { input: rawPath, abs, isDir, bucketDir, scope: "project", base: pMain, rel: cleanRel(rawPath) };
    }
    const anchor = dirAnchor(abs);
    const gitRoot = gitTopLevel(anchor);
    if (gitRoot) {
      const main = mainRoot(anchor);
      const worktreeRoot = realPath(gitRoot);
      const relRaw = relative(worktreeRoot, abs);
      const rel = relRaw.startsWith("..") ? cleanRel(rawPath) : cleanRel(relRaw);
      return { input: rawPath, abs, isDir, bucketDir: join(root, slug(main)), scope: "project", base: main, rel };
    }
    if (abs === baseCwd || abs.startsWith(`${baseCwd}${sep}`)) {
      const relRaw = relative(baseCwd, abs);
      return { input: rawPath, abs, isDir, bucketDir: join(root, slug(baseCwd)), scope: "project", base: baseCwd, rel: cleanRel(relRaw) };
    }
    return { input: rawPath, abs, isDir, bucketDir: join(root, slug(anchor)), scope: "project", base: anchor, rel: cleanRel(rawPath) };
  }

  function forPaths(rawPaths: string[], opts: ScopeInput & { includeGlobal?: boolean } = {}): {
    targets: Array<{ input: string; rel: string; isDir: boolean; bucketDir: string }>;
    results: StoreMatch[];
  } {
    if (rawPaths.length === 0) throw new StoreError("at least one path is required", 2);
    const resolved = rawPaths.map((p) => resolveTarget(p, opts));
    const targets = resolved.map(({ input, rel, isDir, bucketDir }) => ({ input, rel, isDir, bucketDir }));
    const bucketDirs = [...new Set(resolved.map((t) => t.bucketDir))];
    const buckets: ReadBucket[] = bucketDirs.map((dir) => {
      const t = resolved.find((r) => r.bucketDir === dir)!;
      return { dir, scope: t.scope, base: t.scope === "global" ? "" : t.base };
    });
    const primary = bucketInfo(opts);
    if (primary.scope !== "global") {
      if (globalBucket && opts.includeGlobal !== false && !bucketDirs.includes(globalBucket)) {
        buckets.push({ dir: globalBucket, scope: "global", base: "" });
      }
      for (const extra of extraReadBuckets?.(opts, primary) ?? []) {
        if (!buckets.some((b) => b.dir === extra.dir)) buckets.push(extra);
      }
    }
    const relFor = (bucket: ReadBucket, t: Target): string => {
      if (bucket.scope === "project" && bucket.dir === t.bucketDir) return t.rel;
      if (!bucket.base) return cleanRel(t.input);
      const r = relative(bucket.base, t.abs);
      return r.startsWith("..") ? cleanRel(t.input) : cleanRel(r);
    };
    const pathHits: StoreMatch[] = [];
    const wideHits: StoreMatch[] = [];
    for (const bucket of buckets) {
      const applicable = bucket.scope === "project" && bucketDirs.includes(bucket.dir) ? resolved.filter((t) => t.bucketDir === bucket.dir) : resolved;
      for (const record of walkBucket(bucket.dir, bucket.scope)) {
        if (record.paths.length === 0) {
          wideHits.push({ ...record, match: "wide", matchedPatterns: [] });
          continue;
        }
        const matchedPatterns = record.paths.filter((pat) => applicable.some((t) => matchPattern(pat, relFor(bucket, t), t.isDir)));
        if (matchedPatterns.length > 0) pathHits.push({ ...record, match: "path", matchedPatterns });
      }
    }
    const order = (a: StoreMatch, b: StoreMatch) => (a.scope === b.scope ? a.id.localeCompare(b.id) : a.scope === "project" ? -1 : 1);
    return { targets, results: [...pathHits.sort(order), ...wideHits.sort(order)] };
  }

  function search(query: string, opts: ScopeInput & { type?: string; regex?: boolean; includeGlobal?: boolean } = {}): StoreSearchHit[] {
    if (!query.trim()) throw new StoreError("search query is required", 2);
    const wantedType = opts.type ? parseType(opts.type) : undefined;
    let matcher: (text: string) => boolean;
    if (opts.regex) {
      try {
        const re = new RegExp(query, "i");
        matcher = (text) => re.test(text);
      } catch (error) {
        throw new StoreError(`invalid regex ${JSON.stringify(query)}: ${error instanceof Error ? error.message : String(error)}`, 2);
      }
    } else {
      const needle = query.toLowerCase();
      matcher = (text) => text.toLowerCase().includes(needle);
    }
    const hits: StoreSearchHit[] = [];
    for (const { dir, scope } of readBucketsFor(opts)) {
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

  function set(input: SetInput): StoreRecord {
    const id = normalizeId(input.id);
    const info = bucketInfo(input);
    const file = assertInside(info.dir, id);
    const exists = existsSync(file);
    const existing = exists ? parseFile(file, id, info.scope) : null;
    const body = input.body !== undefined ? input.body.replace(/\s+$/, "") : existing?.record.body;
    if (!body || !body.trim()) throw new StoreError(`body is required when creating a ${label}`, 2);
    let descriptionRaw = input.description !== undefined ? input.description.trim() : existing?.record.description;
    if (!descriptionRaw && requireDescription) throw new StoreError(`description is required when creating a ${label}`, 2);
    descriptionRaw = descriptionRaw || fallbackDescription(body);
    const description = assertSingleLine("description", descriptionRaw);
    const type = input.type !== undefined ? parseType(input.type) : (existing?.record.type ?? defaultType);
    const nameRaw = input.name !== undefined && input.name.trim() ? input.name.trim() : (existing?.record.name ?? id);
    const name = assertSingleLine("name", nameRaw);
    const paths = input.clearPaths ? [] : input.paths !== undefined ? normalizePaths(input.paths) : (existing?.record.paths ?? []);
    const record: StoreRecord = {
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
    onSaved?.(info.dir);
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

  function remove(rawId: string, opts: ScopeInput & { onWrite?: WriteHook } = {}): { id: string; file: string } {
    const id = normalizeId(rawId);
    const info = bucketInfo(opts);
    const file = assertInside(info.dir, id);
    if (!existsSync(file)) throw new StoreError(`${label} not found: ${id}`, 1);
    const before = readFileSync(file, "utf8");
    opts.onWrite?.(file, before, null);
    rmSync(file);
    pruneEmptyDirs(dirname(file), info.dir);
    writeIndex(info.dir, info.scope, opts.onWrite);
    onSaved?.(info.dir);
    return { id, file };
  }

  function reindex(opts: ScopeInput & { onWrite?: WriteHook } = {}): StoreSummary[] {
    const info = bucketInfo(opts);
    const list = writeIndex(info.dir, info.scope, opts.onWrite);
    onSaved?.(info.dir);
    return list;
  }

  function badgeOf(item: { type: string; scope: string }): string {
    if (types) return item.scope === "global" ? `${item.type}, global` : item.type;
    return item.scope === "project" ? "" : item.scope;
  }

  function formatSummaryLine(item: StoreSummary): string {
    const badge = badgeOf(item);
    const pathsPart = item.paths.length > 0 ? ` \`${summarizePaths(item.paths)}\`` : "";
    return `${item.id}${badge ? ` [${badge}]` : ""}${pathsPart} ${item.description}`;
  }

  function formatRecord(item: StoreRecord): string {
    const badge = badgeOf(item);
    const lines = [badge ? `# ${item.id} [${badge}]` : `# ${item.id}`, `description: ${item.description}`];
    if (item.paths.length > 0) lines.push(`paths: ${item.paths.join(", ")}`);
    lines.push("", item.body);
    return lines.join("\n");
  }

  function briefOrder(records: StoreRecord[] | StoreSummary[]): StoreSummary[] {
    if (!briefFirst) return [...records];
    return [...records]
      .map((record, index) => ({ record, index }))
      .sort((a, b) => (briefFirst(b.record.id, b.record.scope) ? 1 : 0) - (briefFirst(a.record.id, a.record.scope) ? 1 : 0) || a.index - b.index)
      .map((entry) => entry.record);
  }

  function formatForOutput(results: StoreMatch[], opts: { full?: boolean; brief?: boolean } = {}): string {
    const pathHits = results.filter((r) => r.match === "path");
    const wideHits = results.filter((r) => r.match === "wide");
    const sections: string[] = [];
    if (pathHits.length > 0) {
      const content = opts.brief ? briefOrder(pathHits).map(formatSummaryLine).join("\n") : pathHits.map(formatRecord).join("\n\n---\n\n");
      sections.push(`## Path ${plural} (${pathHits.length})\n${content}`);
    }
    if (wideHits.length > 0) {
      const content = opts.full ? wideHits.map(formatRecord).join("\n\n---\n\n") : briefOrder(wideHits).map(formatSummaryLine).join("\n");
      sections.push(`## Project ${plural} (${wideHits.length})\n${content}`);
    }
    return sections.join("\n\n") || `(no ${plural})`;
  }

  function formatSearchHits(hits: StoreSearchHit[]): string {
    if (hits.length === 0) return "(no matches)";
    return hits
      .map((hit) => {
        const badge = badgeOf(hit);
        const lines = hit.matches.slice(0, 5).map((m) => (m.line ? `  L${m.line}: ${m.text}` : `  ${m.field}: ${m.text}`));
        return [`${hit.id}${badge ? ` [${badge}]` : ""}`, ...lines].join("\n");
      })
      .join("\n\n");
  }

  return {
    root,
    label,
    normalizeId,
    normalizePaths,
    parseType,
    bucketInfo,
    list,
    get,
    forPaths,
    search,
    set,
    remove,
    reindex,
    formatSummaryLine,
    formatRecord,
    formatForOutput,
    formatSearchHits,
  };
}

export type Store = ReturnType<typeof createStore>;

export function clipLines(text: string, max: number): string {
  if (text.length <= max) return text;
  const cut = text.slice(0, max);
  const nl = cut.lastIndexOf("\n");
  const head = nl > 0 ? cut.slice(0, nl) : cut;
  const omitted = text.slice(head.length).split("\n").filter(Boolean).length;
  return `${head}\n... ${omitted} more lines ...`;
}
