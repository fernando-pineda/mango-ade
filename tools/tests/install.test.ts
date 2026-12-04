import { afterAll, beforeAll, beforeEach, afterEach, describe, expect, test } from "bun:test";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, dirname, join } from "node:path";

const TOOLS_ROOT = join(import.meta.dir, "..");
const INSTALL_SH = join(TOOLS_ROOT, "..", "install.sh");
const BUN_BIN = Bun.which("bun")!;
const LAUNCHERS = ["mango-tools", "mango-mem", "mango-wiki"];
const SYSTEM_PATH = ["/usr/local/bin", "/usr/bin", "/bin"];

let releaseDir = "";
let home = "";

const executable = (file: string, body: string) => {
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, body);
  chmodSync(file, 0o755);
};

function run(args: string[], { bun = true, providers = ["claude"], localBin = true } = {}) {
  const fakeBin = join(home, "fake-bin");
  for (const name of providers) executable(join(fakeBin, name), "#!/bin/sh\nexit 0\n");
  const path = [...(localBin ? [join(home, ".local", "bin")] : []), fakeBin, ...(bun ? [dirname(BUN_BIN)] : []), ...SYSTEM_PATH].join(delimiter);
  const res = Bun.spawnSync(["sh", INSTALL_SH, "--from", `file://${releaseDir}`, "--no-service", "--no-app", ...args], {
    env: { HOME: home, PATH: path, TMPDIR: home },
    stdin: "ignore",
    stdout: "pipe",
    stderr: "pipe",
  });
  return { code: res.exitCode, out: res.stdout.toString() + res.stderr.toString() };
}

const selection = () => JSON.parse(readFileSync(join(home, ".config", "mango-tools", "tools.json"), "utf8"));
const launcher = (name: string) => join(home, ".local", "bin", name);

function withoutPackage<T>(body: () => T): T {
  Bun.spawnSync(["mv", join(releaseDir, "mango-tools.tgz"), join(releaseDir, "mango-tools.tgz.skip")]);
  try {
    return body();
  } finally {
    Bun.spawnSync(["mv", join(releaseDir, "mango-tools.tgz.skip"), join(releaseDir, "mango-tools.tgz")]);
  }
}

beforeAll(() => {
  releaseDir = mkdtempSync(join(tmpdir(), "mango-release-"));
  const arch = process.arch === "arm64" ? "aarch64" : "x86_64";
  const os = process.platform === "darwin" ? "macos" : "linux";
  executable(join(releaseDir, `mango-${os}-${arch}`), "#!/bin/sh\nexit 0\n");
  writeFileSync(join(releaseDir, "SKILL.md"), "# mango\n");
  const pack = Bun.spawnSync(["npm", "pack", "--ignore-scripts", "--pack-destination", releaseDir], { cwd: TOOLS_ROOT, stdout: "pipe", stderr: "pipe" });
  if (pack.exitCode !== 0) throw new Error(pack.stderr.toString());
  const tarball = pack.stdout.toString().trim().split("\n").pop()!;
  Bun.spawnSync(["mv", join(releaseDir, tarball), join(releaseDir, "mango-tools.tgz")]);
});

afterAll(() => rmSync(releaseDir, { recursive: true, force: true }));

beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), "mango-install-"));
});

afterEach(() => rmSync(home, { recursive: true, force: true }));

describe("install.sh mango-tools step", () => {
  test("a fresh install puts the three CLIs on PATH with the worker tools and claude hooks", () => {
    const { code, out } = run([]);
    expect(code, out).toBe(0);
    for (const name of LAUNCHERS) expect(readFileSync(launcher(name), "utf8")).toContain("# mango-tools launcher");
    expect(selection()).toEqual({ "mango-mem": "on", "mango-wiki": "on", "mango-orchestration": "on" });
    expect(readFileSync(join(home, ".claude", "settings.json"), "utf8")).toContain("mango-tools/adapters/claude/hooks.ts");
    const mem = Bun.spawnSync([launcher("mango-mem"), "ls", "--cwd", home], { env: { HOME: home, PATH: [dirname(BUN_BIN), ...SYSTEM_PATH].join(delimiter) } });
    expect(mem.exitCode).toBe(0);
  }, 120_000);

  test("a re-run is idempotent and keeps tools the owner added", () => {
    expect(run([]).code).toBe(0);
    const settings = readFileSync(join(home, ".claude", "settings.json"), "utf8");
    writeFileSync(join(home, ".config", "mango-tools", "tools.json"), JSON.stringify({ ...selection(), "de-slop-communication": "off" }));
    const { code, out } = run([]);
    expect(code, out).toBe(0);
    expect(selection()).toEqual({ "mango-mem": "on", "mango-wiki": "on", "mango-orchestration": "on", "de-slop-communication": "off" });
    expect(readFileSync(join(home, ".claude", "settings.json"), "utf8")).toBe(settings);
  }, 120_000);

  test("installs when ~/.local/bin is not on PATH yet, with launchers that do not need bun on PATH", () => {
    const { code, out } = run([], { localBin: false });
    expect(code, out).toBe(0);
    expect(readFileSync(launcher("mango-wiki"), "utf8")).toContain(`bun="${BUN_BIN}"`);
    const wiki = Bun.spawnSync([launcher("mango-wiki"), "ls", "--cwd", home], { env: { HOME: home, PATH: SYSTEM_PATH.join(delimiter) } });
    expect(wiki.exitCode).toBe(0);
  }, 120_000);

  test("a re-run gives a provider installed after the first run its hooks", () => {
    expect(run([]).code).toBe(0);
    expect(existsSync(join(home, ".vibe", "hooks.toml"))).toBe(false);
    const { code, out } = run([], { providers: ["claude", "vibe"] });
    expect(code, out).toBe(0);
    expect(readFileSync(join(home, ".vibe", "hooks.toml"), "utf8")).toContain("mango-tools/adapters/vibe/hooks.ts");
    expect(JSON.parse(readFileSync(join(home, ".config", "mango-tools", "providers.json"), "utf8")).sort()).toEqual(["claude", "vibe"]);
  }, 120_000);

  test("--no-tools skips the step without fetching the package", () => {
    const { code, out } = withoutPackage(() => run(["--no-tools"]));
    expect(code, out).toBe(0);
    for (const name of LAUNCHERS) expect(existsSync(launcher(name))).toBe(false);
  });

  test("fails loudly when the release has no mango-tools package", () => {
    const { code, out } = withoutPackage(() => run([]));
    expect(code).not.toBe(0);
    expect(out).toContain("this release has no usable mango-tools.tgz");
    expect(out).toContain("--no-tools");
  });

  test("fails loudly without bun", () => {
    const { code, out } = run([], { bun: false });
    expect(code).not.toBe(0);
    expect(out).toContain("mango-tools needs bun");
    expect(out).toContain("--no-tools");
  });

  test("fails loudly when mango-tools cannot install and leaves the installed mango alone", () => {
    executable(launcher("mango"), "#!/bin/sh\necho old\n");
    const { code, out } = run([], { providers: [] });
    expect(code).not.toBe(0);
    expect(out).toContain("install.sh: mango-tools did not install");
    expect(readFileSync(launcher("mango"), "utf8")).toContain("echo old");
  }, 120_000);
});
