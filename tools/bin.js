#!/usr/bin/env node
import { spawnSync } from "node:child_process";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

if (spawnSync("bun", ["--version"]).error) {
  console.error("mango-tools needs Bun on PATH: https://bun.sh");
  process.exit(1);
}
const run = spawnSync("bun", [join(dirname(fileURLToPath(import.meta.url)), "core/setup.ts"), ...process.argv.slice(2)], { stdio: "inherit" });
process.exit(run.status ?? 1);
