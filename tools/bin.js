#!/usr/bin/env node
import { spawnSync } from "node:child_process";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const args = process.argv.slice(2);
if (args[0] === "tools") args.shift();
if (spawnSync("bun", ["--version"]).error) {
  console.error("mango-tools needs Bun on PATH: https://bun.sh");
  process.exit(1);
}
const run = spawnSync("bun", [join(dirname(fileURLToPath(import.meta.url)), "core/setup.ts"), ...args], { stdio: "inherit" });
process.exit(run.status ?? 1);
