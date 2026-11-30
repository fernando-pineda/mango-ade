import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CACHE, CONFIG, STATE } from "./paths.ts";
import { choose } from "./select.ts";
import { NAMES, available, load, select, selection } from "./tools.ts";

const SOURCE = join(import.meta.dir, "..");
const ADAPTERS = ["antigravity"];
const NEEDS: Record<string, string[]> = { "bun-tools": ["rg", "diff", "git"], "memory-md": ["git"], "coding-best-practices": ["npx"] };
const USAGE = `usage: mango-tools [--tools a,b | --all]     install or change the installed tools
       mango-tools --off [tool] | --on [tool]  stop or resume the rules of every tool or one, measurements keep running
       mango-tools --stats                     steps per turn by set of active tools
       mango-tools --uninstall [tool] [--purge]
run it as \`npx @mango-ade/tools\` or \`tools/setup.sh\` from the repository
tools: ${NAMES.join(", ")}`;

const fail = (text: string): never => {
  console.error(text);
  process.exit(1);
};
const adapters = () => Promise.all(ADAPTERS.map((name) => import(join(SOURCE, "adapters", name, "install.ts"))));
const known = (name: string) => (NAMES.includes(name) ? name : fail(`unknown tool ${name}\n${USAGE}`));
const installed = () => (existsSync(join(CONFIG, "core")) ? selection() : fail("mango-tools is not installed; run it with no arguments to install"));

async function apply(remove = false) {
  const chosen = selection();
  const on = remove ? [] : await load(NAMES.filter((name) => chosen[name] === "on"), CONFIG);
  for (const adapter of await adapters()) console.log(adapter.install(on, !remove));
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

async function install(args: string[]) {
  const { splash } = await import("./splash.ts");
  await splash();
  const tools = await load(NAMES, SOURCE);
  const usable = tools.filter(available).map((tool) => tool.name);
  const before = existsSync(join(CONFIG, "core")) ? selection() : {};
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
  if (chosen === null) return fail("cancelled, nothing changed");
  const missing = chosen.filter((name) => !usable.includes(name));
  if (missing.length) fail(`not available in this checkout: ${missing.join(", ")}`);
  const commands = [...new Set([...(await adapters()).map((adapter) => adapter.command), ...chosen.flatMap((name) => NEEDS[name] ?? [])])].filter((command) => !Bun.which(command));
  if (commands.length) fail(`mango-tools needs these commands on PATH: ${commands.join(", ")}`);

  for (const name of ["core", "adapters", ...NAMES]) rmSync(join(CONFIG, name), { recursive: true, force: true });
  for (const name of ["core", "adapters", ...chosen]) cpSync(join(SOURCE, name), join(CONFIG, name), { recursive: true });
  for (const tool of tools.filter((tool) => tool.skill && chosen.includes(tool.name))) cpSync(tool.skill!.file, join(CONFIG, tool.name, "SKILL.md"));
  if (chosen.includes("bun-tools")) mkdirSync(join(CONFIG, "recipes"), { recursive: true });
  select(Object.fromEntries(chosen.map((name) => [name, before[name] ?? "on"])));
  await apply();
  if (chosen.includes("bun-tools")) selfTest();
  console.log(`mango-tools installed in ${CONFIG}: ${chosen.join(", ") || "no tools"}. New sessions use them.\n${USAGE}`);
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
    for (const name of ["core", "adapters", ...NAMES, "tools.json", ...ADAPTERS.map((name) => `${name}.json`)]) rmSync(join(CONFIG, name), { recursive: true, force: true });
    if (rest.includes("--purge")) for (const dir of [CONFIG, CACHE, STATE]) rmSync(dir, { recursive: true, force: true });
    console.log(rest.includes("--purge") ? "mango-tools removed with its recipes, memories, history and measurements." : `mango-tools removed. Recipes, memories and review packs stay in ${CONFIG}.`);
  }
} else fail(USAGE);
