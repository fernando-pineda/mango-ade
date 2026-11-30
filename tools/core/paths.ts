import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";

const home = homedir();
export const CONFIG = join(process.env.XDG_CONFIG_HOME ?? join(home, ".config"), "mango-tools");
export const CACHE = join(process.env.XDG_CACHE_HOME ?? join(home, ".cache"), "mango-tools");
export const STATE = join(process.env.XDG_STATE_HOME ?? join(home, ".local/state"), "mango-tools");

export const tilde = (path: string) => path.replace(home, "~");
export const slug = (p: string) => p.replace(/[^A-Za-z0-9]+/g, "-").replace(/^-|-$/g, "");
export const readJson = (path: string, fallback: any) => (existsSync(path) ? JSON.parse(readFileSync(path, "utf8")) : fallback);
export const writeJson = (path: string, value: any) => {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, JSON.stringify(value, null, 1));
};

const git = (cwd: string, ...args: string[]) => {
  const out = Bun.spawnSync(["git", "rev-parse", ...args], { cwd, stderr: "ignore" });
  return out.exitCode === 0 ? out.stdout.toString().trim() : null;
};

export const projectRoot = (cwd = process.cwd()) => git(cwd, "--show-toplevel") ?? cwd;

export function mainRoot(cwd = process.cwd()) {
  const common = git(cwd, "--path-format=absolute", "--git-common-dir");
  return common?.endsWith("/.git") ? dirname(common) : projectRoot(cwd);
}
