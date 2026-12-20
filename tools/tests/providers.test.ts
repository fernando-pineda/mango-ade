import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, dirname, join } from "node:path";
import { canonicalAdapter, detectedAdapters, discoverAdapterIds, loadAdapters } from "../adapters/registry.ts";
import { TOOL_KINDS as OPENCODE_TOOL_KINDS, callInfo as opencodeCallInfo } from "../adapters/opencode/hooks.ts";
import { spawnSync } from "node:child_process";
import { checkPrerequisites, formatPrerequisitesError } from "../bin.js";
import { requirements } from "../core/doctor.ts";
import type { Tool } from "../core/tools.ts";
import orchestration, { availableProviders, listProviders, resolveProvider } from "../mango-orchestration/tool.ts";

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

  test("opencode adapter installs the hooks plugin, reports it in checks, and removes only its own plugin", async () => {
    createFakeBin("opencode");
    const [opencode] = await loadAdapters(TOOLS_ROOT, ["opencode"]);
    const tools = sampleTools();
    const configRoot = join(tempDir, ".config", "opencode");
    const pluginFile = join(configRoot, "plugins", "mango-tools", "index.ts");
    const sibling = join(configRoot, "plugins", "other", "index.ts");
    const hookScript = join(tempDir, ".config", "mango-tools", "adapters", "opencode", "hooks.ts");
    mkdirSync(dirname(sibling), { recursive: true });
    mkdirSync(dirname(hookScript), { recursive: true });
    writeFileSync(sibling, "// other\n");
    writeFileSync(hookScript, "// hooks\n");
    writeFileSync(join(configRoot, "opencode.json"), "{}");

    opencode.install(tools, true);
    expect(existsSync(pluginFile)).toBe(true);
    const pluginText = readFileSync(pluginFile, "utf8");
    expect(pluginText).toContain("mango-tools");
    expect(pluginText).toContain("hooks.ts");
    expect(pluginText).not.toContain(tempDir);
    expect(opencode.checks(tools).find((check) => check.label === "OpenCode hooks")?.state).toBe("ok");
    expect(opencode.checks(tools).find((check) => check.label === "OpenCode skills")?.state).toBe("ok");

    opencode.install([], false);
    expect(existsSync(pluginFile)).toBe(false);
    expect(existsSync(sibling)).toBe(true);
    expect(existsSync(join(configRoot, "opencode.json"))).toBe(true);
    expect(opencode.checks(tools).find((check) => check.label === "OpenCode hooks")?.state).toBe("fail");
  });

  test("opencode uninstall prunes the plugin, skill and config dirs it created", async () => {
    createFakeBin("opencode");
    const [opencode] = await loadAdapters(TOOLS_ROOT, ["opencode"]);
    opencode.install(sampleTools(), true);
    expect(existsSync(join(tempDir, ".config", "opencode", "plugins", "mango-tools", "index.ts"))).toBe(true);
    opencode.install([], false);
    expect(existsSync(join(tempDir, ".config", "opencode", "plugins"))).toBe(false);
    expect(existsSync(join(tempDir, ".config", "opencode", "skills"))).toBe(false);
    expect(existsSync(join(tempDir, ".config", "opencode"))).toBe(false);
  });

  test("opencode hook handler maps tool kinds and respects the XDG config root", () => {
    expect(OPENCODE_TOOL_KINDS.bash).toBe("shell");
    expect(OPENCODE_TOOL_KINDS.shell).toBe("shell");
    expect(OPENCODE_TOOL_KINDS.read_file).toBe("read");
    expect(OPENCODE_TOOL_KINDS.apply_patch).toBe("edit");
    expect(OPENCODE_TOOL_KINDS.write_file).toBe("write");
    expect(OPENCODE_TOOL_KINDS.list).toBe("search");
    expect(opencodeCallInfo({ tool_name: "mcp.fs.read", tool_input: { filePath: "/tmp/a" }, cwd: tempDir })).toMatchObject({
      kind: "read",
      name: "mcp.fs.read",
      path: "/tmp/a",
      harnessPath: false,
    });
    expect(opencodeCallInfo({ tool_name: "bash", cwd: join(tempDir, ".config", "opencode") })).toMatchObject({ kind: "shell", path: "", harnessPath: false });
    expect(opencodeCallInfo({ tool_name: "read", tool_input: { path: join(tempDir, ".config", "opencode", "opencode.json") }, cwd: "/" })?.harnessPath).toBe(true);
    expect(opencodeCallInfo({ tool_name: "read", tool_input: { path: join(tempDir, ".config", "opencode-bak", "x") }, cwd: "/" })?.harnessPath).toBe(false);
    expect(opencodeCallInfo({ tool_name: "read", tool_input: { path: "/repo/skills/x/SKILL.md" }, cwd: "/" })?.harnessPath).toBe(true);
    expect(opencodeCallInfo({ tool_input: {} })).toBeUndefined();
  });

  test("opencode hooks script dispatches session events and ignores unknown events", () => {
    mkdirSync(join(tempDir, ".config", "mango-tools"), { recursive: true });
    writeFileSync(join(tempDir, ".config", "mango-tools", "tools.json"), JSON.stringify({ "mango-orchestration": "on" }));
    const run = (payload: object) =>
      spawnSync(Bun.which("bun")!, [join(TOOLS_ROOT, "adapters", "opencode", "hooks.ts")], {
        input: JSON.stringify(payload),
        env: { ...process.env },
        encoding: "utf8",
      });
    const session = run({ hook_event_name: "session", session_id: "oc-test", cwd: tempDir, model: "provider/model" });
    expect(session.status, session.stderr).toBe(0);
    expect(JSON.parse(session.stdout).message).toContain("mango-orchestration:");
    expect(existsSync(join(tempDir, ".local", "state", "mango-tools", "conversations", "oc-test.json"))).toBe(true);
    const before = run({ hook_event_name: "before", session_id: "oc-test", cwd: tempDir, tool_name: "bash", tool_input: { command: "ls" } });
    expect(before.status, before.stderr).toBe(0);
    expect(JSON.parse(before.stdout)).toEqual({ verdict: "ask" });
    const ignored = run({ hook_event_name: "Stop", session_id: "oc-stop", cwd: tempDir });
    expect(ignored.status).toBe(0);
    expect(ignored.stdout).toBe("");
    expect(existsSync(join(tempDir, ".local", "state", "mango-tools", "conversations", "oc-stop.json"))).toBe(false);
  });

  test("opencode plugin keeps inbox notes for the current turn and clears them on the next user turn", async () => {
    process.env.PATH = [fakeBin, dirname(Bun.which("bun")!)].join(delimiter);
    const hookFile = join(tempDir, ".config", "mango-tools", "adapters", "opencode", "hooks.ts");
    mkdirSync(dirname(hookFile), { recursive: true });
    writeFileSync(
      hookFile,
      `const input = JSON.parse(await Bun.stdin.text());
if (input.hook_event_name === "session") console.log(JSON.stringify({ message: "session prompt" }));
else if (input.hook_event_name === "invocation") console.log(JSON.stringify({ message: "turn reminder" }));
else if (input.hook_event_name === "after") console.log(JSON.stringify({ message: "inbox note" }));
else console.log(JSON.stringify({}));
`,
    );
    const source = readFileSync(join(TOOLS_ROOT, "adapters", "opencode", "plugin.ts"), "utf8").replace(
      'import { Plugin } from "@opencode/plugin";',
      "const Plugin = { define: (plugin: any) => plugin };",
    );
    const moduleFile = join(tempDir, "plugin-test.ts");
    writeFileSync(moduleFile, source);
    const plugin = (await import(moduleFile)).default;

    const hooks: Record<string, (event: any) => Promise<void> | void> = {};
    await plugin.setup({
      location: { directory: tempDir },
      session: {
        get: async () => ({ location: { directory: tempDir } }),
        hook: async (name: string, callback: any) => {
          hooks[`session.${name}`] = callback;
        },
      },
      tool: {
        hook: async (name: string, callback: any) => {
          hooks[`tool.${name}`] = callback;
        },
      },
    });
    const context = async () => {
      const event = { sessionID: "ses", model: { providerID: "p", id: "m" }, system: [] as any[] };
      await hooks["session.context"](event);
      return event.system.map((part: any) => part.text);
    };

    const first = await context();
    expect(first).toEqual(["session prompt", "turn reminder"]);
    await hooks["tool.execute.after"]({ sessionID: "ses", tool: "bash", input: {} });
    expect(await context()).toEqual(["session prompt", "turn reminder", "inbox note"]);
    await hooks["session.prompt"]({ sessionID: "ses" });
    const nextTurn = await context();
    expect(nextTurn).toEqual(["session prompt", "turn reminder"]);
    expect(nextTurn).not.toContain("inbox note");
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
      ["adapters/opencode/hooks.ts", { hook_event_name: "Stop", session_id: "s", cwd: tempDir }],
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

  test("generates coordinator session prompt using active harness profile", async () => {
    createFakeBin("codex");
    const text = await orchestration.session!({
      harness: "codex",
      cwd: tempDir,
      model: "gpt-5.4",
      role: undefined,
      mine: {},
    });
    expect(text).toContain("--provider codex");
    expect(text).toContain("gpt-5.4");
  });

  test("worker sessions are told to read and save memory and wiki, and bot workers report to their bot", async () => {
    const ctx = { harness: "claude", cwd: tempDir, model: "m", role: undefined, mine: {} };
    process.env.MANGO_PARENT = "155";
    const child = await orchestration.session!(ctx);
    for (const expected of ["mango-mem for <path>", "mango-wiki for <path>", "mango-mem set", "mango-wiki set", 'mango send "$MANGO_PARENT"']) expect(child).toContain(expected);
    expect(orchestration.reminder!(ctx)).toContain("save decisions to mango-mem and this task's E2E outcome and lessons to mango-wiki");
    expect(child).toContain("optional helpers");
    expect(child).toContain("Review: review the full diff once");
    expect(child).not.toMatch(/\b(NEVER|ONLY|HYGIENE)\b/);
    delete process.env.MANGO_PARENT;
    process.env.MANGO_BOT = "7";
    const botWorker = await orchestration.session!(ctx);
    expect(botWorker).toContain('mango report "$MANGO_BOT"');
    expect(botWorker).toContain("mango-wiki set");
    expect(botWorker).not.toContain("Triage:");
    delete process.env.MANGO_BOT;
    const coordinator = await orchestration.session!(ctx);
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

describe("orchestration worker auto-selection", () => {
  const coordinator = (harness: string) => orchestration.session!({ harness, cwd: tempDir, model: "m", role: undefined, mine: {} }) as Promise<string>;

  test("only antigravity installed keeps antigravity workers", async () => {
    createFakeBin("agy");
    expect(await availableProviders()).toEqual(["antigravity"]);
    const text = await coordinator("antigravity");
    expect(text).toContain("Workers run on antigravity");
    expect(text).toContain("-- agy --model");
  });

  test("antigravity and claude installed send workers to claude even from an antigravity coordinator", async () => {
    createFakeBin("agy");
    createFakeBin("claude");
    expect(await availableProviders()).toEqual(["claude", "antigravity"]);
    const text = await coordinator("antigravity");
    expect(text).toContain("Workers run on claude");
    expect(text).toContain("--provider claude-code");
    expect(text).toContain("default gemini-4-neon-high");
    expect(text).not.toContain("-- agy --model");
    expect(text).not.toContain("Low gemini-4-hydrogen-high");
  });

  test("codex only picks codex workers for any coordinator harness", async () => {
    createFakeBin("codex");
    expect(await availableProviders()).toEqual(["codex"]);
    for (const harness of ["antigravity", "claude"]) expect(await coordinator(harness)).toContain("Workers run on codex");
  });

  test("no provider installed falls back to the coordinator's own profile", async () => {
    expect(await availableProviders()).toEqual([]);
    expect(await coordinator("claude")).toContain("Workers run on claude");
    expect(await coordinator("unknown-cli")).toContain("Workers run on antigravity");
  });

  test("providers disabled in Mango's providers.toml are skipped", async () => {
    createFakeBin("agy");
    createFakeBin("claude");
    mkdirSync(join(tempDir, ".config", "mango"), { recursive: true });
    writeFileSync(join(tempDir, ".config", "mango", "providers.toml"), '[[provider]]\nid = "claude-code"\nenabled = false\n\n[[provider]]\nid = "antigravity"\nenabled = true\n');
    expect(await availableProviders()).toEqual(["antigravity"]);
    expect(await coordinator("claude")).toContain("Workers run on antigravity");
  });

  test("a malformed Mango providers.toml is ignored like the daemon does", async () => {
    createFakeBin("claude");
    mkdirSync(join(tempDir, ".config", "mango"), { recursive: true });
    writeFileSync(join(tempDir, ".config", "mango", "providers.toml"), "[[provider\n");
    expect(await availableProviders()).toEqual(["claude"]);
  });
});

describe("orchestration user roster override", () => {
  const rosterPath = () => join(tempDir, ".config", "mango-tools", "orchestration.json");
  const writeRoster = (value: unknown) => {
    mkdirSync(dirname(rosterPath()), { recursive: true });
    writeFileSync(rosterPath(), typeof value === "string" ? value : JSON.stringify(value));
  };
  const roster = {
    levels: {
      Low: { worker: "mango session new --name <task> --cwd <worktree> -- mycli --profile cheap", reviewer: "reviewer-cheap", subagents: "none" },
      Large: { when: "design or risky work", worker: "mango session new --name <task> --cwd <worktree> -- mycli --profile strong", reviewer: "reviewer-strong" },
      Cyber: { when: "security work at any size", worker: "mango session new --name <task> --cwd <worktree> -- mycli --profile cyber", reviewer: "reviewer-cyber" },
    },
    advisor: "my-advisor",
    subagent: "the helpers named in your roster",
    rules: ["Custom rule: never use the legacy CLI."],
  };
  const builtIn = /agy|gemini-4|claude-sonnet-5-5|claude-opus-5-5|gpt-5\.4|Workers run on|invoke_subagent/;
  const ctx = (harness: string) => ({ harness, cwd: tempDir, model: "m", role: undefined, mine: {} });

  beforeEach(() => {
    for (const bin of ["agy", "claude", "codex"]) createFakeBin(bin);
    writeRoster(roster);
  });

  for (const harness of ["antigravity", "claude"]) {
    test(`${harness} coordinator emits only the user's roster`, async () => {
      const text = (await orchestration.session!(ctx(harness))) as string;
      expect(text).toContain("Triage: <Low|Large|Cyber>");
      expect(text).toContain("Low: one obvious change in one place.");
      expect(text).toContain("Cyber: security work at any size.");
      expect(text).toContain("worker `mango session new --name <task> --cwd <worktree> -- mycli --profile cyber`; reviewer reviewer-cyber");
      expect(text).toContain("Advisor: my-advisor");
      expect(text).toContain("- Custom rule: never use the legacy CLI.");
      expect(text).toContain("~/.config/mango-tools/orchestration.json");
      expect(text).not.toMatch(builtIn);
    });

    test(`${harness} orchestrator and bot workers get the user's roster without launch commands`, async () => {
      for (const [key, value] of [["MANGO_PARENT", "155"], ["MANGO_BOT", "7"]]) {
        process.env[key] = value;
        let text: string;
        try {
          text = (await orchestration.session!(ctx(harness))) as string;
        } finally {
          delete process.env[key];
        }
        expect(text).toContain("single-session worker");
        expect(text).toContain("follow the roster's planner/reviewer setup (the helpers named in your roster)");
        expect(text).toContain("Do not spawn nested `mango session new` sessions");
        expect(text).toContain("Cyber: reviewer reviewer-cyber");
        expect(text).toContain("- Custom rule: never use the legacy CLI.");
        expect(text).not.toContain("mycli --profile");
        expect(text).not.toContain("Triage:");
        expect(text).not.toMatch(builtIn);
      }
    });
  }

  test("a roster with only rules keeps the default levels and drops built-in models", async () => {
    writeRoster({ rules: ["Only my rule."] });
    const text = (await orchestration.session!(ctx("antigravity"))) as string;
    expect(text).toContain("Triage: <Low|Medium|Large>");
    expect(text).toContain("- Only my rule.");
    expect(text).not.toContain("Roster (");
    expect(text).not.toMatch(builtIn);
  });

  test("a single-level roster renders a unified worker setup without triage and keeps reminders generic", async () => {
    const singleRoster = {
      levels: {
        Main: {
          worker: "mango session new --name <task> --cwd <worktree> -- opencode --model main",
          reviewer: "reviewer-main",
          subagents: "planner and reviewer subagents",
        },
      },
      advisor: "single-advisor",
      subagent: "the planner and reviewer helpers",
      rules: ["Single rule."],
    };
    writeRoster(singleRoster);
    const text = (await orchestration.session!(ctx("opencode"))) as string;
    expect(text).toContain("single unified worker setup (no triage)");
    expect(text).not.toContain("Triage:");
    expect(text).not.toContain("Triage fast and");
    expect(text).toContain("worker `mango session new --name <task> --cwd <worktree> -- opencode --model main`; reviewer reviewer-main; subagents planner and reviewer subagents");
    expect(text).toContain("Advisor: single-advisor");
    expect(text).toContain("- Single rule.");
    expect(text).not.toMatch(builtIn);
    const rem = orchestration.reminder!(ctx("opencode"));
    expect(rem).toContain("single unified worker setup (no triage)");
    expect(rem).toContain("one worker session");
    expect(rem).not.toContain("OpenCode");
    expect(rem).not.toContain("Triage:");
    expect(orchestration.checks!()[0]).toMatchObject({ state: "ok", detail: "~/.config/mango-tools/orchestration.json (levels: Main)" });

    for (const [key, value] of [["MANGO_PARENT", "155"], ["MANGO_BOT", "7"]]) {
      process.env[key] = value;
      let worker: string;
      let workerReminder: string;
      try {
        worker = (await orchestration.session!(ctx("opencode"))) as string;
        workerReminder = orchestration.reminder!(ctx("opencode"));
      } finally {
        delete process.env[key];
      }
      expect(worker).toContain("single-session worker");
      expect(worker).toContain("follow the roster's planner/reviewer setup (the planner and reviewer helpers)");
      expect(worker).toContain("review the plan and the full final diff");
      expect(worker).toContain("Do not spawn nested `mango session new` sessions");
      expect(worker).toContain("Main: reviewer reviewer-main; subagents planner and reviewer subagents");
      expect(worker).not.toContain("mango session new --name");
      expect(worker).not.toContain("Triage:");
      expect(workerReminder).toContain("planner/reviewer flow");
      expect(workerReminder).not.toContain("Triage:");
    }
  });

  test("multi-level rosters keep triage prompts and reminders, and malformed rosters fall back safely", async () => {
    const text = (await orchestration.session!(ctx("claude"))) as string;
    expect(text).toContain("Triage: <Low|Large|Cyber>");
    expect(text).toContain("Triage fast and delegate immediately");
    expect(orchestration.reminder!(ctx("claude"))).toContain("Triage: <level>");
    process.env.MANGO_PARENT = "155";
    try {
      const worker = (await orchestration.session!(ctx("claude"))) as string;
      expect(worker).toContain("follow the roster's planner/reviewer setup");
      expect(orchestration.reminder!(ctx("claude"))).toContain("planner/reviewer flow");
    } finally {
      delete process.env.MANGO_PARENT;
    }
    writeRoster("{ not json");
    const rem = orchestration.reminder!(ctx("claude"));
    expect(rem).toContain("Triage: <level>");
    expect(rem).not.toContain("OpenCode");
  });

  test("an invalid roster file is reported by the session and fails the doctor check", async () => {
    writeRoster("{ not json");
    const text = (await orchestration.session!(ctx("claude"))) as string;
    expect(text).toStartWith("mango-orchestration: cannot read ~/.config/mango-tools/orchestration.json");
    expect(text).not.toMatch(builtIn);
    expect(orchestration.checks!()[0].state).toBe("fail");
    writeRoster(roster);
    expect(orchestration.checks!()[0]).toMatchObject({ state: "ok", detail: "~/.config/mango-tools/orchestration.json (levels: Low, Large, Cyber)" });
  });

  for (const [bad, problem] of [
    [[1, 2], "expected a JSON object"],
    [{ rules: "x" }, "rules must be an array of strings"],
    [{ rules: [1] }, "rules must be an array of strings"],
    [{ levels: "abc" }, "levels must be an object keyed by level name"],
    [{ levels: [1, 2] }, "levels must be an object keyed by level name"],
    [{ levels: { Low: null } }, "levels.Low must be an object"],
    [{ levels: { Low: "str" } }, "levels.Low must be an object"],
    [{ levels: { Low: { when: 7 } } }, "levels.Low.when must be a string"],
    [{ advisor: 3 }, "advisor must be a string"],
  ] as const) {
    test(`a roster shaped like ${JSON.stringify(bad)} is reported, never thrown`, async () => {
      writeRoster(bad);
      for (const env of [{}, { MANGO_PARENT: "155" }]) {
        Object.assign(process.env, env);
        let text: string;
        try {
          text = (await orchestration.session!(ctx("claude"))) as string;
        } finally {
          clearMangoEnv();
        }
        expect(text).toBe(`mango-orchestration: cannot read ~/.config/mango-tools/orchestration.json: ${problem}. Fix the file (\`mango-tools --doctor\` checks it); no orchestration roster applies until then.`);
      }
      expect(orchestration.checks!()[0]).toMatchObject({ state: "fail", detail: `~/.config/mango-tools/orchestration.json: ${problem}` });
    });
  }

  test("the session hook dispatch delivers the awaited roster text", async () => {
    mkdirSync(join(tempDir, ".config", "mango-tools"), { recursive: true });
    writeFileSync(join(tempDir, ".config", "mango-tools", "tools.json"), JSON.stringify({ "mango-orchestration": "on" }));
    const script = join(tempDir, "session.ts");
    writeFileSync(
      script,
      `import { handle } from ${JSON.stringify(join(TOOLS_ROOT, "core", "dispatch.ts"))};\n` +
        `console.log(JSON.stringify(await handle({ type: "session", harness: "antigravity", conversation: "roster", cwd: ${JSON.stringify(tempDir)}, model: "m" })));\n`,
    );
    const run = spawnSync(Bun.which("bun")!, [script], { env: { ...process.env }, encoding: "utf8" });
    expect(run.status, run.stderr).toBe(0);
    const result = JSON.parse(run.stdout);
    expect(existsSync(join(tempDir, ".local", "state", "mango-tools", "conversations", "roster.json"))).toBe(true);
    expect(result.message).toStartWith("mango-orchestration: classify every task");
    expect(result.message).toContain("mycli --profile cyber");
    expect(result.message).not.toMatch(builtIn);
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