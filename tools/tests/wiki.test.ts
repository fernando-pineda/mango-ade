import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, dirname, join } from "node:path";
import { createStore, StoreError } from "../core/store.ts";
import { mainRoot, realPath } from "../core/paths.ts";
import { migrateLegacyWiki } from "../mango-wiki/lib.ts";

const TOOLS_ROOT = join(import.meta.dir, "..");
const BUN_BIN = Bun.which("bun")!;
const GIT_BIN = Bun.which("git")!;

const ENV_KEYS = [
  "HOME",
  "XDG_CONFIG_HOME",
  "XDG_DATA_HOME",
  "XDG_CACHE_HOME",
  "XDG_STATE_HOME",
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
let storeRoot = "";
let fakeBin = "";
const savedEnv: Record<string, string | undefined> = {};

function baseEnv(extra: Record<string, string> = {}) {
  return {
    HOME: tempDir,
    XDG_CONFIG_HOME: join(tempDir, ".config"),
    XDG_DATA_HOME: join(tempDir, ".local", "share"),
    XDG_CACHE_HOME: join(tempDir, ".cache"),
    XDG_STATE_HOME: join(tempDir, ".local", "state"),
    PATH: [fakeBin, dirname(BUN_BIN), dirname(GIT_BIN), "/usr/bin", "/bin"].join(delimiter),
    ...extra,
  };
}

function runCli(entry: string, args: string[], env: Record<string, string>) {
  return Bun.spawnSync([BUN_BIN, join(TOOLS_ROOT, entry), ...args], { env, stdout: "pipe", stderr: "pipe" });
}

function git(cwd: string, ...args: string[]) {
  const res = Bun.spawnSync([GIT_BIN, ...args], { cwd, stdout: "pipe", stderr: "pipe" });
  if (res.exitCode !== 0) throw new Error(`git ${args.join(" ")} failed: ${res.stderr.toString()}`);
  return res.stdout.toString().trim();
}

function makeRepo(dir: string): string {
  mkdirSync(join(dir, "src"), { recursive: true });
  writeFileSync(join(dir, "src", "f.ts"), "export {}\n");
  git(dir, "init", "-q", ".");
  git(dir, "config", "user.email", "t@t");
  git(dir, "config", "user.name", "t");
  git(dir, "add", "-A");
  git(dir, "commit", "-qm", "init");
  return dir;
}

beforeEach(() => {
  for (const key of ENV_KEYS) savedEnv[key] = process.env[key];
  tempDir = mkdtempSync(join(tmpdir(), "mango-tools-wiki-"));
  storeRoot = join(tempDir, "store");
  fakeBin = join(tempDir, "bin");
  mkdirSync(fakeBin, { recursive: true });
  for (const key of ENV_KEYS) {
    if (key === "PATH") continue;
    delete process.env[key];
  }
  process.env.HOME = tempDir;
  process.env.XDG_CONFIG_HOME = join(tempDir, ".config");
  process.env.XDG_STATE_HOME = join(tempDir, ".local", "state");
});

afterEach(() => {
  for (const key of ENV_KEYS) {
    if (savedEnv[key] === undefined) delete process.env[key];
    else process.env[key] = savedEnv[key];
  }
  rmSync(tempDir, { recursive: true, force: true });
});

describe("wiki store", () => {
  const newStore = () =>
    createStore({
      root: storeRoot,
      label: "page",
      plural: "pages",
      requireDescription: false,
      briefFirst: (id, scope) => scope === "project" && id.toUpperCase() === "INDEX",
    });

  test("set/get/ls/rm roundtrip with optional frontmatter", () => {
    const store = newStore();
    const repo = makeRepo(join(tempDir, "repo"));
    store.set({ cwd: repo, id: "e2e", body: "run the suite", description: "E2E notes", paths: ["src/**"] });
    store.set({ cwd: repo, id: "INDEX", body: "# index\nbody" });
    const page = store.get("e2e", { cwd: repo });
    expect(page?.description).toBe("E2E notes");
    expect(page?.paths).toEqual(["src/**"]);
    const index = store.get("INDEX", { cwd: repo });
    expect(index?.description).toBe("index");
    expect(store.list({ cwd: repo }).map((p) => p.id).sort()).toEqual(["INDEX", "e2e"]);
    store.remove("e2e", { cwd: repo });
    expect(store.get("e2e", { cwd: repo })).toBeNull();
  });

  test("for matches path globs and wide pages, brief lists INDEX first", () => {
    const store = newStore();
    const repo = makeRepo(join(tempDir, "repo"));
    store.set({ cwd: repo, id: "e2e", body: "b", description: "E2E", paths: ["src/**"] });
    store.set({ cwd: repo, id: "wide", body: "b", description: "wide page" });
    store.set({ cwd: repo, id: "INDEX", body: "b", description: "the index" });
    const hit = store.forPaths(["src/f.ts"], { cwd: repo });
    expect(hit.results.map((r) => r.id).sort()).toEqual(["INDEX", "e2e", "wide"]);
    const brief = store.formatForOutput(hit.results, { brief: true });
    expect(brief).toContain("## Path pages (1)");
    expect(brief).toContain("e2e `src/**` E2E");
    const wideSection = brief.split("## Project pages (2)\n")[1];
    expect(wideSection.indexOf("INDEX")).toBeLessThan(wideSection.indexOf("wide"));
    const miss = store.forPaths(["other/x.ts"], { cwd: repo });
    expect(miss.results.map((r) => r.id).sort()).toEqual(["INDEX", "wide"]);
  });

  test("search finds pages across fields", () => {
    const store = newStore();
    const repo = makeRepo(join(tempDir, "repo"));
    store.set({ cwd: repo, id: "deploy", body: "daytona notes here", description: "deploy" });
    const hits = store.search("daytona", { cwd: repo });
    expect(hits.map((h) => h.id)).toEqual(["deploy"]);
    expect(hits[0].matches.some((m) => m.field === "body")).toBe(true);
  });

  test("worktree paths resolve to the main repo bucket", () => {
    const store = newStore();
    const main = makeRepo(join(tempDir, "main"));
    git(main, "worktree", "add", "-q", join(tempDir, "wt"), "-b", "wttest");
    store.set({ cwd: main, id: "wt-page", body: "b", description: "wt", paths: ["src/**"] });
    expect(store.bucketInfo({ cwd: join(tempDir, "wt") }).dir).toBe(store.bucketInfo({ cwd: main }).dir);
    expect(store.forPaths(["src/f.ts"], { cwd: join(tempDir, "wt") }).results.map((r) => r.id)).toContain("wt-page");
    expect(store.forPaths([join(tempDir, "wt", "src", "f.ts")], { cwd: tempDir }).results.map((r) => r.id)).toContain("wt-page");
    expect(store.forPaths(["src/f.ts"], { project: join(tempDir, "wt") }).results.map((r) => r.id)).toContain("wt-page");
    expect(store.forPaths([join(main, "src", "f.ts")], { project: join(tempDir, "wt") }).results.map((r) => r.id)).toContain("wt-page");
  });

  test("id validation rejects traversal and absolute paths", () => {
    const store = newStore();
    expect(() => store.normalizeId("../x")).toThrow(StoreError);
    expect(() => store.normalizeId("/abs")).toThrow(StoreError);
    expect(store.normalizeId("a/b.md")).toBe("a/b");
  });
});

describe("mainRoot repo-key edge cases", () => {
  test("worktree of a normal repo keys on the main repo; submodule and separate-git-dir keep their old keys", () => {
    const base = join(tempDir, "base");
    makeRepo(base);
    git(base, "worktree", "add", "-q", join(tempDir, "wt"), "-b", "wt1");
    expect(mainRoot(join(tempDir, "wt"))).toBe(realPath(base));

    // submodule: common dir is base/.git/modules/sub, key must stay the submodule root
    const modSrc = makeRepo(join(tempDir, "modsrc"));
    git(base, "-c", "protocol.file.allow=always", "submodule", "add", "-q", modSrc, "sub");
    git(base, "commit", "-qm", "sub");
    expect(mainRoot(join(base, "sub"))).toBe(realPath(join(base, "sub")));

    // separate-git-dir: key must stay the working tree, not the git dir
    git(tempDir, "init", "-q", "--separate-git-dir", join(tempDir, "elsewhere.git"), "sep");
    expect(mainRoot(join(tempDir, "sep"))).toBe(realPath(join(tempDir, "sep")));

    // worktree of a bare repo keys on the bare repo
    git(tempDir, "init", "-q", "--bare", "bare.git");
    git(tempDir, "--git-dir", join(tempDir, "bare.git"), "worktree", "add", "-q", join(tempDir, "barewt"), "-b", "bwt");
    expect(mainRoot(join(tempDir, "barewt"))).toBe(realPath(join(tempDir, "bare.git")));
  });
});

describe("mango-wiki migrate", () => {
  function legacyFixture(): string {
    const legacy = join(tempDir, "legacy");
    const pos = join(legacy, "-home-example-Documents-proj-pos");
    const posNoDash = join(legacy, "home-example-Documents-proj-pos");
    const dot = join(legacy, "-home-example-Documents-proj.ia");
    const home = join(legacy, "-home-example");
    mkdirSync(pos, { recursive: true });
    mkdirSync(posNoDash, { recursive: true });
    mkdirSync(dot, { recursive: true });
    mkdirSync(home, { recursive: true });
    writeFileSync(join(pos, "stack.md"), "# pos stack\n");
    writeFileSync(join(pos, "e2e.md"), "# pos e2e A\n");
    writeFileSync(join(posNoDash, "e2e.md"), "# pos e2e B\n");
    writeFileSync(join(pos, "INDEX.md"), "- [stack](stack.md) - POS stack notes\n- [e2e](e2e.md) - POS e2e notes\n");
    writeFileSync(join(dot, "notes.md"), "# ia page\n");
    writeFileSync(join(dot, "INDEX.md"), "- [notes](notes.md) - IA notes\n");
    writeFileSync(join(home, "docker.md"), "# docker\n");
    writeFileSync(join(home, "INDEX.md"), "- [docker](docker.md) - docker gotchas\n");
    return legacy;
  }

  test("copies into normalized buckets, appends clashes, fills descriptions, never deletes, idempotent", () => {
    const legacy = legacyFixture();
    const first = migrateLegacyWiki(legacy, { root: storeRoot });
    expect(first.copied).toBe(7);
    expect(first.appended).toBe(1);
    expect(first.skipped).toBe(0);
    expect(first.buckets.sort()).toEqual([
      "home-example",
      "home-example-Documents-proj-ia",
      "home-example-Documents-proj-pos",
    ]);
    const posDir = join(storeRoot, "home-example-Documents-proj-pos");
    const e2e = readFileSync(join(posDir, "e2e.md"), "utf8");
    expect(e2e).toContain("# pos e2e A");
    expect(e2e).toContain("# pos e2e B");
    expect(e2e).toContain('description: "POS e2e notes"');
    expect(readFileSync(join(storeRoot, "home-example-Documents-proj-ia", "notes.md"), "utf8")).toContain('description: "IA notes"');
    expect(readFileSync(join(storeRoot, "home-example", "docker.md"), "utf8")).toContain('description: "docker gotchas"');
    // source untouched
    expect(existsSync(join(legacy, "-home-example-Documents-proj-pos", "e2e.md"))).toBe(true);
    expect(existsSync(join(legacy, "home-example-Documents-proj-pos", "e2e.md"))).toBe(true);
    // second run changes nothing
    const second = migrateLegacyWiki(legacy, { root: storeRoot });
    expect(second.copied).toBe(0);
    expect(second.appended).toBe(0);
    expect(second.skipped).toBe(8);
    expect(readFileSync(join(posDir, "e2e.md"), "utf8")).toBe(e2e);
  });

  test("migrated pages are searchable through the store and ancestors apply", () => {
    // legacy dir names are slugs of real paths, so the home bucket matches the ancestor walk
    const homePath = join(tempDir, "home-example");
    const legacy = join(tempDir, "legacy", `-${homePath.replace(/[^A-Za-z0-9]+/g, "-").replace(/^-|-$/g, "")}`);
    mkdirSync(legacy, { recursive: true });
    writeFileSync(join(legacy, "docker.md"), "# docker\n");
    writeFileSync(join(legacy, "INDEX.md"), "- [docker](docker.md) - docker gotchas\n");
    migrateLegacyWiki(join(tempDir, "legacy"), { root: storeRoot });
    const store = createStore({
      root: storeRoot,
      label: "page",
      plural: "pages",
      requireDescription: false,
      briefFirst: (id, scope) => scope === "project" && id.toUpperCase() === "INDEX",
      extraReadBuckets: (_opts, primary) => {
        const out: { dir: string; scope: string; base: string }[] = [];
        let current = primary.mainRoot;
        while (current.startsWith(tempDir)) {
          const dir = join(storeRoot, current.replace(/[^A-Za-z0-9]+/g, "-").replace(/^-|-$/g, ""));
          if (existsSync(dir) && dir !== primary.dir) out.push({ dir, scope: "ancestor", base: current });
          const parent = current.split("/").slice(0, -1).join("/");
          if (!parent || parent === current) break;
          current = parent;
        }
        return out;
      },
    });
    const repo = makeRepo(join(homePath, "work", "proj"));
    const hits = store.search("docker gotchas", { cwd: repo });
    expect(hits.map((h) => h.id)).toContain("docker");
    expect(hits[0].scope).toBe("ancestor");
  });

  test("missing source dir errors", () => {
    expect(() => migrateLegacyWiki(join(tempDir, "nope"), { root: storeRoot })).toThrow(StoreError);
  });

  test("recurses into subfolders and reports symlinked entries without following them", () => {
    const legacy = join(tempDir, "legacy2");
    const bucket = join(legacy, "-home-example-Documents-proj-landing");
    mkdirSync(join(bucket, "reference"), { recursive: true });
    writeFileSync(join(bucket, "reference", "deep.md"), "# deep page\n");
    writeFileSync(join(bucket, "top.md"), "# top\n");
    writeFileSync(join(bucket, "INDEX.md"), "- [top](top.md) - top page\n- [deep](reference/deep.md) - deep page\n");
    const linkTarget = join(tempDir, "elsewhere");
    mkdirSync(linkTarget, { recursive: true });
    writeFileSync(join(linkTarget, "secret.md"), "# secret\n");
    const { symlinkSync } = require("node:fs") as typeof import("node:fs");
    symlinkSync(linkTarget, join(legacy, "-home-example-link"), "dir");
    const result = migrateLegacyWiki(legacy, { root: storeRoot });
    expect(result.copied).toBe(3);
    expect(result.symlinked).toBe(1);
    const deep = readFileSync(join(storeRoot, "home-example-Documents-proj-landing", "reference", "deep.md"), "utf8");
    expect(deep).toContain('description: "deep page"');
    expect(existsSync(join(storeRoot, "home-example-link"))).toBe(false);
  });

  test("clash append keeps bodies only and stays idempotent after later edits", () => {
    const legacy = join(tempDir, "legacy3");
    mkdirSync(join(legacy, "-home-example-a"), { recursive: true });
    mkdirSync(join(legacy, "home-example-a"), { recursive: true });
    writeFileSync(join(legacy, "-home-example-a", "page.md"), "---\ndescription: \"A notes\"\n---\n\n# A version\n");
    writeFileSync(join(legacy, "home-example-a", "page.md"), "# B version\n");
    const first = migrateLegacyWiki(legacy, { root: storeRoot });
    expect(first.appended).toBe(1);
    const dest = join(storeRoot, "home-example-a", "page.md");
    const merged = readFileSync(dest, "utf8");
    expect(merged).toContain("# A version");
    expect(merged).toContain("# B version");
    // the appended clash is body-only: the merged file has exactly one frontmatter block (A's)
    expect(merged.match(/^---$/gm)).toHaveLength(2);
    expect(merged).toContain("<!-- merged from legacy wiki -->");
    // simulate a later user edit, then migrate again: the B body is already present, no re-append
    writeFileSync(dest, `${merged}\n\nuser edit\n`);
    const second = migrateLegacyWiki(legacy, { root: storeRoot });
    expect(second.appended).toBe(0);
    expect(second.skipped).toBe(2);
    expect(readFileSync(dest, "utf8").match(/# B version/g)).toHaveLength(1);
  });
});

describe("mango-wiki CLI", () => {
  test("set/for/get/search/rm/dir with isolated config", () => {
    const repo = makeRepo(join(tempDir, "repo"));
    const env = baseEnv();
    const wiki = (args: string[]) => runCli("mango-wiki/cli.ts", args, env);
    expect(wiki(["set", "e2e", "body text", "-d", "E2E notes", "-p", "src/**", "--cwd", repo]).exitCode).toBe(0);
    const forRun = wiki(["for", "src/f.ts", "--cwd", repo, "--brief"]);
    expect(forRun.exitCode).toBe(0);
    expect(forRun.stdout.toString()).toContain("e2e `src/**` E2E notes");
    const json = wiki(["for", "src/f.ts", "--cwd", repo, "--json"]);
    expect(JSON.parse(json.stdout.toString())[0].id).toBe("e2e");
    expect(wiki(["search", "notes", "--cwd", repo]).stdout.toString()).toContain("e2e");
    expect(wiki(["get", "e2e", "--cwd", repo]).stdout.toString()).toContain("body text");
    expect(wiki(["dir", "--cwd", repo]).stdout.toString()).toContain(join(tempDir, ".config", "mango-tools", "wiki"));
    expect(wiki(["rm", "e2e", "--cwd", repo]).exitCode).toBe(0);
    expect(wiki(["get", "e2e", "--cwd", repo]).exitCode).toBe(1);
  });

  test("migrate via CLI on a copy", () => {
    const legacy = join(tempDir, "legacy");
    mkdirSync(join(legacy, "-home-example"), { recursive: true });
    writeFileSync(join(legacy, "-home-example", "docker.md"), "# docker\n");
    writeFileSync(join(legacy, "-home-example", "INDEX.md"), "- [docker](docker.md) - docker gotchas\n");
    const env = baseEnv();
    const res = runCli("mango-wiki/cli.ts", ["migrate", "--from", legacy, "--cwd", tempDir], env);
    expect(res.exitCode).toBe(0);
    expect(res.stdout.toString()).toContain("migrated 2 pages");
    expect(existsSync(join(tempDir, ".config", "mango-tools", "wiki", "home-example", "docker.md"))).toBe(true);
    expect(existsSync(join(legacy, "-home-example", "docker.md"))).toBe(true);
  });
});

describe("hooks: session brief and inbox", () => {
  function seedStore(repo: string) {
    const env = baseEnv();
    runCli("mango-mem/cli.ts", ["set", "smoke/test", "hello", "-d", "smoke desc", "-p", "src/**", "--cwd", repo], env);
    runCli("mango-wiki/cli.ts", ["set", "e2e", "body", "-d", "E2E notes", "-p", "src/**", "--cwd", repo], env);
    runCli("mango-wiki/cli.ts", ["set", "INDEX", "idx", "-d", "the index", "--cwd", repo], env);
    const configRoot = join(tempDir, ".config", "mango-tools");
    mkdirSync(configRoot, { recursive: true });
    writeFileSync(join(configRoot, "tools.json"), JSON.stringify({ "mango-mem": "on", "mango-wiki": "on", "mango-orchestration": "on" }));
    return env;
  }

  function hook(entry: string, payload: object, env: Record<string, string>) {
    return Bun.spawnSync([BUN_BIN, join(TOOLS_ROOT, entry)], {
      env,
      stdin: Buffer.from(JSON.stringify(payload)),
      stdout: "pipe",
      stderr: "pipe",
    });
  }

  test("claude SessionStart injects mem + wiki briefs as additionalContext", () => {
    const repo = makeRepo(join(tempDir, "repo"));
    git(repo, "worktree", "add", "-q", join(tempDir, "wt"), "-b", "wttest");
    const env = seedStore(repo);
    const res = hook("adapters/claude/hooks.ts", { hook_event_name: "SessionStart", session_id: "s1", cwd: join(tempDir, "wt"), model: "claude" }, env);
    expect(res.exitCode).toBe(0);
    const out = JSON.parse(res.stdout.toString());
    expect(out.hookSpecificOutput.hookEventName).toBe("SessionStart");
    expect(out.hookSpecificOutput.additionalContext).toContain("smoke/test [project] `src/**` smoke desc");
    expect(out.hookSpecificOutput.additionalContext).toContain("## Project pages (1)");
    expect(out.hookSpecificOutput.additionalContext).toContain("INDEX the index");
  });

  test("claude SessionStart stays silent when nothing is relevant", () => {
    makeRepo(join(tempDir, "repo"));
    const env = baseEnv();
    const configRoot = join(tempDir, ".config", "mango-tools");
    mkdirSync(configRoot, { recursive: true });
    writeFileSync(join(configRoot, "tools.json"), JSON.stringify({ "mango-mem": "on", "mango-wiki": "on" }));
    const res = hook("adapters/claude/hooks.ts", { hook_event_name: "SessionStart", session_id: "s2", cwd: join(tempDir, "repo"), model: "claude" }, env);
    const text = res.stdout.toString();
    // tools still emit their rule lines, but no brief sections
    expect(text).not.toContain("## Path memories");
    expect(text).not.toContain("## Project pages");
  });

  test("claude PostToolUse injects inbox messages for workers only", () => {
    const repo = makeRepo(join(tempDir, "repo"));
    const env = seedStore(repo);
    writeFileSync(
      join(fakeBin, "mango"),
      '#!/bin/sh\necho \'[{"id":1,"from":155,"to":173,"text":"do the thing now","sent_at_ms":1733500000000}]\'\n',
    );
    chmodSync(join(fakeBin, "mango"), 0o755);
    const payload = { hook_event_name: "PostToolUse", session_id: "s1", cwd: repo, tool_name: "Bash", tool_input: { command: "ls" } };
    const worker = hook("adapters/claude/hooks.ts", payload, { ...env, PATH: [fakeBin, ...env.PATH.split(delimiter)].join(delimiter), MANGO_SESSION: "173", MANGO_PARENT: "155" });
    const out = JSON.parse(worker.stdout.toString());
    expect(out.hookSpecificOutput.hookEventName).toBe("PostToolUse");
    expect(out.hookSpecificOutput.additionalContext).toContain("from 155");
    expect(out.hookSpecificOutput.additionalContext).toContain("do the thing now");
    const botWorker = hook("adapters/claude/hooks.ts", payload, { ...env, PATH: [fakeBin, ...env.PATH.split(delimiter)].join(delimiter), MANGO_SESSION: "173", MANGO_BOT: "7" });
    expect(JSON.parse(botWorker.stdout.toString()).hookSpecificOutput.additionalContext).toContain("do the thing now");
    // orchestrator session (no MANGO_PARENT): no drain
    const orchestrator = hook("adapters/claude/hooks.ts", payload, { ...env, PATH: [fakeBin, ...env.PATH.split(delimiter)].join(delimiter), MANGO_SESSION: "155" });
    expect(orchestrator.stdout.toString()).toBe("");
    // outside mango: no-op
    const outside = hook("adapters/claude/hooks.ts", payload, { ...env, PATH: [fakeBin, ...env.PATH.split(delimiter)].join(delimiter), MANGO_PARENT: "155" });
    expect(outside.stdout.toString()).toBe("");
  });

  test("claude PostToolUse truncates very long inbox output with a history hint", () => {
    const repo = makeRepo(join(tempDir, "repo"));
    const env = seedStore(repo);
    writeFileSync(
      join(fakeBin, "mango"),
      `#!/bin/sh\necho '[{"id":1,"from":155,"to":173,"text":"${"x".repeat(5000)}","sent_at_ms":1733500000000}]'\n`,
    );
    chmodSync(join(fakeBin, "mango"), 0o755);
    const payload = { hook_event_name: "PostToolUse", session_id: "s1", cwd: repo, tool_name: "Bash", tool_input: { command: "ls" } };
    const res = hook("adapters/claude/hooks.ts", payload, { ...env, PATH: [fakeBin, ...env.PATH.split(delimiter)].join(delimiter), MANGO_SESSION: "173", MANGO_PARENT: "155" });
    const out = JSON.parse(res.stdout.toString());
    expect(out.hookSpecificOutput.additionalContext).toContain("truncated");
    expect(out.hookSpecificOutput.additionalContext).toContain("mango inbox --last 20");
  });

  test("mango-mem for --brief keeps project results before global ones", () => {
    const repo = makeRepo(join(tempDir, "repo"));
    const env = baseEnv();
    runCli("mango-mem/cli.ts", ["set", "proj-wide", "b", "-d", "project wide", "--cwd", repo], env);
    runCli("mango-mem/cli.ts", ["set", "glob-wide", "b", "-d", "global wide", "--global"], env);
    const res = runCli("mango-mem/cli.ts", ["for", ".", "--cwd", repo, "--brief"], env);
    const text = res.stdout.toString();
    expect(text.indexOf("proj-wide")).toBeLessThan(text.indexOf("glob-wide"));
  });

  test("vibe pre_agent with input_kind user injects turn reminders", () => {
    const repo = makeRepo(join(tempDir, "repo"));
    const env = seedStore(repo);
    // pretend this conversation already had a first turn so reminders fire
    const convDir = join(tempDir, ".local", "state", "mango-tools", "conversations");
    mkdirSync(convDir, { recursive: true });
    writeFileSync(join(convDir, "v9.json"), JSON.stringify({ id: "v9", cwd: repo, started: Date.now(), turns: 2, invocations: 2, tools: {}, denied: 0, asked: 0, state: {}, turn: { _started: Date.now() } }));
    const res = hook("adapters/vibe/hooks.ts", { hook_event_name: "pre_agent", session_id: "v9", cwd: repo, input_kind: "user", prompt: "continue" }, env);
    const out = JSON.parse(res.stdout.toString());
    expect(out.hook_specific_output.additional_context).toContain("Reminders for this turn");
  });

  test("vibe session_start and post_tool emit hook_specific_output.additional_context", () => {
    const repo = makeRepo(join(tempDir, "repo"));
    const env = seedStore(repo);
    writeFileSync(
      join(fakeBin, "mango"),
      '#!/bin/sh\necho \'[{"id":2,"from":155,"to":173,"text":"vibe msg","sent_at_ms":1733500000000}]\'\n',
    );
    chmodSync(join(fakeBin, "mango"), 0o755);
    const envPath = { ...env, PATH: [fakeBin, ...env.PATH.split(delimiter)].join(delimiter) };
    const start = hook("adapters/vibe/hooks.ts", { hook_event_name: "session_start", session_id: "v1", cwd: repo, model: "mistral-large-4-0" }, envPath);
    const startOut = JSON.parse(start.stdout.toString());
    expect(startOut.hook_specific_output.additional_context).toContain("smoke desc");
    expect(startOut.hook_specific_output.additional_context).toContain("E2E notes");
    const post = hook(
      "adapters/vibe/hooks.ts",
      { hook_event_name: "post_tool", session_id: "v1", cwd: repo, tool_name: "file_system.bash", tool_input: { command: "ls" } },
      { ...envPath, MANGO_SESSION: "173", MANGO_PARENT: "155" },
    );
    expect(JSON.parse(post.stdout.toString()).hook_specific_output.additional_context).toContain("vibe msg");
    // subagent tool call: no drain
    const sub = hook(
      "adapters/vibe/hooks.ts",
      { hook_event_name: "post_tool", session_id: "v1", cwd: repo, tool_name: "file_system.bash", tool_input: { command: "ls" }, parent_session_id: "v0" },
      { ...envPath, MANGO_SESSION: "173", MANGO_PARENT: "155" },
    );
    expect(sub.stdout.toString()).toBe("");
  });
});

describe("vibe adapter install", () => {
  test("installs skills, AGENTS.md block and hooks.toml entries; uninstall removes them", async () => {
    const { loadAdapters } = await import("../adapters/registry.ts");
    const vibeHome = join(tempDir, "vibe-home");
    mkdirSync(vibeHome, { recursive: true });
    writeFileSync(join(vibeHome, "AGENTS.md"), "pre-existing line\n");
    writeFileSync(join(vibeHome, "hooks.toml"), '# user\n\n[[hooks]]\nname = "mine"\ntype = "session_end"\ncommand = "echo hi"\n');
    const [vibe] = await loadAdapters(TOOLS_ROOT, ["vibe"]);
    expect(vibe.id).toBe("vibe");
    const skillFile = join(tempDir, "s.md");
    writeFileSync(skillFile, "# S\n");
    const tools = [{ name: "sample-tool", description: "Sample tool", skill: { name: "sample-skill", file: skillFile } }] as any[];
    process.env.VIBE_HOME = vibeHome;
    vibe.install(tools, true);
    vibe.install(tools, true);
    const hooks = readFileSync(join(vibeHome, "hooks.toml"), "utf8");
    expect(hooks).toContain('name = "mine"');
    expect(hooks.match(/mango-tools hooks begin/g)).toHaveLength(1);
    expect(hooks).toContain('type = "session_start"');
    expect(hooks).toContain('type = "post_tool"');
    expect(hooks).toContain('type = "pre_agent"');
    const agents = readFileSync(join(vibeHome, "AGENTS.md"), "utf8");
    expect(agents).toContain("pre-existing line");
    expect(agents).toContain("<!-- mango-tools rules begin -->");
    expect(agents).toContain("`sample-tool`: Sample tool");
    expect(existsSync(join(vibeHome, "skills", "sample-skill", "SKILL.md"))).toBe(true);
    const checks = vibe.checks(tools);
    expect(checks.find((c) => c.label === "Vibe skills")?.state).toBe("ok");
    expect(checks.find((c) => c.label === "Vibe rules")?.state).toBe("ok");
    // generated hooks.toml parses and has the three entries with valid types
    const parsed = Bun.TOML.parse(readFileSync(join(vibeHome, "hooks.toml"), "utf8")) as any;
    const ours = parsed.hooks.filter((h: any) => String(h.name).startsWith("mango-tools-"));
    expect(ours.map((h: any) => h.type).sort()).toEqual(["post_tool", "pre_agent", "session_start"]);
    expect(parsed.hooks.some((h: any) => h.name === "mine")).toBe(true);
    vibe.install([], false);
    expect(readFileSync(join(vibeHome, "hooks.toml"), "utf8")).not.toContain("mango-tools");
    expect(readFileSync(join(vibeHome, "AGENTS.md"), "utf8")).toBe("pre-existing line\n");
    expect(existsSync(join(vibeHome, "skills", "sample-skill", "SKILL.md"))).toBe(false);
  });

  test("install works when $VIBE_HOME does not exist yet", async () => {
    const { loadAdapters } = await import("../adapters/registry.ts");
    const vibeHome = join(tempDir, "fresh-vibe-home");
    const [vibe] = await loadAdapters(TOOLS_ROOT, ["vibe"]);
    process.env.VIBE_HOME = vibeHome;
    vibe.install([{ name: "mango-orchestration", description: "no skill tool" }] as any[], true);
    expect(existsSync(join(vibeHome, "AGENTS.md"))).toBe(true);
    expect(existsSync(join(vibeHome, "hooks.toml"))).toBe(true);
    expect(readFileSync(join(vibeHome, "AGENTS.md"), "utf8")).toContain("mango-tools rules begin");
  });

  test("vibe orchestration profile launches headless without doubling the binary and pre-trusts worktrees", () => {
    const { resolveProvider } = require("../mango-orchestration/tool.ts") as typeof import("../mango-orchestration/tool.ts");
    const profile = resolveProvider("vibe").profile;
    expect(profile.launch).toContain("vibe -p");
    expect(profile.launch).toContain("--output json");
    expect(profile.worktreeLaunch).not.toContain("-- vibe ");
    expect(profile.worktreeLaunch).toContain("--trust");
    expect(profile.levels.Large.worker.length).toBeGreaterThan(0);
  });

  test("vibe hook tool mapping covers search_replace and background shells", async () => {
    const { TOOL_KINDS } = await import("../adapters/vibe/hooks.ts");
    expect(TOOL_KINDS["search_replace"]).toBe("edit");
    expect(TOOL_KINDS["start"]).toBe("shell");
    expect(TOOL_KINDS["bash"]).toBe("shell");
  });

  test("vibe auth mirrors the mango provider spec (whoami_cache.json / .env / config.toml)", async () => {
    const { loadAdapters } = await import("../adapters/registry.ts");
    const vibeBin = join(fakeBin, "vibe");
    writeFileSync(vibeBin, "#!/bin/sh\nexit 0\n");
    chmodSync(vibeBin, 0o755);
    const vibeHome = join(tempDir, "auth-vibe");
    process.env.VIBE_HOME = vibeHome;
    const [vibe] = await loadAdapters(TOOLS_ROOT, ["vibe"]);
    expect(vibe.authStatus()).toBe("signed_out");
    mkdirSync(vibeHome, { recursive: true });
    writeFileSync(join(vibeHome, "whoami_cache.json"), '{"ok":true}');
    expect(vibe.authStatus()).toBe("signed_in");
  });

  test("session-start total stays under the harness context cap and keeps rules when briefs overflow", async () => {
    const { NAMES } = await import("../core/tools.ts");
    const repo = makeRepo(join(tempDir, "repo"));
    const env = baseEnv();
    const configRoot = join(tempDir, ".config", "mango-tools");
    mkdirSync(configRoot, { recursive: true });
    writeFileSync(join(configRoot, "tools.json"), JSON.stringify(Object.fromEntries(NAMES.map((n) => [n, "on"]))));
    runCli("mango-mem/cli.ts", ["set", "mem-page", "b", "-d", "d".repeat(200), "--cwd", repo], env);
    for (let i = 0; i < 40; i++) runCli("mango-wiki/cli.ts", ["set", `page-${i}`, "b".repeat(80), "-d", "d".repeat(120), "--cwd", repo], env);
    const script = join(tempDir, "cap-test.ts");
    writeFileSync(
      script,
      `import { handle } from ${JSON.stringify(join(TOOLS_ROOT, "core", "dispatch.ts"))};\n` +
        `const res = await handle({ type: "session", harness: "claude", conversation: "cap-test", cwd: ${JSON.stringify(repo)}, model: "claude", response: () => "" });\n` +
        `console.log(JSON.stringify({ len: res.message?.length ?? 0, triage: res.message?.includes("Triage") ?? false, brief: res.message?.includes("page-39") ?? false }));\n`,
    );
    const res = Bun.spawnSync([BUN_BIN, script], { env, stdout: "pipe", stderr: "pipe" });
    expect(res.exitCode).toBe(0);
    const out = JSON.parse(res.stdout.toString());
    expect(out.len).toBeGreaterThan(0);
    expect(out.len).toBeLessThanOrEqual(7100);
    expect(out.triage).toBe(true);
  });
});
