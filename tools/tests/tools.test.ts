import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, dirname, join } from "node:path";
import { NAMES, REMOVED, selection } from "../core/tools.ts";

const TOOLS_ROOT = join(import.meta.dir, "..");
const SETUP_ENTRY = join(TOOLS_ROOT, "core", "setup.ts");
const BUN_BIN = Bun.which("bun")!;
const GIT_BIN = Bun.which("git")!;

const ENV_KEYS = [
  "HOME",
  "XDG_CONFIG_HOME",
  "XDG_DATA_HOME",
  "XDG_CACHE_HOME",
  "XDG_STATE_HOME",
  "CODEX_HOME",
  "VIBE_HOME",
  "MISTRAL_API_KEY",
  "MANGO_SESSION",
  "MANGO_SESSION_KEY",
  "MANGO_PARENT",
  "MANGO_BOT",
  "MANGO_SOCK",
  "MANGO_ROLE",
  "PATH",
];

let tempDir = "";
let fakeBin = "";
const savedEnv: Record<string, string | undefined> = {};

function createFakeBin(name: string) {
  const file = join(fakeBin, name);
  writeFileSync(file, "#!/bin/sh\nexit 0\n");
  chmodSync(file, 0o755);
}

beforeEach(() => {
  for (const key of ENV_KEYS) savedEnv[key] = process.env[key];
  tempDir = mkdtempSync(join(tmpdir(), "mango-tools-core-"));
  fakeBin = join(tempDir, "bin");
  mkdirSync(fakeBin, { recursive: true });
  process.env.HOME = tempDir;
  process.env.XDG_CONFIG_HOME = join(tempDir, ".config");
  process.env.XDG_DATA_HOME = join(tempDir, ".local", "share");
  process.env.XDG_CACHE_HOME = join(tempDir, ".cache");
  process.env.XDG_STATE_HOME = join(tempDir, ".local", "state");
  process.env.CODEX_HOME = join(tempDir, ".codex");
  for (const key of ["MANGO_SESSION", "MANGO_SESSION_KEY", "MANGO_PARENT", "MANGO_BOT", "MANGO_SOCK", "MANGO_ROLE", "VIBE_HOME", "MISTRAL_API_KEY"]) delete process.env[key];
});

afterEach(() => {
  for (const key of ENV_KEYS) {
    if (savedEnv[key] === undefined) delete process.env[key];
    else process.env[key] = savedEnv[key];
  }
  rmSync(tempDir, { recursive: true, force: true });
});

describe("tool registry and legacy bun-tools cleanup", () => {
  test("NAMES excludes bun-tools and REMOVED tracks it for cleanup", () => {
    expect(NAMES).not.toContain("bun-tools");
    expect(NAMES).toEqual([
      "mango-mem",
      "mango-wiki",
      "mango-ade",
      "de-slop-communication",
      "coding-best-practices",
      "mango-orchestration",
    ]);
    expect(REMOVED).toContain("bun-tools");
  });

  test("selection ignores legacy bun-tools entries in tools.json", () => {
    const configRoot = join(tempDir, ".config", "mango-tools");
    mkdirSync(configRoot, { recursive: true });
    writeFileSync(
      join(configRoot, "tools.json"),
      JSON.stringify({ "bun-tools": "on", "mango-mem": "on", "memory-md": "off", "mango-ade": "off" }),
    );
    expect(selection()).toEqual({ "mango-mem": "on", "mango-ade": "off" });
  });

  test("mango-tools run exits non-zero with usage", () => {
    const res = Bun.spawnSync([BUN_BIN, SETUP_ENTRY, "run", "test"], {
      env: { ...process.env },
      stdout: "pipe",
      stderr: "pipe",
    });
    expect(res.exitCode).not.toBe(0);
    const stderr = res.stderr.toString();
    expect(stderr).toContain("usage: mango-tools");
    expect(stderr).not.toContain("mango-tools run");
    expect(stderr).not.toContain("bun-tools");
  });

  test("install removes stale bun-tools directory and omits it from tools.json", () => {
    createFakeBin("codex");
    const codexHome = join(tempDir, ".codex");
    mkdirSync(codexHome, { recursive: true });
    writeFileSync(join(codexHome, "auth.json"), '{"tokens":{}}');

    const configRoot = join(tempDir, ".config", "mango-tools");
    const staleBunTools = join(configRoot, "bun-tools");
    mkdirSync(staleBunTools, { recursive: true });
    writeFileSync(join(staleBunTools, "run.ts"), "// legacy\n");
    writeFileSync(join(configRoot, "tools.json"), JSON.stringify({ "bun-tools": "on", "mango-mem": "on" }));

    const localBin = join(tempDir, ".local", "bin");
    mkdirSync(localBin, { recursive: true });
    const pathEnv = [localBin, fakeBin, dirname(BUN_BIN), dirname(GIT_BIN)].join(delimiter);

    const res = Bun.spawnSync([BUN_BIN, SETUP_ENTRY, "--tools", "mango-mem", "--providers", "codex"], {
      env: {
        HOME: tempDir,
        XDG_CONFIG_HOME: join(tempDir, ".config"),
        XDG_DATA_HOME: join(tempDir, ".local", "share"),
        XDG_CACHE_HOME: join(tempDir, ".cache"),
        XDG_STATE_HOME: join(tempDir, ".local", "state"),
        CODEX_HOME: codexHome,
        PATH: pathEnv,
      },
      stdout: "pipe",
      stderr: "pipe",
    });

    expect(res.exitCode).toBe(0);
    expect(existsSync(staleBunTools)).toBe(false);
    expect(existsSync(join(configRoot, "recipes"))).toBe(false);
    expect(existsSync(join(configRoot, "mango-mem", "cli.ts"))).toBe(true);
    expect(existsSync(join(configRoot, "wiki.js"))).toBe(true);
    const saved = JSON.parse(readFileSync(join(configRoot, "tools.json"), "utf8"));
    expect(saved).toEqual({ "mango-mem": "on" });

    mkdirSync(staleBunTools, { recursive: true });
    writeFileSync(join(staleBunTools, "run.ts"), "// legacy\n");

    const uninstallRes = Bun.spawnSync([BUN_BIN, SETUP_ENTRY, "--uninstall"], {
      env: {
        HOME: tempDir,
        XDG_CONFIG_HOME: join(tempDir, ".config"),
        XDG_DATA_HOME: join(tempDir, ".local", "share"),
        XDG_CACHE_HOME: join(tempDir, ".cache"),
        XDG_STATE_HOME: join(tempDir, ".local", "state"),
        CODEX_HOME: codexHome,
        PATH: pathEnv,
      },
      stdout: "pipe",
      stderr: "pipe",
    });

    expect(uninstallRes.exitCode).toBe(0);
    expect(existsSync(staleBunTools)).toBe(false);
    const uninstallOut = uninstallRes.stdout.toString().toLowerCase();
    expect(uninstallOut).not.toContain("recipes");
    expect(uninstallOut).not.toContain("history");
  });
});

describe("opencode provider integration", () => {
  test("install configures the hooks plugin, doctor checks it, and uninstall removes it", () => {
    createFakeBin("opencode");
    const configRoot = join(tempDir, ".config", "mango-tools");
    const rosterFile = join(configRoot, "orchestration.json");
    const pluginFile = join(tempDir, ".config", "opencode", "plugins", "mango-tools", "index.ts");
    const localBin = join(tempDir, ".local", "bin");
    mkdirSync(localBin, { recursive: true });
    mkdirSync(configRoot, { recursive: true });
    const roster = JSON.stringify({ levels: { Main: { worker: "my-cli" } } });
    writeFileSync(rosterFile, roster);
    const env = {
      HOME: tempDir,
      XDG_CONFIG_HOME: join(tempDir, ".config"),
      XDG_DATA_HOME: join(tempDir, ".local", "share"),
      XDG_CACHE_HOME: join(tempDir, ".cache"),
      XDG_STATE_HOME: join(tempDir, ".local", "state"),
      PATH: [localBin, fakeBin, dirname(BUN_BIN), dirname(GIT_BIN)].join(delimiter),
    };
    const setup = (...args: string[]) => {
      const res = Bun.spawnSync([BUN_BIN, SETUP_ENTRY, ...args], { env, stdout: "pipe", stderr: "pipe" });
      expect(res.exitCode, res.stdout.toString() + res.stderr.toString()).toBe(0);
      return res.stdout.toString();
    };

    const out = setup("--tools", "mango-orchestration", "--providers", "opencode");
    expect(out.toLowerCase()).toContain("opencode hooks");
    expect(existsSync(pluginFile)).toBe(true);
    expect(readFileSync(pluginFile, "utf8")).toContain("hooks.ts");
    expect(existsSync(join(configRoot, "adapters", "opencode", "hooks.ts"))).toBe(true);
    expect(existsSync(join(configRoot, "adapters", "opencode", "plugin.ts"))).toBe(true);
    expect(readFileSync(rosterFile, "utf8")).toBe(roster);

    setup("--uninstall");
    expect(existsSync(pluginFile)).toBe(false);
    expect(existsSync(join(tempDir, ".config", "opencode", "plugins"))).toBe(false);
    expect(readFileSync(rosterFile, "utf8")).toBe(roster);
  }, 60_000);
});

describe("user orchestration roster survives install and update", () => {
  test("install and reinstall keep orchestration.json, plain uninstall keeps it, --purge removes it", () => {
    createFakeBin("claude");
    const configRoot = join(tempDir, ".config", "mango-tools");
    const rosterFile = join(configRoot, "orchestration.json");
    const roster = JSON.stringify({ levels: { Low: { worker: "my-cli --cheap" } }, rules: ["mine"] });
    const localBin = join(tempDir, ".local", "bin");
    mkdirSync(localBin, { recursive: true });
    const env = {
      HOME: tempDir,
      XDG_CONFIG_HOME: join(tempDir, ".config"),
      XDG_DATA_HOME: join(tempDir, ".local", "share"),
      XDG_CACHE_HOME: join(tempDir, ".cache"),
      XDG_STATE_HOME: join(tempDir, ".local", "state"),
      PATH: [localBin, fakeBin, dirname(BUN_BIN), dirname(GIT_BIN)].join(delimiter),
    };
    const setup = (...args: string[]) => {
      const res = Bun.spawnSync([BUN_BIN, SETUP_ENTRY, ...args], { env, stdout: "pipe", stderr: "pipe" });
      expect(res.exitCode, res.stdout.toString() + res.stderr.toString()).toBe(0);
      return res.stdout.toString();
    };

    mkdirSync(configRoot, { recursive: true });
    writeFileSync(rosterFile, roster);
    expect(setup("--tools", "mango-orchestration", "--providers", "claude")).toContain("orchestration roster");
    expect(readFileSync(rosterFile, "utf8")).toBe(roster);
    setup("--tools", "mango-orchestration,mango-mem", "--providers", "claude");
    expect(readFileSync(rosterFile, "utf8")).toBe(roster);

    setup("--uninstall");
    expect(existsSync(join(configRoot, "core"))).toBe(false);
    expect(readFileSync(rosterFile, "utf8")).toBe(roster);

    setup("--tools", "mango-orchestration", "--providers", "claude");
    setup("--uninstall", "--purge");
    expect(existsSync(rosterFile)).toBe(false);
  }, 60_000);
});
