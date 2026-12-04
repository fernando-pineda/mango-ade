import { chmodSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { delimiter, dirname, join } from "node:path";
import { configDir, tilde } from "./paths.ts";
import type { Check } from "./tools.ts";

const MARK = "# mango-tools launcher";
const binDirs = () => [".local/bin", ".bun/bin"].map((dir) => join(process.env.HOME || homedir(), dir));
const BINS = [
  { name: "mango-tools", entry: "core/setup.ts" },
  { name: "mango-mem", entry: "mango-mem/cli.ts" },
  { name: "mango-wiki", entry: "mango-wiki/cli.ts" },
] as const;
const ALL_BINS = BINS.map((item) => item.name);

const onPath = (dir: string) => (process.env.PATH ?? "").split(delimiter).includes(dir);
const ours = (file: string) => existsSync(file) && readFileSync(file, "utf8").includes(MARK);

function linkOne(name: string, entry: string) {
  const dirs = binDirs();
  const file = join(dirs.find(onPath) ?? dirs[0], name);
  if (existsSync(file) && !ours(file)) return `${tilde(file)} exists and is not the mango-tools launcher; move it and install again`;
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, `#!/bin/sh\n${MARK}\nbun=$(command -v bun) || bun="${process.execPath}"\nexec "$bun" "${join(configDir(), entry)}" "$@"\n`);
  chmodSync(file, 0o755);
}

export function link(names: readonly string[] = ALL_BINS) {
  for (const name of names) {
    const item = BINS.find((bin) => bin.name === name);
    if (!item) continue;
    const err = linkOne(item.name, item.entry);
    if (err) return err;
  }
  for (const name of ALL_BINS) if (!names.includes(name)) unlink([name]);
}

export function unlink(names: readonly string[] = ALL_BINS) {
  const dirs = binDirs();
  for (const name of names) {
    for (const dir of dirs) if (ours(join(dir, name))) rmSync(join(dir, name));
  }
}

function checkOne(name: string): Check {
  const dirs = binDirs();
  const found = (process.env.PATH ?? "").split(delimiter).filter((dir) => !dir.includes("/_npx/")).map((dir) => join(dir, name)).find((file) => existsSync(file));
  if (!found) return { state: "fail", label: name, detail: `not on PATH; add ${tilde(dirs[0])} to PATH and install again` };
  return ours(found) ? { state: "ok", label: name, detail: tilde(found) } : { state: "warn", label: name, detail: `${tilde(found)} comes first on PATH and is not the installed launcher` };
}

export function checks(names: readonly string[] = ALL_BINS): Check[] {
  return names.map((name) => checkOne(name));
}
