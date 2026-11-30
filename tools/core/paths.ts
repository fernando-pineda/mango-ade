import { existsSync, mkdirSync, readFileSync, realpathSync, statSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, join, resolve, sep } from "node:path";

const home = homedir();
export const CONFIG = join(process.env.XDG_CONFIG_HOME ?? join(home, ".config"), "mango-tools");
export const CACHE = join(process.env.XDG_CACHE_HOME ?? join(home, ".cache"), "mango-tools");
export const STATE = join(process.env.XDG_STATE_HOME ?? join(home, ".local/state"), "mango-tools");
export const MEMORY_ROOT = join(CONFIG, "memory");

const SAVED_MARK = ".saved";

export const tilde = (path: string) => path.replace(home, "~");
export const slug = (p: string) => p.replace(/[^A-Za-z0-9]+/g, "-").replace(/^-|-$/g, "");
export const readJson = (path: string, fallback: any) => (existsSync(path) ? JSON.parse(readFileSync(path, "utf8")) : fallback);
export const writeJson = (path: string, value: any) => {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, JSON.stringify(value, null, 1));
};

export function realPath(target: string): string {
  const abs = resolve(target);
  if (existsSync(abs)) {
    try {
      return realpathSync(abs);
    } catch {
      return abs;
    }
  }
  const parent = dirname(abs);
  if (parent === abs) return abs;
  return join(realPath(parent), basename(abs));
}

export function dirAnchor(target: string): string {
  let current = realPath(target);
  while (!existsSync(current)) {
    const parent = dirname(current);
    if (parent === current) return current;
    current = parent;
  }
  try {
    return statSync(current).isDirectory() ? current : dirname(current);
  } catch {
    return dirname(current);
  }
}

const git = (cwd: string, ...args: string[]) => {
  const out = Bun.spawnSync(["git", "rev-parse", ...args], { cwd: dirAnchor(cwd), stderr: "ignore" });
  return out.exitCode === 0 ? out.stdout.toString().trim() : null;
};

export const gitTopLevel = (cwd = process.cwd()) => {
  const top = git(cwd, "--show-toplevel");
  return top ? realPath(top) : null;
};

export const projectRoot = (cwd = process.cwd()) => gitTopLevel(cwd) ?? realPath(dirAnchor(cwd));

export function mainRoot(cwd = process.cwd()) {
  const common = git(cwd, "--path-format=absolute", "--git-common-dir");
  if (common?.endsWith("/.git") || common?.endsWith(`${sep}.git`)) return realPath(dirname(common));
  return projectRoot(cwd);
}

export function bucketOfFile(fullPath: string): string | null {
  const root = realPath(MEMORY_ROOT);
  const full = realPath(fullPath);
  const prefix = root.endsWith(sep) ? root : `${root}${sep}`;
  if (!full.startsWith(prefix)) return null;
  const rel = full.slice(prefix.length);
  const bucket = rel.split(sep)[0];
  if (!bucket || bucket === "." || bucket === "..") return null;
  return join(MEMORY_ROOT, bucket);
}

export function markMemorySaved(bucketDir: string): void {
  const file = join(STATE, "memory", `${slug(bucketDir)}${SAVED_MARK}`);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, `${Date.now()}\n`);
}

export function wasMemorySavedSince(bucketDirs: string[], since: number): boolean {
  for (const dir of bucketDirs) {
    const file = join(STATE, "memory", `${slug(dir)}${SAVED_MARK}`);
    if (!existsSync(file)) continue;
    const raw = readFileSync(file, "utf8").trim();
    const ts = Number(raw);
    if (Number.isFinite(ts) && ts >= since) return true;
  }
  return false;
}