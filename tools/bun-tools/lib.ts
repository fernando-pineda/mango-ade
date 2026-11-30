import { createHash } from "node:crypto";
import { appendFileSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative, resolve } from "node:path";
import { CACHE as CACHE_ROOT, CONFIG, STATE, bucketOfFile, markMemorySaved, projectRoot, readJson, slug, tilde, writeJson } from "../core/paths.ts";

const CACHE = join(CACHE_ROOT, "history");
export const RECIPES = join(CONFIG, "recipes");
export const KEEP_DAYS = 7;
const SECTION_LINES = 200;
const SECTION_CHARS = 12000;
const TOTAL_CHARS = 40000;

type Opts = Record<string, any>;
type Entry = { run?: string; undone?: string; ts: number; path?: string; before?: string | null; after?: string | null; dir: string };

const runId = Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
const sha = (text: string) => createHash("sha256").update(text).digest("hex").slice(0, 16);
const day = (ts = Date.now()) => new Date(ts).toISOString().slice(0, 10);
const shown = (path: string) => {
  const rel = relative(process.cwd(), resolve(path)) || ".";
  return rel.startsWith("..") ? tilde(resolve(path)) : rel;
};
const current = (path: string) => (existsSync(path) ? readFileSync(path, "utf8") : null);

function split(args: any[]): [any[], Opts] {
  const last = args.at(-1);
  const isOpts = last !== null && typeof last === "object" && !Array.isArray(last);
  return isOpts ? [args.slice(0, -1), last] : [args, {}];
}

let printed = 0;
function clip(body: string, tail: boolean) {
  let lines = body.replace(/\n$/, "").split("\n");
  const total = lines.length;
  if (total > SECTION_LINES) {
    const head = tail ? Math.floor(SECTION_LINES * 0.4) : SECTION_LINES;
    const cut = total - SECTION_LINES;
    lines = [...lines.slice(0, head), `... ${cut} of ${total} lines cut; narrow the call or filter with {quiet:true} ...`, ...lines.slice(total - (SECTION_LINES - head))];
  }
  const text = lines.join("\n");
  return text.length > SECTION_CHARS ? `${text.slice(0, SECTION_CHARS)}\n... cut at ${SECTION_CHARS} of ${text.length} characters ...` : text;
}

function emit(title: string, body: string, opts: Opts = {}, tail = false) {
  if (opts.quiet) return;
  if (printed > TOTAL_CHARS) {
    console.log(`## ${title}\n... output budget of ${TOTAL_CHARS} characters used; rerun this call alone ...`);
    return;
  }
  const text = body.trim() === "" ? "" : `\n${clip(body, tail)}`;
  printed += text.length;
  console.log(`## ${title}${text}`);
}

export function print(...values: any[]) {
  emit("print", values.map((v) => (typeof v === "string" ? v : Bun.inspect(v))).join(" "));
}

export async function read(path: string, ...rest: any[]) {
  const [[from = 1, to], opts] = split(rest);
  const text = current(path);
  if (text === null) {
    emit(`read ${shown(path)}`, "ERROR file not found", opts);
    return null;
  }
  const lines = text.replace(/\n$/, "").split("\n");
  const end = Math.min(to ?? lines.length, lines.length);
  const picked = lines.slice(from - 1, end);
  emit(`read ${shown(path)} ${from}-${end} of ${lines.length}`, picked.map((line, i) => `${String(from + i).padStart(5)}| ${line}`).join("\n"), opts);
  return picked.join("\n");
}

export async function search(pattern: string, ...rest: any[]) {
  const [[path = "."], opts] = split(rest);
  const args = ["rg", "--line-number", "--no-heading", "--color", "never"];
  if (opts.fixed) args.push("--fixed-strings");
  if (opts.ignoreCase) args.push("--ignore-case");
  if (opts.context) args.push("--context", String(opts.context));
  if (opts.glob) args.push("--glob", opts.glob);
  const rg = Bun.spawnSync([...args, "--", pattern, path]);
  const out = rg.stdout.toString();
  const title = `search ${JSON.stringify(pattern)} ${path}`;
  if (rg.exitCode > 1) emit(title, `ERROR ${rg.stderr.toString().trim()}`, opts);
  else emit(title, out || "no matches", opts);
  return out
    .split("\n")
    .map((line) => line.match(/^(.+?):(\d+):(.*)$/))
    .filter((m) => m !== null)
    .map((m) => ({ file: m[1], line: Number(m[2]), text: m[3] }));
}

export async function files(glob = "**", ...rest: any[]) {
  const [[path = "."], opts] = split(rest);
  const rg = Bun.spawnSync(["rg", "--files", "--glob", glob, path]);
  const list = rg.stdout.toString().split("\n").filter(Boolean).map((file) => file.replace(/^\.\//, "")).sort();
  emit(`files ${glob} ${path} (${list.length})`, list.join("\n"), opts);
  return list;
}

export async function run(cmd: string, opts: Opts = {}) {
  const started = Date.now();
  const proc = Bun.spawn(["sh", "-c", `exec 2>&1\n${cmd}`], { cwd: opts.cwd, env: { ...process.env, ...opts.env }, stdout: "pipe", stdin: "ignore", timeout: opts.timeout });
  const out = await new Response(proc.stdout).text();
  const code = await proc.exited;
  emit(`$ ${cmd} (exit ${code}, ${((Date.now() - started) / 1000).toFixed(1)}s)`, out, opts, true);
  return { code, ok: code === 0, out };
}

function journalDir() {
  return join(CACHE, slug(projectRoot()), day());
}

function record(path: string, before: string | null, after: string | null) {
  const dir = journalDir();
  mkdirSync(join(dir, "blobs"), { recursive: true });
  if (before !== null) writeFileSync(join(dir, "blobs", sha(before)), before);
  const entry = { run: runId, ts: Date.now(), path, before: before === null ? null : sha(before), after: after === null ? null : sha(after) };
  appendFileSync(join(dir, "journal.jsonl"), `${JSON.stringify(entry)}\n`);
}

function journal(): Entry[] {
  const root = join(CACHE, slug(projectRoot()));
  if (!existsSync(root)) return [];
  return readdirSync(root)
    .sort()
    .flatMap((name) => {
      const file = join(root, name, "journal.jsonl");
      if (!existsSync(file)) return [];
      return readFileSync(file, "utf8").split("\n").filter(Boolean).map((line) => ({ ...JSON.parse(line), dir: join(root, name) }));
    });
}

export function prune() {
  if (!existsSync(CACHE)) return;
  const limit = day(Date.now() - KEEP_DAYS * 86400000);
  for (const project of readdirSync(CACHE))
    for (const name of readdirSync(join(CACHE, project)))
      if (/^\d{4}-\d{2}-\d{2}$/.test(name) && name < limit) rmSync(join(CACHE, project, name), { recursive: true });
}

function unified(path: string, before: string, after: string) {
  const a = join(tmpdir(), `bun-tools-${runId}-a`);
  const b = join(tmpdir(), `bun-tools-${runId}-b`);
  writeFileSync(a, before);
  writeFileSync(b, after);
  const out = Bun.spawnSync(["diff", "-u", "--label", `a/${path}`, "--label", `b/${path}`, a, b]).stdout.toString();
  rmSync(a);
  rmSync(b);
  return out;
}

function store(verb: string, path: string, before: string | null, after: string, opts: Opts) {
  const full = resolve(path);
  record(full, before, after);
  mkdirSync(dirname(full), { recursive: true });
  writeFileSync(full, after);
  const bucket = bucketOfFile(full);
  if (bucket) markMemorySaved(bucket);
  if (before === null) emit(`${verb} ${shown(path)} (created, ${after.replace(/\n$/, "").split("\n").length} lines)`, "", opts);
  else emit(`${verb} ${shown(path)}`, unified(shown(path), before, after) || "no change", opts);
}

export async function edits(path: string, list: any[], opts: Opts = {}) {
  const before = current(path);
  if (before === null) throw new Error(`edit ${path}: file not found`);
  let after = before;
  for (const item of list) {
    const [from, to] = Array.isArray(item) ? item : [item.old, item.new];
    const count = after.split(from).length - 1;
    if (count === 0) throw new Error(`edit ${path}: 0 matches for ${JSON.stringify(from.slice(0, 120))}; read the exact lines first. Nothing was written.`);
    if (count > 1 && !opts.all) throw new Error(`edit ${path}: ${count} matches for ${JSON.stringify(from.slice(0, 120))}; add surrounding lines or pass {all:true}. Nothing was written.`);
    after = after.split(from).join(to);
  }
  store("edit", path, before, after, opts);
}

export const edit = (path: string, from: string, to: string, opts: Opts = {}) => edits(path, [[from, to]], opts);

export async function write(path: string, content: string, opts: Opts = {}) {
  store("write", path, current(path), content, opts);
}

export async function diff(...rest: any[]) {
  const [[path], opts] = split(rest);
  const git = Bun.spawnSync(["git", "diff", "--", ...(path ? [path] : [])]);
  const out = git.exitCode === 0 ? git.stdout.toString() : `ERROR ${git.stderr.toString().trim()}`;
  emit(`diff ${path ?? ""}`.trim(), out || "no changes", opts);
  return out;
}

function runs() {
  const entries = journal();
  const undoneAt = new Map(entries.filter((e) => e.undone).map((e) => [e.undone!, e.ts]));
  const live = entries.filter((e) => e.run && !(undoneAt.get(e.run)! >= e.ts));
  return [...new Set(live.map((e) => e.run!))].map((id) => ({ id, entries: live.filter((e) => e.run === id) }));
}

export async function history(opts: Opts = {}) {
  const list = runs().reverse().slice(0, opts.last ?? 20).map((r, i) => ({ n: i + 1, at: new Date(r.entries[0].ts).toISOString().slice(0, 16).replace("T", " "), files: [...new Set(r.entries.map((e) => shown(e.path!)))] }));
  emit(`history (undo(n) reverts the last n)`, list.map((r) => `${String(r.n).padStart(3)}  ${r.at}  ${r.files.join(", ")}`).join("\n") || "empty", opts);
  return list;
}

export async function undo(...rest: any[]) {
  const [[n = 1], opts] = split(rest);
  const reverted: string[] = [];
  for (const target of runs().reverse().slice(0, n)) {
    const last = new Map(target.entries.map((e) => [e.path!, e]));
    for (const [path, entry] of last) {
      const now = current(path);
      if ((now === null ? null : sha(now)) !== entry.after) throw new Error(`undo refused: ${shown(path)} changed after that edit. Reverted so far: ${reverted.join(", ") || "nothing"}`);
    }
    for (const entry of [...target.entries].reverse()) {
      if (entry.before === null) rmSync(entry.path!, { force: true });
      else {
        mkdirSync(dirname(entry.path!), { recursive: true });
        writeFileSync(entry.path!, readFileSync(join(entry.dir, "blobs", entry.before!), "utf8"));
      }
    }
    mkdirSync(journalDir(), { recursive: true });
    appendFileSync(join(journalDir(), "journal.jsonl"), `${JSON.stringify({ undone: target.id, ts: Date.now() })}\n`);
    reverted.push(...[...last.keys()].map(shown));
  }
  emit(`undo ${n}`, reverted.join("\n") || "nothing to undo", opts);
  return reverted;
}

const RECIPE_NAME = /^[a-z0-9][a-z0-9-]*$/;
const usageFile = join(STATE, "recipe-usage.json");

export function recipeDirs(cwd = process.cwd()) {
  return [
    { scope: "project", dir: join(RECIPES, slug(projectRoot(cwd))) },
    { scope: "global", dir: RECIPES },
    { scope: "factory", dir: join(import.meta.dir, "factory") },
  ];
}

export function recipeList(cwd = process.cwd()) {
  const usage = readJson(usageFile, {});
  const seen = new Set<string>();
  return recipeDirs(cwd)
    .flatMap(({ scope, dir }) =>
      (existsSync(dir) ? readdirSync(dir) : [])
        .filter((file) => file.endsWith(".ts"))
        .map((file) => {
          const name = file.slice(0, -3);
          const head = readFileSync(join(dir, file), "utf8");
          return { name, scope, file: join(dir, file), description: head.match(/^\/\/ description: (.*)$/m)?.[1] ?? "", args: head.match(/^\/\/ args: (.*)$/m)?.[1] ?? "", uses: usage[name]?.count ?? 0, last: usage[name]?.last ?? null };
        }),
    )
    .filter((r) => !seen.has(r.name) && seen.add(r.name))
    .sort((a, b) => b.uses - a.uses || a.name.localeCompare(b.name));
}

export async function recipes(opts: Opts = {}) {
  const list = recipeList();
  emit(`recipes (${list.length})`, list.map((r) => `${r.name}(${r.args}) [${r.scope}] ${r.description}`).join("\n"), opts);
  return list;
}

export async function recipe(name: string, args: any = {}) {
  const found = recipeList().find((r) => r.name === name);
  if (!found) throw new Error(`recipe ${name} not found; call recipes() to list them`);
  const usage = readJson(usageFile, {});
  usage[name] = { count: (usage[name]?.count ?? 0) + 1, last: Date.now() };
  writeJson(usageFile, usage);
  return (await import(`${found.file}?${Date.now()}`)).default(args);
}

export async function saveRecipe(name: string, description: string, code: string, opts: Opts = {}) {
  if (!RECIPE_NAME.test(name)) throw new Error(`recipe name ${JSON.stringify(name)}: use lowercase letters, digits and hyphens`);
  if (!description?.trim()) throw new Error("recipe needs a one-line description");
  const session = readJson(join(STATE, "sessions", `${slug(process.cwd())}.json`), {});
  const names = typeof opts.args === "string" ? opts.args : Object.values(Array.isArray(opts.args) ? opts.args : Object.keys(opts.args ?? {})).join(", ");
  const module = [`// description: ${description.trim().replace(/\n/g, " ")}`, `// args: ${names}`, `// by: ${session.model ?? "unknown"} ${day()}`, "export default async function (args: any = {}) {", code.trim(), "}", ""].join("\n");
  const trial = join(tmpdir(), `bun-tools-${runId}-recipe.ts`);
  writeFileSync(trial, module);
  try {
    const fn = (await import(trial)).default;
    if ("example" in opts) await fn(opts.example);
  } finally {
    rmSync(trial);
  }
  const target = join(RECIPES, ...(opts.project ? [slug(projectRoot())] : []), `${name}.ts`);
  store("recipe", target, current(target), module, { quiet: true });
  emit(`recipe ${name} saved (${opts.project ? "this project" : "all projects"})`, `run it with: await recipe(${JSON.stringify(name)}, {${names}})`, opts);
}

type MemModule = typeof import("../mango-mem/lib.ts");
let memModulePromise: Promise<MemModule> | null = null;
function loadMem(): Promise<MemModule> {
  if (!memModulePromise) {
    const file = join(import.meta.dir, "../mango-mem/lib.ts");
    if (!existsSync(file)) throw new Error("mango-mem is not installed");
    memModulePromise = import("../mango-mem/lib.ts");
  }
  return memModulePromise;
}

export const mem = {
  async ls(opts: Opts = {}) {
    const mod = await loadMem();
    const list = mod.listMemories(opts);
    emit(`mem.ls (${list.length})`, list.length ? list.map(mod.formatSummaryLine).join("\n") : "(no memories)", opts);
    return list;
  },
  async get(id: string, opts: Opts = {}) {
    const mod = await loadMem();
    const rec = mod.getMemory(id, opts);
    if (!rec) {
      emit(`mem.get ${id}`, "ERROR memory not found", opts);
      return null;
    }
    emit(`mem.get ${rec.id}`, mod.formatRecord(rec), opts);
    return rec;
  },
  async for(paths: string | string[], opts: Opts = {}) {
    const mod = await loadMem();
    const list = Array.isArray(paths) ? paths : [paths];
    const { results } = mod.memoriesFor(list, opts);
    const pathCount = results.filter((r) => r.match === "path").length;
    const wideCount = results.length - pathCount;
    emit(`mem.for ${list.join(", ")} (${pathCount} path, ${wideCount} wide)`, mod.formatForOutput(results, opts), opts);
    return results;
  },
  async search(query: string, opts: Opts = {}) {
    const mod = await loadMem();
    const hits = mod.searchMemories(query, opts);
    emit(`mem.search ${JSON.stringify(query)} (${hits.length})`, mod.formatSearchHits(hits), opts);
    return hits;
  },
  async set(id: string, bodyOrOpts?: string | Opts, maybeOpts: Opts = {}) {
    const mod = await loadMem();
    const opts = typeof bodyOrOpts === "string" ? maybeOpts : (bodyOrOpts ?? {});
    const body = typeof bodyOrOpts === "string" ? bodyOrOpts : opts.body;
    const rec = mod.setMemory({ ...opts, id, body, onWrite: record });
    emit(`mem.set ${rec.id}`, `saved ${rec.id} (${tilde(rec.file)})`, opts);
    return rec;
  },
  async rm(id: string, opts: Opts = {}) {
    const mod = await loadMem();
    const removed = mod.removeMemory(id, { ...opts, onWrite: record });
    emit(`mem.rm ${removed.id}`, `removed ${removed.id}`, opts);
    return removed;
  },
  async reindex(opts: Opts = {}) {
    const mod = await loadMem();
    const list = mod.reindexMemories({ ...opts, onWrite: record });
    emit(`mem.reindex (${list.length})`, `indexed ${list.length} memories`, opts);
    return list;
  },
  async dir(opts: Opts = {}) {
    const mod = await loadMem();
    const info = mod.bucketInfo(opts);
    emit("mem.dir", info.dir, opts);
    return info.dir;
  },
};

export const helpers = { read, search, files, run, edit, edits, write, diff, history, undo, recipe, recipes, saveRecipe, mem, print };
