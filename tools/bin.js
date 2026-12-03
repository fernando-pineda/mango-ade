#!/usr/bin/env node
import { spawnSync } from "node:child_process";
import { accessSync, constants as fsConstants, existsSync, realpathSync, statSync } from "node:fs";
import { delimiter, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = dirname(fileURLToPath(import.meta.url));
export const MIN_BUN_VERSION = "1.3.0";

export const SUPPORTED_PROVIDER_CLIS = [
  { id: "antigravity", label: "Antigravity CLI", commands: ["agy"] },
  { id: "claude", label: "Claude Code", commands: ["claude"] },
  { id: "codex", label: "Codex", commands: ["codex"] },
  { id: "opencode", label: "OpenCode", commands: ["opencode"] },
  { id: "cursor", label: "Cursor", commands: ["cursor-agent", "agent"] },
  { id: "gemini", label: "Gemini CLI", commands: ["gemini"] },
  { id: "vibe", label: "Mistral Vibe", commands: ["vibe"] },
];

const BUN_ONLY_SUBCOMMANDS = new Set([
  "--help",
  "-h",
  "--version",
  "-v",
  "mem",
  "wiki",
  "--uninstall",
  "--off",
  "--on",
  "--stats",
  "--update",
]);

function isExecutableFile(filePath) {
  try {
    if (!statSync(filePath).isFile()) return false;
    if (process.platform !== "win32") accessSync(filePath, fsConstants.X_OK);
    return true;
  } catch {
    return false;
  }
}

export function resolveExecutable(commands, pathEnv = process.env.PATH ?? "") {
  const dirs = pathEnv.split(delimiter).filter(Boolean);
  for (const name of commands) {
    for (const dir of dirs) {
      const candidate = join(dir, name);
      if (isExecutableFile(candidate)) return candidate;
    }
  }
  return null;
}

export function isVersionLessThan(actual, minimum) {
  const parse = (value) =>
    value
      .trim()
      .replace(/^v/, "")
      .split("-")[0]
      .split(".")
      .map((part) => Number.parseInt(part, 10));
  const left = parse(actual);
  const right = parse(minimum);
  if (left.some(Number.isNaN) || right.some(Number.isNaN)) return true;
  for (let i = 0; i < Math.max(left.length, right.length); i += 1) {
    const a = left[i] ?? 0;
    const b = right[i] ?? 0;
    if (a < b) return true;
    if (a > b) return false;
  }
  return false;
}

export function checkPrerequisites({
  entry = "core/setup.ts",
  args = [],
  pathEnv = process.env.PATH ?? "",
  bunVersion,
} = {}) {
  const command = args[0] ?? "install";
  const isSetup = entry === "core/setup.ts";
  const isDoctor = command === "--doctor" || command === "doctor";
  const missing = [];

  const bunPath = resolveExecutable(["bun"], pathEnv);
  let bunMissingOrOld = false;
  if (!bunPath) {
    bunMissingOrOld = true;
    missing.push({
      id: "bun",
      label: `Bun (>= ${MIN_BUN_VERSION})`,
      detail: "not found on PATH (required even when running via npx; install at https://bun.sh)",
    });
  } else {
    const detectedVersion =
      bunVersion !== undefined
        ? bunVersion
        : (() => {
            const probe = spawnSync(bunPath, ["--version"], { encoding: "utf8" });
            return probe.error || probe.status !== 0 ? "" : probe.stdout.trim();
          })();
    if (!detectedVersion || isVersionLessThan(detectedVersion, MIN_BUN_VERSION)) {
      bunMissingOrOld = true;
      missing.push({
        id: "bun",
        label: `Bun (>= ${MIN_BUN_VERSION})`,
        detail: detectedVersion
          ? `found ${detectedVersion}, but ${MIN_BUN_VERSION} or newer is required (upgrade at https://bun.sh)`
          : `failed to verify Bun version at ${bunPath} (reinstall at https://bun.sh)`,
      });
    }
  }

  const checkProviders = isSetup && !BUN_ONLY_SUBCOMMANDS.has(command) && (!isDoctor || bunMissingOrOld);
  if (checkProviders) {
    const detectedProviders = SUPPORTED_PROVIDER_CLIS.filter(
      (provider) => resolveExecutable(provider.commands, pathEnv) !== null,
    );
    if (detectedProviders.length === 0) {
      const cliList = SUPPORTED_PROVIDER_CLIS.map((provider) => provider.commands.join("/")).join(", ");
      missing.push({
        id: "provider-cli",
        label: "Coding agent CLI",
        detail: `none of the supported CLIs found on PATH (${cliList})`,
      });
    }
  }

  return { ok: missing.length === 0, missing, bunPath };
}

export function formatPrerequisitesError(missing) {
  const lines = ["mango-tools: missing prerequisites:"];
  for (const item of missing) {
    lines.push(`  - ${item.label}: ${item.detail}`);
  }
  lines.push("Install the missing prerequisites above and re-run.");
  return lines.join("\n");
}

export function runBun(entry, args = process.argv.slice(2)) {
  const check = checkPrerequisites({ entry, args });
  if (!check.ok) {
    console.error(formatPrerequisitesError(check.missing));
    process.exit(1);
  }
  const run = spawnSync(check.bunPath ?? "bun", [join(ROOT, entry), ...args], { stdio: "inherit" });
  process.exit(run.status ?? 1);
}

if (
  process.argv[1] &&
  existsSync(process.argv[1]) &&
  realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url))
) {
  runBun("core/setup.ts");
}