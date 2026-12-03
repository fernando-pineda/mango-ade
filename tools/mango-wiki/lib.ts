import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, sep } from "node:path";
import { dirAnchor, gitTopLevel, markMemorySaved, realPath, slug, WIKI_ROOT } from "../core/paths.ts";
import {
  createStore,
  StoreError,
  type ReadBucket,
  type ScopeInput,
  type SetInput,
  type StoreMatch,
  type StoreRecord,
  type StoreSearchHit,
  type StoreSummary,
  type WriteHook,
} from "../core/store.ts";

export type { ScopeInput, SetInput, WriteHook };
export type WikiSummary = StoreSummary;
export type WikiRecord = StoreRecord;
export type WikiMatch = StoreMatch;
export type WikiSearchHit = StoreSearchHit;
export const WikiError = StoreError;
export type WikiError = StoreError;

// Buckets of non-git ancestor folders between the project's main repo and $HOME
// (legacy umbrella wikis such as the home-dir bucket or a plain parent folder),
// nearest first. Git-repo ancestors are skipped: their bucket belongs to that repo.
function ancestorBuckets(main: string, root: string): ReadBucket[] {
  const home = realPath(process.env.HOME || homedir());
  const out: ReadBucket[] = [];
  let current = realPath(dirname(main));
  while (current === home || current.startsWith(`${home}${sep}`)) {
    if (gitTopLevel(current) === null) {
      const dir = join(root, slug(current));
      if (existsSync(dir)) out.push({ dir, scope: "ancestor", base: current });
    }
    if (current === home) break;
    current = dirname(current);
  }
  return out;
}

const store = createStore({
  root: WIKI_ROOT,
  label: "page",
  plural: "pages",
  requireDescription: false,
  briefFirst: (id, scope) => scope === "project" && id.toUpperCase() === "INDEX",
  extraReadBuckets: (_opts, primary) => ancestorBuckets(primary.mainRoot, WIKI_ROOT),
  onSaved: markMemorySaved,
});

export const bucketInfo = store.bucketInfo;
export const listPages = store.list;
export const getPage = store.get;
export const pagesFor = store.forPaths;
export const searchPages = store.search;
export const setPage = store.set;
export const removePage = store.remove;
export const formatSummaryLine = store.formatSummaryLine;
export const formatRecord = store.formatRecord;
export const formatForOutput = store.formatForOutput;
export const formatSearchHits = store.formatSearchHits;

type LegacyIndexEntry = { name: string; description: string };

const LEGACY_FRONTMATTER = /^---\r?\n[\s\S]*?\r?\n---(?:\r?\n|$)/;

function parseLegacyIndex(file: string): Map<string, LegacyIndexEntry> {
  const map = new Map<string, LegacyIndexEntry>();
  if (!existsSync(file)) return map;
  for (const line of readFileSync(file, "utf8").split(/\r?\n/)) {
    const m = line.match(/^-\s+\[([^\]]+)\]\(([^)]+)\)\s*[-:]\s*(.*)$/);
    if (m) map.set(m[2].replace(/\.md$/i, "").toLowerCase(), { name: m[1].trim(), description: m[3].trim() });
  }
  return map;
}

const bodyOf = (text: string): string => {
  const m = text.match(LEGACY_FRONTMATTER);
  return (m ? text.slice(m[0].length) : text).replace(/^\s+/, "").replace(/\s+$/, "");
};

function walkLegacy(dir: string, prefix: string, visit: (full: string, rel: string) => void, stats: { symlinked: number }): void {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.name.startsWith(".")) continue;
    const full = join(dir, entry.name);
    if (entry.isSymbolicLink()) {
      stats.symlinked++;
      continue;
    }
    const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
    if (entry.isDirectory()) walkLegacy(full, rel, visit, stats);
    else if (entry.isFile() && entry.name.endsWith(".md")) visit(full, rel);
  }
}

export type MigrateResult = {
  from: string;
  copied: number;
  appended: number;
  skipped: number;
  symlinked: number;
  buckets: string[];
};

// Copies (never deletes) a legacy wiki dir into the wiki store, recursing into
// subfolders (nested page ids). Project keys are normalized with the store's slug
// scheme, so legacy dirs missing the leading dash or carrying dots merge into the
// canonical bucket; on file-name clashes the source BODY is appended (its frontmatter
// is dropped so it cannot land mid-page). Idempotent: a target that already contains
// the source body is skipped. Pages without frontmatter get name/description filled
// from the legacy INDEX.md. Symlinked entries are counted, never followed.
export function migrateLegacyWiki(fromDir: string, opts: { root?: string } = {}): MigrateResult {
  const targetRoot = opts.root ?? WIKI_ROOT;
  if (!existsSync(fromDir)) throw new StoreError(`legacy wiki dir not found: ${fromDir}`, 1);
  let copied = 0;
  let appended = 0;
  let skipped = 0;
  const stats = { symlinked: 0 };
  const buckets: string[] = [];
  const entries = readdirSync(fromDir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name));
  for (const entry of entries) {
    if (entry.name.startsWith(".")) continue;
    if (entry.isSymbolicLink()) {
      stats.symlinked++;
      continue;
    }
    if (!entry.isDirectory()) continue;
    const key = slug(entry.name);
    const srcDir = join(fromDir, entry.name);
    const targetDir = join(targetRoot, key);
    const indexEntries = parseLegacyIndex(join(srcDir, "INDEX.md"));
    walkLegacy(srcDir, "", (src, rel) => {
      const dest = join(targetDir, rel);
      const content = readFileSync(src, "utf8");
      let out = content;
      if (!LEGACY_FRONTMATTER.test(content)) {
        const meta = indexEntries.get(rel.replace(/\.md$/i, "").toLowerCase());
        if (meta && (meta.name || meta.description)) {
          const fm: string[] = [];
          if (meta.name) fm.push(`name: ${JSON.stringify(meta.name)}`);
          if (meta.description) fm.push(`description: ${JSON.stringify(meta.description)}`);
          out = `---\n${fm.join("\n")}\n---\n\n${content.replace(/^\s+/, "")}`;
        }
      }
      if (existsSync(dest)) {
        const existing = readFileSync(dest, "utf8");
        const body = bodyOf(out);
        if (existing === out || existing.includes(body)) {
          skipped++;
          return;
        }
        mkdirSync(dirname(dest), { recursive: true });
        writeFileSync(dest, `${existing.replace(/\s+$/, "")}\n\n<!-- merged from legacy wiki -->\n\n${body}\n`);
        appended++;
      } else {
        mkdirSync(dirname(dest), { recursive: true });
        writeFileSync(dest, out);
        copied++;
      }
    }, stats);
    if (!buckets.includes(key)) buckets.push(key);
  }
  return { from: fromDir, copied, appended, skipped, symlinked: stats.symlinked, buckets };
}
