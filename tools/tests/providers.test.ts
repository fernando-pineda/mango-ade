import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, dirname, join } from "node:path";
import { canonicalAdapter, detectedAdapters, discoverAdapterIds, loadAdapters } from "../adapters/registry.ts";
import { spawnSync } from "node:child_process";
import { checkPrerequisites, formatPrerequisitesError } from "../bin.js";
import { requirements } from "../core/doctor.ts";
import type { Tool } from "../core/tools.ts";
import orchestration, { listProviders, resolveProvider } from "../mango-orchestration/tool.ts";

const TOOLS_ROOT = join(import.meta.dir, "..");
const NODE_BIN = Bun.which("node");
const ENV_KEYS = [
  "HOME",
  "XDG_CONFIG_HOME",
  "XDG_DATA_HOME",
  "XDG_CACHE_HOME",
  "XDG_STATE_HOME",
  "PATH",
  "CLAUDE_CONFIG_DIR",
  "CODEX_HOME",
  "GEMINI_HOME",
  "GEMINI_CLI_HOME",
  "VIBE_HOME",
  "ANTHROPIC_API_KEY",
  "CLAUDE_CODE_OAUTH_TOKEN",
  "OPENAI_API_KEY",
  "CODEX_API_KEY",
  "OPENCODE_API_KEY",
  "CURSOR_API_KEY",
  "CURSOR_AUTH_TOKEN",
  "GEMINI_API_KEY",
  "GOOGLE_API_KEY",
  "MISTRAL_API_KEY",
  "MANGO_PROVIDER",
  "MANGO_PARENT",
  "MANGO_BOT",
  "MANGO_SESSION",
  "MANGO_SESSION_KEY",
  "MANGO_SOCK",
  "MANGO_ROLE",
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
  tempDir = mkdtempSync(join(tmpdir(), "mango-tools-providers-"));
  fakeBin = join(tempDir, "bin");
  mkdirSync(fakeBin, { recursive: true });
  process.env.HOME = tempDir;
  process.env.XDG_CONFIG_HOME = join(tempDir, ".config");
  process.env.XDG_DATA_HOME = join(tempDir, ".local", "share");
  process.env.XDG_CACHE_HOME = join(tempDir, ".cache");
  process.env.XDG_STATE_HOME = join(tempDir, ".local", "state");
  process.env.PATH = fakeBin;
  for (const key of ENV_KEYS.slice(6)) delete process.env[key];
  clearMangoEnv();
});

function clearMangoEnv() {
  for (const key of ["MANGO_SESSION", "MANGO_SESSION_KEY", "MANGO_PARENT", "MANGO_BOT", "MANGO_SOCK", "MANGO_ROLE", "MANGO_PROVIDER"]) delete process.env[key];
}

afterEach(() => {
  for (const key of ENV_KEYS) {
    if (savedEnv[key] === undefined) delete process.env[key];
    else process.env[key] = savedEnv[key];
  }
  rmSync(tempDir, { recursive: true, force: true });
});

describe("adapter registry", () => {
  test("discovers all seven built-in provider adapters in deterministic order", () => {
    expect(discoverAdapterIds(TOOLS_ROOT)).toEqual(["antigravity", "claude", "codex", "opencode", "cursor", "gemini", "vibe"]);
  });

  test("normalizes provider aliases", () => {
    expect(canonicalAdapter("agy")).toBe("antigravity");
    expect(canonicalAdapter("claude-code")).toBe("claude");
    expect(canonicalAdapter("cursor-agent")).toBe("cursor");
    expect(canonicalAdapter("codex")).toBe("codex");
  });

  test("detects only adapters whose binary is present on PATH", async () => {
    createFakeBin("claude");
    createFakeBin("codex");
    const all = await loadAdapters(TOOLS_ROOT);
    expect(detectedAdapters(all).map((adapter) => adapter.id)).toEqual(["claude", "codex"]);
  });
});

describe("provider adapters install, hooks, skills, and auth", () => {
  const sampleTools = (): Tool[] => {
    const skillFile = join(tempDir, "sample-skill.md");
    writeFileSync(skillFile, "# Sample Skill\n");
    return [
      {
        name: "sample-tool",
        description: "Sample tool",
        gates: ["shell", "read"],
        skill: { name: "sample-skill", file: skillFile },
      },
    ];
  };

  test("claude adapter merges hooks without clobbering user settings and detects auth", async () => {
    createFakeBin("claude");
    const claudeDir = join(tempDir, ".claude");
    mkdirSync(claudeDir, { recursive: true });
    writeFileSync(join(claudeDir, "settings.json"), JSON.stringify({ theme: "dark", hooks: { Stop: [{ hooks: [{ type: "command", command: "echo user" }] }] } }));

    const [claude] = await loadAdapters(TOOLS_ROOT, ["claude"]);
    expect(claude.authStatus()).toBe("signed_out");

    writeFileSync(join(claudeDir, ".credentials.json"), '{"present":true}');
    expect(claude.authStatus()).toBe("signed_in");

    const tools = sampleTools();
    claude.install(tools, true);

    const settings = JSON.parse(readFileSync(join(claudeDir, "settings.json"), "utf8"));
    expect(settings.theme).toBe("dark");
    expect(settings.hooks.Stop.length).toBe(1);
    expect(settings.hooks.UserPromptSubmit.length).toBe(1);
    expect(existsSync(join(claudeDir, "skills", "sample-skill", "SKILL.md"))).toBe(true);

    claude.install([], false);
    const cleaned = JSON.parse(readFileSync(join(claudeDir, "settings.json"), "utf8"));
    expect(cleaned.theme).toBe("dark");
    expect(cleaned.hooks.Stop.length).toBe(1);
    expect(existsSync(join(claudeDir, "skills", "sample-skill", "SKILL.md"))).toBe(false);
  });

  test("codex adapter respects CODEX_HOME for skills and auth.json detection", async () => {
    createFakeBin("codex");
    const codexHome = join(tempDir, "custom-codex");
    process.env.CODEX_HOME = codexHome;

    const [codex] = await loadAdapters(TOOLS_ROOT, ["codex"]);
    expect(codex.authStatus()).toBe("signed_out");

    mkdirSync(codexHome, { recursive: true });
    writeFileSync(join(codexHome, "auth.json"), '{"tokens":{}}');
    expect(codex.authStatus()).toBe("signed_in");

    codex.install(sampleTools(), true);
    expect(existsSync(join(codexHome, "skills", "sample-skill", "SKILL.md"))).toBe(true);
    expect(codex.checks(sampleTools()).every((check) => check.state === "ok")).toBe(true);
  });

  test("opencode, cursor, gemini, and antigravity adapters install skills and report auth safely", async () => {
    for (const bin of ["agy", "opencode", "agent", "gemini"]) createFakeBin(bin);
    mkdirSync(join(tempDir, ".local", "share", "opencode"), { recursive: true });
    writeFileSync(join(tempDir, ".local", "share", "opencode", "auth.json"), '{"ok":true}');
    mkdirSync(join(tempDir, ".gemini"), { recursive: true });
    writeFileSync(join(tempDir, ".gemini", "oauth_creds.json"), '{"ok":true}');

    const adapters = await loadAdapters(TOOLS_ROOT, ["antigravity", "opencode", "cursor", "gemini"]);
    const tools = sampleTools();

    for (const adapter of adapters) {
      expect(adapter.detect()).toBe(true);
      adapter.install(tools, true);
    }

    expect(adapters.find((a) => a.id === "opencode")!.authStatus()).toBe("signed_in");
    expect(adapters.find((a) => a.id === "cursor")!.authStatus()).toBe("unknown");
    expect(adapters.find((a) => a.id === "gemini")!.authStatus()).toBe("signed_in");
    expect(adapters.find((a) => a.id === "antigravity")!.authStatus()).toBe("signed_in");
    expect(existsSync(join(tempDir, ".config", "opencode", "skills", "sample-skill", "SKILL.md"))).toBe(true);
    expect(existsSync(join(tempDir, ".cursor", "skills", "sample-skill", "SKILL.md"))).toBe(true);
    expect(existsSync(join(tempDir, ".gemini", "skills", "sample-skill", "SKILL.md"))).toBe(true);
    expect(existsSync(join(tempDir, ".gemini", "config", "skills", "sample-skill", "SKILL.md"))).toBe(true);
  });
});

describe("installed hooks are session and turn reminders, never stop hooks", () => {
  const tools = (): Tool[] => [{ name: "sample-tool", description: "Sample tool", gates: ["shell"] }];
  const harnesses = [
    { id: "claude", events: ["PostToolUse", "PreToolUse", "SessionStart", "UserPromptSubmit"], stop: "Stop", read: () => JSON.parse(readFileSync(join(tempDir, ".claude", "settings.json"), "utf8")).hooks },
    { id: "gemini", events: ["AfterTool", "BeforeAgent", "BeforeTool", "SessionStart"], stop: "AfterAgent", read: () => JSON.parse(readFileSync(join(tempDir, ".gemini", "settings.json"), "utf8")).hooks },
    { id: "antigravity", events: ["PostToolUse", "PreInvocation", "PreToolUse", "SessionStart"], stop: "Stop", read: () => JSON.parse(readFileSync(join(tempDir, ".gemini", "config", "hooks.json"), "utf8"))["mango-tools"] },
  ];

  for (const harness of harnesses) {
    test(`${harness.id} registers the session and per-turn reminder hooks and no ${harness.stop} hook`, async () => {
      const [adapter] = await loadAdapters(TOOLS_ROOT, [harness.id]);
      adapter.install(tools(), true);
      const hooks = harness.read();
      expect(Object.keys(hooks).sort()).toEqual(harness.events);
      expect(hooks).not.toHaveProperty(harness.stop);
    });

    test(`${harness.id} install removes a registered ${harness.stop} hook of mango-tools and keeps the user's`, async () => {
      const [adapter] = await loadAdapters(TOOLS_ROOT, [harness.id]);
      const stale = { type: "command", command: `bun ${join(tempDir, ".config", "mango-tools", "adapters", harness.id, "hooks.ts")}`, timeout: 10 };
      const user = { type: "command", command: "echo user" };
      const file =
        harness.id === "antigravity"
          ? join(tempDir, ".gemini", "config", "hooks.json")
          : join(harness.id === "claude" ? join(tempDir, ".claude") : join(tempDir, ".gemini"), "settings.json");
      mkdirSync(dirname(file), { recursive: true });
      writeFileSync(
        file,
        JSON.stringify(
          harness.id === "antigravity"
            ? { "mango-tools": { [harness.stop]: [stale] }, mine: { [harness.stop]: [user] } }
            : { hooks: { [harness.stop]: [{ hooks: [stale] }, { hooks: [user] }] } },
        ),
      );
      adapter.install(tools(), true);
      adapter.install(tools(), true);
      const written = JSON.parse(readFileSync(file, "utf8"));
      if (harness.id === "antigravity") {
        expect(written.mine[harness.stop]).toEqual([user]);
        expect(written["mango-tools"]).not.toHaveProperty(harness.stop);
      } else {
        expect(written.hooks[harness.stop]).toEqual([{ hooks: [user] }]);
      }
    });
  }

  test("vibe registers session_start, pre_agent and post_tool and no stop-like hook", async () => {
    const [vibe] = await loadAdapters(TOOLS_ROOT, ["vibe"]);
    process.env.VIBE_HOME = join(tempDir, "vibe-home");
    vibe.install(tools(), true);
    const parsed = Bun.TOML.parse(readFileSync(join(tempDir, "vibe-home", "hooks.toml"), "utf8")) as any;
    expect(parsed.hooks.map((hook: any) => hook.type).sort()).toEqual(["post_tool", "pre_agent", "session_start"]);
  });

  test("a Stop event delivered to an already registered hook script does nothing", () => {
    const run = (entry: string, payload: object) =>
      spawnSync(Bun.which("bun")!, [join(TOOLS_ROOT, entry)], { input: JSON.stringify(payload), env: { ...process.env }, encoding: "utf8" });
    for (const [entry, payload] of [
      ["adapters/claude/hooks.ts", { hook_event_name: "Stop", session_id: "s", cwd: tempDir }],
      ["adapters/gemini/hooks.ts", { hook_event_name: "AfterAgent", session_id: "s", cwd: tempDir }],
      ["adapters/antigravity/hooks.ts", { hookEventName: "Stop", conversationId: "s", cwd: tempDir }],
    ] as const) {
      const res = run(entry, payload);
      expect(res.status).toBe(0);
      expect(res.stdout).toBe("");
    }
  });
});

describe("orchestration provider profiles and doctor", () => {
  test("loads all seven orchestration provider profiles and resolves aliases", () => {
    expect(listProviders()).toEqual(["antigravity", "claude", "codex", "cursor", "gemini", "opencode", "vibe"]);
    for (const id of ["antigravity", "claude", "codex", "cursor", "gemini", "opencode", "vibe"]) {
      const resolved = resolveProvider(id);
      expect(resolved.id).toBe(id);
      expect(resolved.profile.launch.length).toBeGreaterThan(0);
      expect(resolved.profile.worktreeLaunch.length).toBeGreaterThan(0);
      expect(resolved.profile.levels.Low.worker.length).toBeGreaterThan(0);
      expect(resolved.profile.levels.Large.worker.length).toBeGreaterThan(0);
    }
    expect(resolveProvider("claude-code").id).toBe("claude");
    expect(resolveProvider("unknown-cli").id).toBe("antigravity");
  });

  test("generates coordinator session prompt using active harness profile", () => {
    const text = orchestration.session!({
      harness: "codex",
      cwd: tempDir,
      model: "gpt-5.4",
      role: undefined,
      mine: {},
    });
    expect(text).toContain("--provider codex");
    expect(text).toContain("gpt-5.4");
  });

  test("worker sessions are told to read and save memory and wiki, and bot workers report to their bot", () => {
    const ctx = { harness: "claude", cwd: tempDir, model: "m", role: undefined, mine: {} };
    process.env.MANGO_PARENT = "155";
    const child = orchestration.session!(ctx);
    for (const expected of ["mango-mem for <path>", "mango-wiki for <path>", "mango-mem set", "mango-wiki set", 'mango send "$MANGO_PARENT"']) expect(child).toContain(expected);
    expect(orchestration.reminder!(ctx)).toContain("save decisions to mango-mem and this task's E2E outcome and lessons to mango-wiki");
    expect(child).toContain("optional helpers");
    expect(child).toContain("Review: review the full diff once");
    expect(child).not.toMatch(/\b(NEVER|ONLY|HYGIENE)\b/);
    delete process.env.MANGO_PARENT;
    process.env.MANGO_BOT = "7";
    const botWorker = orchestration.session!(ctx);
    expect(botWorker).toContain('mango report "$MANGO_BOT"');
    expect(botWorker).toContain("mango-wiki set");
    expect(botWorker).not.toContain("Triage:");
    delete process.env.MANGO_BOT;
    const coordinator = orchestration.session!(ctx);
    expect(coordinator).toContain("Triage:");
    expect(coordinator).not.toMatch(/\b(NEVER|ONLY|HYGIENE)\b/);
  });

  test("doctor requirements fail only if zero provider CLIs are installed", async () => {
    const adapters = await loadAdapters(TOOLS_ROOT);
    const noneChecks = requirements([], adapters);
    expect(noneChecks.filter((c) => c.label !== "bun").every((c) => c.state === "fail")).toBe(true);

    createFakeBin("claude");
    const oneChecks = requirements([], adapters);
    expect(oneChecks.find((c) => c.label === "claude")?.state).toBe("ok");
    expect(oneChecks.find((c) => c.label === "codex")?.state).toBe("warn");
    expect(oneChecks.some((c) => c.state === "fail")).toBe(false);
  });
});

describe("bin.js upfront prerequisite checks", () => {
  test("reports all missing prerequisites together when bun and provider CLIs are absent", () => {
    const result = checkPrerequisites({ entry: "core/setup.ts", args: ["--all"], pathEnv: fakeBin });
    expect(result.ok).toBe(false);
    expect(result.missing.map((item) => item.id)).toEqual(["bun", "provider-cli"]);
    const message = formatPrerequisitesError(result.missing);
    expect(message).toContain("Bun (>= 1.3.0)");
    expect(message).toContain("Coding agent CLI");
    expect(message).toContain("cursor-agent/agent");
  });

  test("reports only missing bun when a supported provider CLI is present", () => {
    createFakeBin("codex");
    const result = checkPrerequisites({ entry: "core/setup.ts", args: ["--all"], pathEnv: fakeBin });
    expect(result.ok).toBe(false);
    expect(result.missing.map((item) => item.id)).toEqual(["bun"]);
  });

  test("reports missing provider CLI when bun meets version requirement", () => {
    createFakeBin("bun");
    const result = checkPrerequisites({
      entry: "core/setup.ts",
      args: ["--all"],
      pathEnv: fakeBin,
      bunVersion: "1.4.4",
    });
    expect(result.ok).toBe(false);
    expect(result.missing.map((item) => item.id)).toEqual(["provider-cli"]);
  });

  test("reports outdated bun version together with missing provider CLI", () => {
    createFakeBin("bun");
    const result = checkPrerequisites({
      entry: "core/setup.ts",
      args: ["--all"],
      pathEnv: fakeBin,
      bunVersion: "1.2.9",
    });
    expect(result.ok).toBe(false);
    expect(result.missing.map((item) => item.id)).toEqual(["bun", "provider-cli"]);
    expect(formatPrerequisitesError(result.missing)).toContain("found 1.2.9");
  });

  test("allows doctor to run when bun is present even if zero provider CLIs are installed", () => {
    createFakeBin("bun");
    const result = checkPrerequisites({
      entry: "core/setup.ts",
      args: ["--doctor"],
      pathEnv: fakeBin,
      bunVersion: "1.4.4",
    });
    expect(result.ok).toBe(true);
    expect(result.missing).toEqual([]);
  });

  test("bin.js CLI prints all missing prerequisites together under Node when PATH is empty", () => {
    if (!NODE_BIN) return;
    const run = spawnSync(NODE_BIN, [join(TOOLS_ROOT, "bin.js"), "--all"], {
      env: { HOME: tempDir, PATH: fakeBin },
      encoding: "utf8",
    });
    expect(run.status).toBe(1);
    expect(run.stderr).toContain("mango-tools: missing prerequisites:");
    expect(run.stderr).toContain("Bun (>= 1.3.0)");
    expect(run.stderr).toContain("Coding agent CLI");
  });
});