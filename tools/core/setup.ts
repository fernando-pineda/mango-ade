import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { doctor, newer, requirements } from "./doctor.ts";
import { link, unlink } from "./launcher.ts";
import { header } from "./logo.ts";
import { CACHE, CONFIG, STATE, readJson, tilde } from "./paths.ts";
import { choose } from "./select.ts";
import { NAMES, available, load, select, selection } from "./tools.ts";
import { bold, dim, step } from "./ui.ts";

const SOURCE = join(import.meta.dir, "..");
const ADAPTERS = ["antigravity"];
const PACKAGE = readJson(join(SOURCE, "package.json"), {});
const VERSION = PACKAGE.version;
const USAGE = `usage: mango-tools [--tools a,b | --all]     install or change the installed tools
       mango-tools run "label" <<'EOF'       run one bun-tools script; also run recipe <name>, recipes, history, undo [n]
       mango-tools --update                    install the newest version from npm with the same tools
       mango-tools --doctor                    check bun, the harness, the hooks, the skills and the mango daemon
       mango-tools --off [tool] | --on [tool]  stop or resume the rules of every tool or one, measurements keep running
       mango-tools --stats                     steps per turn by set of active tools
       mango-tools --uninstall [tool] [--purge]
before it is installed, run it as \`npx @mango-ade/tools\` or \`tools/setup.sh\` from the repository
tools: ${NAMES.join(", ")}`;

const fail = (text: string): never => {
  console.error(text);
  process.exit(1);
};
const adapters = () => Promise.all(ADAPTERS.map((name) => import(join(SOURCE, "adapters", name, "install.ts"))));
const known = (name: string) => (NAMES.includes(name) ? name : fail(`unknown tool ${name}\n${USAGE}`));
const isInstalled = () => existsSync(join(CONFIG, "core"));
const installed = () => (isInstalled() ? selection() : fail("mango-tools is not installed; run it with no arguments to install"));
const active = () => load(NAMES.filter((name) => selection()[name] === "on"), CONFIG);

async function apply(remove = false) {
  const on = remove ? [] : await active();
  for (const adapter of await adapters()) adapter.install(on, !remove);
}

async function check() {
  console.log(`\n ${bold("Doctor")}`);
  return doctor(isInstalled() ? await active() : await load(NAMES, SOURCE), await adapters(), isInstalled(), PACKAGE);
}

function selfTest() {
  const dir = mkdtempSync(join(tmpdir(), "mango-tools-"));
  writeFileSync(join(dir, "file.txt"), "one\n");
  const script = 'await edit("file.txt", "one", "two", {quiet: true})\nif ((await read("file.txt", {quiet: true})) !== "two") throw new Error("edit failed")\nawait undo({quiet: true})';
  const run = Bun.spawnSync(["bun", join(CONFIG, "bun-tools/run.ts")], { cwd: dir, stdin: Buffer.from(script), env: { ...process.env, XDG_CACHE_HOME: join(dir, "cache") } });
  const ok = run.exitCode === 0 && readFileSync(join(dir, "file.txt"), "utf8") === "one\n";
  rmSync(dir, { recursive: true });
  if (!ok) fail(`bun-tools self-test failed\n${run.stdout}${run.stderr}`);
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
  const chosen = args.includes("--all")
    ? usable
    : flag >= 0
      ? (args[flag + 1] ?? "").split(",").filter(Boolean).map(known)
      : process.stdin.isTTY && process.stdout.isTTY
        ? await choose("Select the tools to install", tools.map((tool) => ({ name: tool.name, description: tool.description, checked: Object.keys(before).length ? tool.name in before : true, unavailable: available(tool) ? undefined : `not available: ${tool.skill!.file} is missing` })))
        : Object.keys(before).length
          ? Object.keys(before)
          : fail(`no terminal to ask in: pass --tools or --all\n${USAGE}`);
  if (chosen === null) return fail(" cancelled, nothing changed");
  const unusable = chosen.filter((name) => !usable.includes(name));
  if (unusable.length) fail(`not available in this checkout: ${unusable.join(", ")}`);
  const missing = requirements(tools.filter((tool) => chosen.includes(tool.name)), await adapters()).filter((item) => item.state === "fail");
  if (missing.length) fail(missing.map((item) => `${item.label}: ${item.detail}`).join("\n"));

  const blocked = link();
  if (blocked) fail(blocked);
  for (const name of ["core", "adapters", "package.json", ...NAMES]) rmSync(join(CONFIG, name), { recursive: true, force: true });
  for (const name of ["core", "adapters", "package.json", ...chosen]) cpSync(join(SOURCE, name), join(CONFIG, name), { recursive: true });
  for (const tool of tools.filter((tool) => tool.skill && chosen.includes(tool.name))) cpSync(tool.skill!.file, join(CONFIG, tool.name, "SKILL.md"));
  if (chosen.includes("bun-tools")) mkdirSync(join(CONFIG, "recipes"), { recursive: true });
  select(Object.fromEntries(chosen.map((name) => [name, before[name] ?? "on"])));
  await apply();
  console.log(`\n ${bold("Install")}`);
  step("ok", `${chosen.length} tools`, tilde(CONFIG));
  if (chosen.includes("bun-tools")) {
    selfTest();
    step("ok", "bun-tools self-test", "edit, read, undo");
  }
  const healthy = await check();
  console.log(`\n ${healthy ? "Ready. New agent sessions use the tools." : "Installed, with problems to fix above."}\n ${dim("mango-tools --help lists every command")}\n`);
}

function toggle(state: "on" | "off", tool?: string) {
  const chosen = installed();
  const names = tool ? [known(tool)].filter((name) => name in chosen || fail(`${name} is not installed`)) : Object.keys(chosen);
  select({ ...chosen, ...Object.fromEntries(names.map((name) => [name, state])) });
  return names;
}

const [command = "install", ...rest] = Bun.argv.slice(2);
const target = rest.find((arg) => !arg.startsWith("--"));

if (command === "--help" || command === "-h") console.log(USAGE);
else if (command === "run") {
  const runner = join(SOURCE, "bun-tools/run.ts");
  if (!existsSync(runner)) fail("bun-tools is not installed");
  await (await import(runner)).run(rest);
}
else if (command === "--update") latest(["--tools", Object.keys(installed()).join(",")]);
else if (command === "--doctor" || command === "doctor") process.exit((await check()) ? 0 : 1);
else if (command === "install" || command === "--tools" || command === "--all") await install(Bun.argv.slice(2));
else if (command === "--off" || command === "--on") {
  const names = toggle(command === "--on" ? "on" : "off", target);
  await apply();
  console.log(command === "--on" ? `on: ${names.join(", ")}` : `off: ${names.join(", ")}. Nothing of theirs is blocked or injected, measurements keep running.`);
} else if (command === "--stats") {
  installed();
  await (await import("./stats.ts")).stats();
} else if (command === "--uninstall") {
  const chosen = installed();
  if (target) {
    if (!(known(target) in chosen)) fail(`${target} is not installed`);
    delete chosen[target];
    select(chosen);
    await apply();
    rmSync(join(CONFIG, target), { recursive: true });
    console.log(`${target} removed. Its saved data stays in ${CONFIG}.`);
  } else {
    await apply(true);
    unlink();
    for (const name of ["core", "adapters", "package.json", ...NAMES, "tools.json", ...ADAPTERS.map((name) => `${name}.json`)]) rmSync(join(CONFIG, name), { recursive: true, force: true });
    if (rest.includes("--purge")) for (const dir of [CONFIG, CACHE, STATE]) rmSync(dir, { recursive: true, force: true });
    console.log(rest.includes("--purge") ? "mango-tools removed with its recipes, memories, history and measurements." : `mango-tools removed. Recipes, memories and review packs stay in ${CONFIG}.`);
  }
} else fail(USAGE);
