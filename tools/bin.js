#!/usr/bin/env node
import { spawnSync } from "node:child_process";
import { existsSync, realpathSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = dirname(fileURLToPath(import.meta.url));

export function runBun(entry, args = process.argv.slice(2)) {
  if (spawnSync("bun", ["--version"]).error) {
    console.error("mango-tools needs Bun on PATH: https://bun.sh");
    process.exit(1);
  }
  const run = spawnSync("bun", [join(ROOT, entry), ...args], { stdio: "inherit" });
  process.exit(run.status ?? 1);
}

if (process.argv[1] && existsSync(process.argv[1]) && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url))) {
  runBun("core/setup.ts");
}
