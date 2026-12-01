import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { canonicalAdapter, detectedAdapters, discoverAdapterIds, loadAdapters } from "../adapters/registry.ts";
import { doctor, newer, requirements } from "./doctor.ts";
import { link, unlink } from "./launcher.ts";
import { header } from "./logo.ts";
import { CACHE, CONFIG, STATE, readJson, tilde, writeJson } from "./paths.ts";
import { choose } from "./select.ts";
import { LEGACY, NAMES, available, canonicalTool, load, select, selection, type Adapter } from "./tools.ts";
import { bold, dim, step } from "./ui.ts";

const SOURCE = join(import.meta.dir, "..");
const PACKAGE = readJson(join(SOURCE, "package.json"), {});
const VERSION = PACKAGE.version;
const PROVIDERS_FILE = join(CONFIG, "providers.json");
const USAGE = `usage: mango-tools [--tools a,b | --all] [--providers a,b]  install or change the installed tools
       mango-tools run "label" <<'EOF'                      run one bun-tools script; also run recipe <name>, recipes, history, undo [n]
       mango-tools mem <cmd> [args]                         manage markdown memories (same as mango-mem)
       mango-tools --update                                 install the newest version from npm with the same tools
       mango-tools --doctor                                 check bun, providers, hooks, skills and the mango daemon
       mango-tools --off [tool] | --on [tool]               stop or resume the rules of every tool or one, measurements keep running
       mango-tools --stats                                  steps per turn by set of active tools
       mango-tools --uninstall [tool] [--purge]
before it is installed, run it as \`npx @mango-ade/tools\` or \`tools/setup.sh\` from the repository
tools: ${NAMES.join(", ")}
providers: ${discoverAdapterIds(SOURCE).join(", ")}`;

const fail = (text: string): never => {
  console.error(text);
  process.exit(1);
};
const allAdapters = (root = SOURCE) => loadAdapters(root);
const known = (raw: string) => {
  const name = canonicalTool(raw);
  return NAMES.includes(name) ? name : fail(`unknown tool ${raw}\n${USAGE}`);
};
const knownAdapter = (raw: string, valid: readonly string[]) => {
  const id = canonicalAdapter(raw);
  return valid.includes(id) ? id : fail(`unknown provider ${raw}\n${USAGE}`);
};
const isInstalled = () => existsSync(join(CONFIG, "core"));
const installed = () => (isInstalled() ? selection() : fail("mango-tools is not installed; run it with no arguments to install"));
const active = () => load(NAMES.filter((name) => selection()[name] === "on"), CONFIG);

function savedProviderIds(): string[] | null {
  const stored = readJson(PROVIDERS_FILE, null);
  return Array.isArray(stored) ? stored.filter((item): item is string => typeof item === "string") : null;
}

async function targetAdapters(explicitIds?: readonly string[], root = SOURCE): Promise<Adapter[]> {
  const all = await allAdapters(root);
  if (explicitIds && explicitIds.length > 0) {
    const valid = all.map((adapter) => adapter.id);
    const chosen = new Set(explicitIds.map((raw) => knownAdapter(raw, valid)));
    return all.filter((adapter) => chosen.has(adapter.id));
  }
  const saved = savedProviderIds();
  if (saved && saved.length > 0) {
    const set = new Set(saved);
    return all.filter((adapter) => set.has(adapter.id));
  }
  const detected = detectedAdapters(all);
  return detected.length > 0 ? detected : all.filter((adapter) => adapter.id === "antigravity");
}

async function apply(remove = false, explicitIds?: readonly string[]) {
  const on = remove ? [] : await active();
  const root = isInstalled() ? CONFIG : SOURCE;
  const targets = remove ? await allAdapters(root) : await targetAdapters(explicitIds, root);
  for (const adapter of targets) adapter.install(on, !remove);
}

async function check() {
  console.log(`\n ${bold("Doctor")}`);
  return doctor(isInstalled() ? await active() : await load(NAMES, SOURCE), await allAdapters(SOURCE), isInstalled(), PACKAGE);
}

function selfTest(withBun: boolean, withMem: boolean) {
  const dir = mkdtempSync(join(tmpdir(), "mango-tools-"));
  try {
    if (withBun) {
      writeFileSync(join(dir, "file.txt"), "one\n");
      const script = 'await edit("file.txt", "one", "two", {quiet: true})\nif ((await read("file.txt", {quiet: true})) !== "two") throw new Error("edit failed")\nawait undo({quiet: true})';
      const run = Bun.spawnSync(["bun", join(CONFIG, "bun-tools/run.ts")], { cwd: dir, stdin: Buffer.from(script), env: { ...process.env, XDG_CACHE_HOME: join(dir, "cache") } });
      const ok = run.exitCode === 0 && readFileSync(join(dir, "file.txt"), "utf8") === "one\n";
      if (!ok) fail(`bun-tools self-test failed\n${run.stdout}${run.stderr}`);
    }
    if (withMem) {
      const env = { ...process.env, XDG_CONFIG_HOME: join(dir, "config"), XDG_STATE_HOME: join(dir, "state") };
      const setRun = Bun.spawnSync(["bun", join(CONFIG, "mango-mem/cli.ts"), "set", "smoke/test", "hello body", "-d", "smoke", "-p", "src/**", "--cwd", dir], { env });
      const forRun = Bun.spawnSync(["bun", join(CONFIG, "mango-mem/cli.ts"), "for", "src/a.ts", "--cwd", dir, "--json"], { env });
      if (setRun.exitCode !== 0 || forRun.exitCode !== 0 || !forRun.stdout.toString().includes("smoke/test")) {
        fail(`mango-mem self-test failed\n${setRun.stdout}${setRun.stderr}\n${forRun.stdout}${forRun.stderr}`);
      }
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

function latest(args: string[]): never {
  process.exit(Bun.spawnSync(["npx", "--yes", `${PACKAGE.name}@latest`, ...args], { stdio: ["inherit", "inherit", "inherit"] }).exitCode ?? 1);
}

async function install(args: string[]) {
  if (SOURCE === CONFIG) latest(args);
  await header(VERSION);
  const update = await newer(PACKAGE);
  if (update) step("warn", `version ${VERSION}`, update);
  const tools = await load(NAMES, SOURCE);
  const usable = tools.filter(available).map((tool) => tool.name);
  const before = isInstalled() ? selection() : {};
  const flag = args.indexOf("--tools");
  const providersFlag = args.indexOf("--providers");
  const explicitProviders = providersFlag >= 0 ? (args[providersFlag + 1] ?? "").split(",").filter(Boolean) : undefined;
  const chosenRaw = args.includes("--all")
    ? usable
    : flag >= 0
      ? (args[flag + 1] ?? "").split(",").filter(Boolean).map(known)
      : process.stdin.isTTY && process.stdout.isTTY
        ? await choose("Select the tools to install", tools.map((tool) => ({ name: tool.name, description: tool.description, checked: Object.keys(before).length ? tool.name in before : true, unavailable: available(tool) ? undefined : `not available: ${tool.skill!.file} is missing` })))
        : Object.keys(before).length
          ? Object.keys(before)
          : fail(`no terminal to ask in: pass --tools or --all\n${USAGE}`);
  if (!chosenRaw) return;
  const chosen = [...new Set(chosenRaw)];
  const selected = tools.filter((tool) => chosen.includes(tool.name));
  const missing = selected.filter((tool) => !available(tool));
  if (missing.length) fail(`not available: ${missing.map((tool) => tool.name).join(", ")}`);

  const adapters = await allAdapters(SOURCE);
  const targets = await targetAdapters(explicitProviders, SOURCE);
  const bad = requirements(selected, adapters).filter((check) => check.state === "fail");
  if (bad.length) {
    for (const check of bad) step(check.state, check.label, check.detail);
    process.exit(1);
  }

  console.log(`\n ${bold("Installing")}`);
  mkdirSync(CONFIG, { recursive: true });
  for (const name of ["core", "adapters", "package.json", "bin.js", "mem.js"]) {
    rmSync(join(CONFIG, name), { recursive: true, force: true });
    cpSync(join(SOURCE, name), join(CONFIG, name), { recursive: true });
  }
  for (const name of [...NAMES, ...Object.keys(LEGACY)]) rmSync(join(CONFIG, name), { recursive: true, force: true });
  for (const name of chosen) cpSync(join(SOURCE, name), join(CONFIG, name), { recursive: true });
  for (const tool of tools.filter((tool) => tool.skill && chosen.includes(tool.name))) {
    cpSync(tool.skill!.file, join(CONFIG, tool.name, "SKILL.md"));
  }
  if (chosen.includes("bun-tools")) mkdirSync(join(CONFIG, "recipes"), { recursive: true });
  select(Object.fromEntries(chosen.map((name) => [name, before[name] ?? "on"])));
  writeJson(PROVIDERS_FILE, targets.map((adapter) => adapter.id));
  step("ok", "tools", `${chosen.length} in ${tilde(CONFIG)}`);
  const withMem = chosen.includes("mango-mem");
  const linkError = link(withMem);
  if (linkError) fail(linkError);
  step("ok", "launchers", withMem ? "mango-tools, mango-mem" : "mango-tools");
  await apply(false, targets.map((adapter) => adapter.id));
  step("ok", "providers", targets.map((adapter) => adapter.id).join(", "));
  selfTest(chosen.includes("bun-tools"), withMem);
  step("ok", "self-test", "passed");

  if (!(await check())) process.exit(1);
  console.log(`\n ${dim("Start a new session in your coding agent CLI for the installed tools to take effect.")}`);
}

const [command = "install", ...rest] = Bun.argv.slice(2);
const target = rest.find((arg) => !arg.startsWith("--"));
if (command === "--help" || command === "-h") console.log(USAGE);
else if (command === "--version" || command === "-v") console.log(VERSION);
else if (command === "run") {
  const runner = join(SOURCE, "bun-tools/run.ts");
  if (!existsSync(runner)) fail("bun-tools is not installed");
  await (await import(runner)).run(rest);
} else if (command === "mem") {
  const cli = join(SOURCE, "mango-mem/cli.ts");
  if (!existsSync(cli)) fail("mango-mem is not installed");
  process.exit(await (await import(cli)).main(rest));
} else if (command === "--update") latest(["--tools", Object.keys(installed()).join(",")]);
else if (command === "--doctor" || command === "doctor") process.exit((await check()) ? 0 : 1);
else if (command === "install" || command === "--tools" || command === "--all" || command === "--providers") await install(Bun.argv.slice(2));
else if (command === "--off" || command === "--on") {
  const names = (() => {
    const chosen = installed();
    const list = target ? [known(target)] : Object.keys(chosen);
    for (const name of list) {
      if (!(name in chosen)) fail(`${name} is not installed`);
      chosen[name] = command === "--on" ? "on" : "off";
    }
    select(chosen);
    return list;
  })();
  await apply();
  console.log(command === "--on" ? `on: ${names.join(", ")}` : `off: ${names.join(", ")}. Nothing of theirs is blocked or injected, measurements keep running.`);
} else if (command === "--stats") {
  installed();
  await (await import("./stats.ts")).stats();
} else if (command === "--uninstall") {
  const chosen = installed();
  if (target) {
    const name = known(target);
    if (!(name in chosen)) fail(`${target} is not installed`);
    delete chosen[name];
    select(chosen);
    await apply();
    if (name === "mango-mem") unlink(["mango-mem"]);
    rmSync(join(CONFIG, name), { recursive: true, force: true });
    console.log(`${name} removed. Its saved data stays in ${CONFIG}.`);
  } else {
    const ids = discoverAdapterIds(isInstalled() ? CONFIG : SOURCE);
    await apply(true);
    unlink();
    for (const name of ["core", "adapters", "package.json", "bin.js", "mem.js", ...NAMES, ...Object.keys(LEGACY), "tools.json", "providers.json", ...ids.map((id) => `${id}.json`)]) {
      rmSync(join(CONFIG, name), { recursive: true, force: true });
    }
    if (rest.includes("--purge")) for (const dir of [CONFIG, CACHE, STATE]) rmSync(dir, { recursive: true, force: true });
    console.log(rest.includes("--purge") ? "mango-tools removed with its recipes, memories, history and measurements." : `mango-tools removed. Recipes, memories and review packs stay in ${CONFIG}.`);
  }
} else fail(USAGE);