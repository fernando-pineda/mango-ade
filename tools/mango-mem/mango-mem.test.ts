import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const sandbox = mkdtempSync(join(tmpdir(), "mango-mem-test-"));
const xdgConfig = join(sandbox, "config");
const xdgCache = join(sandbox, "cache");
const xdgState = join(sandbox, "state");
const repoDir = join(sandbox, "repo");
const wtDir = join(sandbox, "repo-wt");
const otherDir = join(sandbox, "non-git");

process.env.XDG_CONFIG_HOME = xdgConfig;
process.env.XDG_CACHE_HOME = xdgCache;
process.env.XDG_STATE_HOME = xdgState;

const lib = await import("./lib.ts");
const cli = await import("./cli.ts");
const pathsMod = await import("../core/paths.ts");
const toolsMod = await import("../core/tools.ts");
const dispatchMod = await import("../core/dispatch.ts");

function runGit(cwd: string, ...args: string[]) {
  const res = Bun.spawnSync(["git", ...args], { cwd, stderr: "pipe", stdout: "pipe" });
  if (res.exitCode !== 0) throw new Error(`git ${args.join(" ")} failed: ${res.stderr.toString()}`);
}

function runCli(args: string[], opts: { cwd?: string; stdin?: string } = {}) {
  const res = Bun.spawnSync(["bun", join(import.meta.dir, "cli.ts"), ...args], {
    cwd: opts.cwd ?? repoDir,
    stdin: opts.stdin !== undefined ? Buffer.from(opts.stdin) : undefined,
    env: { ...process.env, XDG_CONFIG_HOME: xdgConfig, XDG_CACHE_HOME: xdgCache, XDG_STATE_HOME: xdgState },
    stdout: "pipe",
    stderr: "pipe",
  });
  return { code: res.exitCode, out: res.stdout.toString(), err: res.stderr.toString() };
}

beforeAll(() => {
  mkdirSync(join(repoDir, "apps/desktop/src/tabs"), { recursive: true });
  mkdirSync(join(repoDir, "crates/mango-bots/src"), { recursive: true });
  mkdirSync(otherDir, { recursive: true });
  writeFileSync(join(repoDir, "apps/desktop/src/tabs/tab-strip.tsx"), "export {}\n");
  writeFileSync(join(repoDir, "crates/mango-bots/src/lib.rs"), "pub fn ok() {}\n");
  runGit(repoDir, "init", "-b", "main");
  runGit(repoDir, "config", "user.email", "test@example.com");
  runGit(repoDir, "config", "user.name", "Test");
  runGit(repoDir, "add", ".");
  runGit(repoDir, "commit", "-m", "init");
  runGit(repoDir, "worktree", "add", "-b", "wt-branch", wtDir, "main");
});

afterAll(() => {
  rmSync(sandbox, { recursive: true, force: true });
});

describe("mango-mem id validation and security", () => {
  test("normalizes valid flat and nested ids", () => {
    expect(lib.normalizeId("deploy-flow")).toBe("deploy-flow");
    expect(lib.normalizeId("deploy-flow.md")).toBe("deploy-flow");
    expect(lib.normalizeId("./deploy/vps.md")).toBe("deploy/vps");
    expect(lib.normalizeId("decisions\\ui")).toBe("decisions/ui");
  });

  test("rejects traversal, absolute, hidden, and reserved ids", () => {
    for (const bad of ["", "../escape", "a/../b", "/etc/passwd", "~/x", "MEMORY", "memory.md", ".hidden", "a/.b", "a//b", "a/"]) {
      expect(() => lib.normalizeId(bad)).toThrow(lib.MemError);
    }
  });

  test("rejects symlink escaping the memory bucket", () => {
    const info = lib.bucketInfo({ cwd: repoDir });
    mkdirSync(info.dir, { recursive: true });
    const outside = join(sandbox, "outside");
    mkdirSync(outside, { recursive: true });
    symlinkSync(outside, join(info.dir, "link"));
    expect(() => lib.setMemory({ id: "link/evil", body: "x", description: "x", cwd: repoDir })).toThrow(lib.MemError);
    rmSync(join(info.dir, "link"));
  });
});

describe("mango-mem CRUD, backward compatibility, and index ordering", () => {
  test("reads legacy frontmatter with metadata.type and preserves metadata on update", () => {
    const info = lib.bucketInfo({ cwd: repoDir });
    mkdirSync(info.dir, { recursive: true });
    const legacy = `---\nname: legacy-state\ndescription: "Legacy memory"\nmetadata:\n  node_type: memory\n  type: reference\n  modified: 2026-01-01T00:00:00.000Z\n---\n\nOriginal legacy body.\n`;
    writeFileSync(join(info.dir, "legacy-state.md"), legacy);
    writeFileSync(join(info.dir, "plain-note.md"), "# Plain Heading\n\nPlain body text.\n");

    const rec = lib.getMemory("legacy-state", { cwd: repoDir });
    expect(rec?.type).toBe("reference");
    expect(rec?.metadata?.node_type).toBe("memory");

    const plain = lib.getMemory("plain-note", { cwd: repoDir });
    expect(plain?.description).toBe("Plain Heading");
    expect(plain?.type).toBe("project");

    const updated = lib.setMemory({ id: "legacy-state", paths: ["crates/mango-bots/**"], cwd: repoDir });
    expect(updated.body).toBe("Original legacy body.");
    expect(updated.metadata?.node_type).toBe("memory");
    expect(updated.metadata?.modified).not.toBe("2026-01-01T00:00:00.000Z");
    expect(updated.paths).toEqual(["crates/mango-bots/**"]);
  });

  test("creates nested memories, orders wide before scoped in MEMORY.md, and cleans empty dirs on rm", () => {
    lib.setMemory({
      id: "ui/tabs",
      body: "Use shadcn Input and Button in browser toolbar.",
      description: "Desktop tab and browser toolbar rules",
      type: "feedback",
      paths: ["apps/desktop/src/tabs/**", "apps/desktop/src/display/**"],
      cwd: repoDir,
    });
    lib.setMemory({
      id: "decisions",
      body: "Always run E2E in Daytona.",
      description: "Global repo decisions",
      type: "project",
      cwd: repoDir,
    });
    lib.setMemory({
      id: "prefs/style",
      body: "No emojis in replies.",
      description: "Owner communication preferences",
      type: "user",
      global: true,
    });

    const info = lib.bucketInfo({ cwd: repoDir });
    const indexText = readFileSync(info.index, "utf8");
    const lines = indexText.trim().split("\n");
    const wideIdx = lines.findIndex((l) => l.includes("(decisions.md)"));
    const scopedIdx = lines.findIndex((l) => l.includes("(ui/tabs.md)"));
    expect(wideIdx).toBeGreaterThanOrEqual(0);
    expect(scopedIdx).toBeGreaterThan(wideIdx);
    expect(lines[scopedIdx]).toContain("`apps/desktop/src/tabs/**, apps/desktop/src/display/**`");
    expect(lib.listMemories({ cwd: repoDir }).some((m) => m.id.toUpperCase() === "MEMORY")).toBe(false);

    lib.setMemory({ id: "temp/sub/note", body: "transient", description: "transient", cwd: repoDir });
    lib.removeMemory("temp/sub/note", { cwd: repoDir });
    expect(existsSync(join(info.dir, "temp"))).toBe(false);
  });
});

describe("mango-mem path matching and worktree sharing", () => {
  test("matches file, directory, ancestor directory, repo-relative from subdir, and worktree", () => {
    const fileRes = lib.memoriesFor(["apps/desktop/src/tabs/tab-strip.tsx"], { cwd: repoDir });
    expect(fileRes.results.filter((r) => r.match === "path").map((r) => r.id)).toEqual(["ui/tabs"]);
    expect(fileRes.results.filter((r) => r.match === "wide").map((r) => r.id)).toContain("decisions");
    expect(fileRes.results.filter((r) => r.match === "wide").map((r) => r.id)).toContain("prefs/style");

    const dirRes = lib.memoriesFor(["apps/desktop/src/tabs"], { cwd: repoDir });
    expect(dirRes.results.filter((r) => r.match === "path").map((r) => r.id)).toEqual(["ui/tabs"]);

    const ancestorRes = lib.memoriesFor(["apps/desktop"], { cwd: repoDir });
    expect(ancestorRes.results.filter((r) => r.match === "path").map((r) => r.id)).toEqual(["ui/tabs"]);

    const fromSubdir = lib.memoriesFor(["apps/desktop/src/tabs/tab-strip.tsx"], { cwd: join(repoDir, "crates/mango-bots") });
    expect(fromSubdir.results.filter((r) => r.match === "path").map((r) => r.id)).toEqual(["ui/tabs"]);

    const fromWt = lib.memoriesFor(["apps/desktop/src/tabs/tab-strip.tsx"], { cwd: wtDir });
    expect(fromWt.results.filter((r) => r.match === "path").map((r) => r.id)).toEqual(["ui/tabs"]);

    const noGlobal = lib.memoriesFor(["apps/desktop/src/tabs/tab-strip.tsx"], { cwd: repoDir, includeGlobal: false });
    expect(noGlobal.results.some((r) => r.scope === "global")).toBe(false);
  });

  test("search supports plain text, regex, and type filter", () => {
    const plain = lib.searchMemories("Daytona", { cwd: repoDir });
    expect(plain.map((h) => h.id)).toEqual(["decisions"]);

    const regex = lib.searchMemories("shadcn|emoji", { cwd: repoDir, regex: true });
    expect(regex.map((h) => h.id).sort()).toEqual(["prefs/style", "ui/tabs"]);

    const typed = lib.searchMemories("shadcn|emoji", { cwd: repoDir, regex: true, type: "feedback" });
    expect(typed.map((h) => h.id)).toEqual(["ui/tabs"]);
  });
});

describe("mango-mem CLI", () => {
  test("supports set via stdin, repeatable --path with braces, get, for, ls, rm, and exit codes", () => {
    const setRes = runCli(
      ["set", "ops/ci", "-d", "CI notes", "-t", "reference", "-p", "apps/{desktop,mobile}/**", "--stdin"],
      { stdin: "Use Daytona for Linux E2E.\n" },
    );
    expect(setRes.code).toBe(0);
    expect(setRes.out).toContain("saved ops/ci");

    const getRes = runCli(["get", "ops/ci", "--json"]);
    expect(getRes.code).toBe(0);
    const parsed = JSON.parse(getRes.out);
    expect(parsed[0].paths).toEqual(["apps/{desktop,mobile}/**"]);

    const forRes = runCli(["for", "apps/desktop/src/tabs/tab-strip.tsx", "--json"]);
    expect(forRes.code).toBe(0);
    const matches = JSON.parse(forRes.out);
    expect(matches.filter((m: { match: string }) => m.match === "path").map((m: { id: string }) => m.id)).toContain("ops/ci");

    expect(runCli(["get", "does-not-exist"]).code).toBe(1);
    expect(runCli(["set", "../bad", "x", "-d", "x"]).code).toBe(2);
    expect(runCli(["ls", "--global", "--project", repoDir]).code).toBe(2);
    expect(runCli(["rm", "ops/ci"]).code).toBe(0);
    expect(runCli(["rm", "ops/ci"]).code).toBe(1);
  });
});

describe("bun-tools mem helpers, undo, and legacy migration", () => {
  test("mem.set and undo revert both memory file and MEMORY.md and mark turn saved", async () => {
    const bunLib = await import("../bun-tools/lib.ts");
    const started = Date.now();
    const rec = await bunLib.mem.set("undo-check", "initial body", { description: "undo test", cwd: repoDir, quiet: true });
    expect(existsSync(rec.file)).toBe(true);
    expect(pathsMod.wasMemorySavedSince([lib.bucketInfo({ cwd: repoDir }).dir], started)).toBe(true);

    await bunLib.undo(1, { quiet: true });
    expect(existsSync(rec.file)).toBe(false);
    expect(readFileSync(lib.bucketInfo({ cwd: repoDir }).index, "utf8")).not.toContain("undo-check.md");
  });

  test("selection() maps legacy memory-md to mango-mem and Stop hook respects marker", async () => {
    toolsMod.select({ "bun-tools": "on", "memory-md": "on" });
    expect(toolsMod.selection()["mango-mem"]).toBe("on");
    expect(toolsMod.canonicalTool("memory-md")).toBe("mango-mem");

    const convId = `conv-${Date.now()}`;
    await dispatchMod.handle({
      type: "invocation",
      harness: "antigravity",
      conversation: convId,
      cwd: repoDir,
      model: "test",
      turnStart: true,
      response: () => "",
    });
    for (let i = 0; i < 3; i++) {
      await dispatchMod.handle({
        type: "after",
        harness: "antigravity",
        conversation: convId,
        cwd: repoDir,
        model: "test",
        call: { kind: "shell", name: "run", command: "mango-tools run test", path: "", harnessPath: false },
        response: () => "",
      });
    }
    const blocked = await dispatchMod.handle({
      type: "stop",
      harness: "antigravity",
      conversation: convId,
      cwd: repoDir,
      model: "test",
      canContinue: true,
      response: () => "",
    });
    expect(blocked.continue).toContain("mango-mem:");

    await dispatchMod.handle({
      type: "invocation",
      harness: "antigravity",
      conversation: convId,
      cwd: repoDir,
      model: "test",
      turnStart: true,
      response: () => "",
    });
    lib.setMemory({ id: "saved-this-turn", body: "saved", description: "saved", cwd: repoDir });
    for (let i = 0; i < 3; i++) {
      await dispatchMod.handle({
        type: "after",
        harness: "antigravity",
        conversation: convId,
        cwd: repoDir,
        model: "test",
        call: { kind: "shell", name: "run", command: "mango-tools run test", path: "", harnessPath: false },
        response: () => "",
      });
    }
    const allowed = await dispatchMod.handle({
      type: "stop",
      harness: "antigravity",
      conversation: convId,
      cwd: repoDir,
      model: "test",
      canContinue: true,
      response: () => "",
    });
    expect(allowed.continue).toBeUndefined();
  });
});