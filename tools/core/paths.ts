import { randomUUID } from "node:crypto";
import { accessSync, existsSync, lstatSync, mkdirSync, readFileSync, readlinkSync, realpathSync, renameSync, statSync, unlinkSync, writeFileSync, W_OK } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, isAbsolute, join, resolve } from "node:path";

const currentHome = () => process.env.HOME || homedir();
export const configDir = () => join(process.env.XDG_CONFIG_HOME || join(currentHome(), ".config"), "mango-tools");
export const cacheDir = () => join(process.env.XDG_CACHE_HOME || join(currentHome(), ".cache"), "mango-tools");
export const stateDir = () => join(process.env.XDG_STATE_HOME || join(currentHome(), ".local/state"), "mango-tools");
export const CONFIG = configDir();
export const CACHE = cacheDir();
export const STATE = stateDir();
export const MEMORY_ROOT = join(CONFIG, "memory");
export const WIKI_ROOT = join(CONFIG, "wiki");

const MAX_SYMLINK_DEPTH = 40;

export const tilde = (path: string) => path.replace(currentHome(), "~");
export const slug = (p: string) => p.replace(/[^A-Za-z0-9]+/g, "-").replace(/^-|-$/g, "");
export const readJson = (path: string, fallback: any) => (existsSync(path) ? JSON.parse(readFileSync(path, "utf8")) : fallback);
// Ephemeral state that concurrent hook processes rewrite: a torn or vanished file
// falls back to the default instead of failing every hook. Never use this for
// settings or config files: writing that fallback back would wipe the user's data.
export const readJsonSafe = (path: string, fallback: any) => {
  try {
    return readJson(path, fallback);
  } catch (error) {
    if (error instanceof SyntaxError || isEnoent(error)) return fallback;
    throw error;
  }
};
export const writeJson = (path: string, value: any) => {
  const target = realPath(path);
  const dir = dirname(target);
  mkdirSync(dir, { recursive: true });
  let mode: number | undefined;
  if (existsSync(target)) {
    try {
      accessSync(target, W_OK);
      mode = statSync(target).mode & 0o777;
    } catch (error) {
      if (!isEnoent(error)) throw error;
    }
  }
  const tmp = join(dir, `${basename(target)}.${process.pid}.${randomUUID()}.tmp`);
  try {
    writeFileSync(tmp, JSON.stringify(value, null, 1), mode === undefined ? {} : { mode });
    renameSync(tmp, target);
  } catch (error) {
    try {
      unlinkSync(tmp);
    } catch {}
    throw error;
  }
};

function isEnoent(error: unknown): boolean {
  return typeof error === "object" && error !== null && "code" in error && (error as { code?: string }).code === "ENOENT";
}

export function realPath(target: string, depth = 0): string {
  if (depth > MAX_SYMLINK_DEPTH) throw new Error(`symlink loop resolving ${target}`);
  const abs = resolve(target);
  try {
    const stat = lstatSync(abs);
    if (stat.isSymbolicLink()) {
      const link = readlinkSync(abs);
      return realPath(resolve(dirname(abs), link), depth + 1);
    }
    return realpathSync(abs);
  } catch (error) {
    if (!isEnoent(error)) throw error;
    const parent = dirname(abs);
    if (parent === abs) return abs;
    return join(realPath(parent, depth), basename(abs));
  }
}

export function dirAnchor(target: string): string {
  let current = realPath(target);
  while (!existsSync(current)) {
    const parent = dirname(current);
    if (parent === current) return current;
    current = parent;
  }
  return statSync(current).isDirectory() ? current : dirname(current);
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
  const anchor = dirAnchor(cwd);
  // No --path-format=absolute: git older than 2.31 echoes unknown flags with exit 0,
  // which would corrupt the result. Relative output resolves against the anchor.
  const common = git(anchor, "--git-common-dir");
  if (common) {
    const abs = isAbsolute(common) ? common : resolve(anchor, common);
    if (basename(abs) === ".git") return realPath(dirname(abs));
    // A common dir that is not <x>/.git is a bare main repo only when the git dir
    // itself reports bare; submodules and --separate-git-dir repos keep the old
    // projectRoot fallback so their existing bucket keys do not move.
    const bare = Bun.spawnSync(["git", `--git-dir=${abs}`, "rev-parse", "--is-bare-repository"], {
      cwd: anchor,
      stderr: "ignore",
    });
    if (bare.exitCode === 0 && bare.stdout.toString().trim() === "true") return realPath(abs);
  }
  return projectRoot(cwd);
}

export function repoRoots(cwd = process.cwd()): { root: string; main: string } {
  return { root: projectRoot(cwd), main: mainRoot(cwd) };
}
