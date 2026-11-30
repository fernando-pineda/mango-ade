import { chmodSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { delimiter, dirname, join } from "node:path";
import { CONFIG, tilde } from "./paths.ts";
import type { Check } from "./tools.ts";

const MARK = "# mango-tools launcher";
const DIRS = [".local/bin", ".bun/bin"].map((dir) => join(homedir(), dir));
const BINS = [
  { name: "mango-tools", entry: "core/setup.ts" },
  { name: "mango-mem", entry: "mango-mem/cli.ts" },
] as const;

const onPath = (dir: string) => (process.env.PATH ?? "").split(delimiter).includes(dir);
const ours = (file: string) => existsSync(file) && readFileSync(file, "utf8").includes(MARK);

function linkOne(name: string, entry: string) {
  const file = join(DIRS.find(onPath) ?? DIRS[0], name);
  if (existsSync(file) && !ours(file)) return `${tilde(file)} exists and is not the mango-tools launcher; move it and install again`;
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, `#!/bin/sh\n${MARK}\nexec bun "${join(CONFIG, entry)}" "$@"\n`);
  chmodSync(file, 0o755);
}

export function link(withMem = true) {
  const targets = withMem ? BINS : BINS.filter((item) => item.name === "mango-tools");
  for (const item of targets) {
    const err = linkOne(item.name, item.entry);
    if (err) return err;
  }
  if (!withMem) unlink(["mango-mem"]);
}

export function unlink(names: readonly string[] = BINS.map((item) => item.name)) {
  for (const name of names) {
    for (const dir of DIRS) if (ours(join(dir, name))) rmSync(join(dir, name));
  }
}

function checkOne(name: string): Check {
  const found = (process.env.PATH ?? "").split(delimiter).filter((dir) => !dir.includes("/_npx/")).map((dir) => join(dir, name)).find((file) => existsSync(file));
  if (!found) return { state: "fail", label: name, detail: `not on PATH; add ${tilde(DIRS[0])} to PATH and install again` };
  return ours(found) ? { state: "ok", label: name, detail: tilde(found) } : { state: "warn", label: name, detail: `${tilde(found)} comes first on PATH and is not the installed launcher` };
}

export function checks(withMem: boolean): Check[] {
  const targets = withMem ? BINS : BINS.filter((item) => item.name === "mango-tools");
  return targets.map((item) => checkOne(item.name));
}

export function check(): Check {
  return checkOne("mango-tools");
}