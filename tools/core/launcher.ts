import { chmodSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { delimiter, dirname, join } from "node:path";
import { CONFIG, tilde } from "./paths.ts";
import type { Check } from "./tools.ts";

const NAME = "mango-tools";
const MARK = "# mango-tools launcher";
const DIRS = [".local/bin", ".bun/bin"].map((dir) => join(homedir(), dir));
const onPath = (dir: string) => (process.env.PATH ?? "").split(delimiter).includes(dir);
const ours = (file: string) => existsSync(file) && readFileSync(file, "utf8").includes(MARK);

export function link() {
  const file = join(DIRS.find(onPath) ?? DIRS[0], NAME);
  if (existsSync(file) && !ours(file)) return `${tilde(file)} exists and is not the mango-tools launcher; move it and install again`;
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, `#!/bin/sh\n${MARK}\nexec bun "${join(CONFIG, "core/setup.ts")}" "$@"\n`);
  chmodSync(file, 0o755);
}

export function unlink() {
  for (const dir of DIRS) if (ours(join(dir, NAME))) rmSync(join(dir, NAME));
}

export function check(): Check {
  const found = (process.env.PATH ?? "").split(delimiter).filter((dir) => !dir.includes("/_npx/")).map((dir) => join(dir, NAME)).find((file) => existsSync(file));
  if (!found) return { state: "fail", label: NAME, detail: `not on PATH; add ${tilde(DIRS[0])} to PATH and install again` };
  return ours(found) ? { state: "ok", label: NAME, detail: tilde(found) } : { state: "warn", label: NAME, detail: `${tilde(found)} comes first on PATH and is not the installed launcher` };
}
