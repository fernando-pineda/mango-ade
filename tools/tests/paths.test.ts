import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { chmodSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { readJson, readJsonSafe, writeJson } from "../core/paths.ts";

const TOOLS_ROOT = join(import.meta.dir, "..");
const BUN_BIN = Bun.which("bun")!;

let tempDir = "";

const conversationsDir = () => join(tempDir, ".local", "state", "mango-tools", "conversations");
const spawnRunner = async (code: string, env: Record<string, string>, args: string[] = []) => {
  const runner = join(tempDir, `runner-${Math.random().toString(36).slice(2)}.ts`);
  writeFileSync(runner, code);
  const proc = Bun.spawn([BUN_BIN, runner, ...args], { env: { ...process.env, ...env }, stdout: "pipe", stderr: "pipe" });
  const [exitCode, stderr] = await Promise.all([proc.exited, new Response(proc.stderr).text()]);
  return { code: exitCode, stderr, stdout: await new Response(proc.stdout).text() };
};

beforeEach(() => {
  tempDir = mkdtempSync(join(tmpdir(), "mango-tools-paths-"));
});

afterEach(() => {
  rmSync(tempDir, { recursive: true, force: true });
});

describe("atomic writeJson", () => {
  test("writes valid JSON and leaves no .tmp files behind", () => {
    const dir = join(tempDir, "conversations");
    const file = join(dir, "conv.json");
    writeJson(file, { id: "conv", turns: 3 });
    expect(JSON.parse(readFileSync(file, "utf8"))).toEqual({ id: "conv", turns: 3 });
    expect(readdirSync(dir).filter((name) => name.endsWith(".tmp"))).toEqual([]);
  });

  test("removes its temp file when the rename fails", () => {
    const dir = join(tempDir, "conversations");
    mkdirSync(dir, { recursive: true });
    mkdirSync(join(dir, "conv.json"));
    expect(() => writeJson(join(dir, "conv.json"), { a: 1 })).toThrow();
    expect(readdirSync(dir)).toEqual(["conv.json"]);
  });

  test("concurrent writers never expose torn or corrupt content to readers", async () => {
    const dir = join(tempDir, "conversations");
    const file = join(dir, "conv.json");
    const stop = join(tempDir, "stop");
    const reader = spawnRunner(
      `import { existsSync, readFileSync } from "node:fs";
const [target, stop] = [process.argv[2]!, process.argv[3]!];
const deadline = Date.now() + 20_000;
let reads = 0, bad = 0;
while ((reads < 500 || !existsSync(stop)) && Date.now() < deadline) {
  if (!existsSync(target)) continue;
  try { JSON.parse(readFileSync(target, "utf8")); reads++; } catch { bad++; }
}
console.log(JSON.stringify({ reads, bad }));`,
      {},
      [file, stop],
    );
    const runs = await Promise.all(
      Array.from({ length: 8 }, (_, writer) =>
        spawnRunner(
          `import { writeJson } from ${JSON.stringify(join(TOOLS_ROOT, "core", "paths.ts"))};
const [target, iterations] = [process.argv[2]!, Number(process.argv[3])];
for (let i = 0; i < iterations; i++) writeJson(target, { writer: ${writer}, i, blob: "y".repeat(600 + ((i * 37) % 400)) });`,
          {},
          [file, "150"],
        ),
      ),
    );
    writeFileSync(stop, "done");
    expect(runs.map((run, index) => `${index}:${run.code}:${run.stderr}`)).toEqual(
      Array.from({ length: 8 }, (_, index) => `${index}:0:`),
    );
    const observed = JSON.parse((await reader).stdout.trim());
    expect(observed.bad).toBe(0);
    expect(observed.reads).toBeGreaterThanOrEqual(500);
    const final = JSON.parse(readFileSync(file, "utf8"));
    expect(final.writer).toBeNumber();
    expect(final.i).toBeGreaterThanOrEqual(0);
    expect(final.i).toBeLessThan(150);
    expect(readdirSync(dir).filter((name) => name.endsWith(".tmp"))).toEqual([]);
  }, 30_000);

  test("rewrites preserve an existing file's permissions", () => {
    const file = join(tempDir, "private.json");
    writeJson(file, { a: 1 });
    chmodSync(file, 0o600);
    writeJson(file, { a: 2 });
    expect(JSON.parse(readFileSync(file, "utf8"))).toEqual({ a: 2 });
    expect(statSync(file).mode & 0o777).toBe(0o600);
  });

  test("writes go through symlinks instead of replacing them", () => {
    const real = join(tempDir, "real.json");
    const link = join(tempDir, "link.json");
    writeJson(real, { v: 1 });
    symlinkSync(real, link);
    writeJson(link, { v: 2 });
    expect(lstatSync(link).isSymbolicLink()).toBe(true);
    expect(JSON.parse(readFileSync(real, "utf8"))).toEqual({ v: 2 });
  });

  test("an unwritable existing file still fails instead of being replaced", () => {
    const file = join(tempDir, "locked.json");
    writeJson(file, { v: 1 });
    chmodSync(file, 0o444);
    expect(() => writeJson(file, { v: 2 })).toThrow();
    expect(JSON.parse(readFileSync(file, "utf8"))).toEqual({ v: 1 });
    chmodSync(file, 0o644);
  });
});

describe("strict and corrupt-tolerant reads", () => {
  test("readJson throws SyntaxError on malformed JSON so settings callers never take silent fallbacks", () => {
    const file = join(tempDir, "settings.json");
    writeFileSync(file, "{ truncated");
    expect(() => readJson(file, {})).toThrow(SyntaxError);
  });

  test("readJsonSafe falls back on missing files and torn content", () => {
    expect(readJsonSafe(join(tempDir, "missing.json"), { ok: true })).toEqual({ ok: true });
    const torn = join(tempDir, "torn.json");
    writeFileSync(torn, '{"turns":1,"tools":{}\u0000');
    expect(readJsonSafe(torn, { ok: true })).toEqual({ ok: true });
  });
});

describe("hook recovery from corrupt conversation state", () => {
  test("dispatch.handle overwrites a damaged conversation file with valid JSON", async () => {
    const dir = conversationsDir();
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "sess-1.json"), '{"id":"sess-1","turns":4,\u0000');
    const run = await spawnRunner(
      `import { handle } from ${JSON.stringify(join(TOOLS_ROOT, "core", "dispatch.ts"))};
await handle({ type: "invocation", harness: "test", conversation: "sess-1", cwd: ${JSON.stringify(tempDir)}, model: "test-model", turnStart: true });`,
      { XDG_STATE_HOME: join(tempDir, ".local", "state"), XDG_CONFIG_HOME: join(tempDir, ".config") },
    );
    expect(`${run.code}:${run.stderr}`).toBe("0:");
    const conv = JSON.parse(readFileSync(join(dir, "sess-1.json"), "utf8"));
    expect(conv.id).toBe("sess-1");
    expect(conv.turns).toBe(1);
    expect(conv.invocations).toBe(1);
  });

  test("stats skips corrupt conversations and .tmp siblings without throwing", async () => {
    const dir = conversationsDir();
    mkdirSync(dir, { recursive: true });
    writeFileSync(
      join(dir, "good.json"),
      JSON.stringify({ turns: 2, invocations: 4, active: ["mango-mem"], tools: { Bash: 3 }, denied: 1 }),
    );
    writeFileSync(join(dir, "torn.json"), '{"turns":1,\u0000');
    writeFileSync(join(dir, "torn.json.123.abc.tmp"), "garbage");
    const run = await spawnRunner(
      `import { stats } from ${JSON.stringify(join(TOOLS_ROOT, "core", "stats.ts"))};
await stats();`,
      { XDG_STATE_HOME: join(tempDir, ".local", "state") },
    );
    expect(`${run.code}:${run.stderr}`).toBe("0:");
    expect(run.stdout).toContain("mango-mem");
  });
});
