import { existsSync } from "node:fs";
import { extname, join } from "node:path";
import { STATE, readJson, slug, writeJson } from "../core/paths.ts";
import { selection, type Context, type Tool, type Verdict } from "../core/tools.ts";
import { recipeList } from "./lib.ts";

const RECIPES_SHOWN = 30;
const REPEAT_MIN_CALLS = 3;
const BINARY = new Set([".png", ".jpg", ".jpeg", ".gif", ".webp", ".pdf", ".ico", ".bmp"]);
const HELPER = { read: "read(path, from, to)", edit: "edit(path, old, new)", write: "write(path, content)", search: "search(pattern, path) or files(glob)" };
const signatures = join(STATE, "script-signatures.json");
const RUNNER = "mango-tools run";
const SCRIPT = /^mango-tools run( [^\n;&|<>`$]*)?( <<'(\w+)'\n(?:(?!\n\3\n)[\s\S])*\n\3)?\s*$/;

function session({ cwd }: Context) {
  const list = recipeList(cwd).slice(0, RECIPES_SHOWN);
  return [
    `bun-tools is active. The only shell command allowed is \`${RUNNER}\`. The native read, edit, write and search tools are blocked for project files.`,
    "Do a whole step in ONE call: put every search, read, edit and command it needs in one script, after a label of 2 to 5 words that says what the step does.",
    `${RUNNER} "Rename createOrder" <<'EOF'`,
    'const hits = await search("createOrder", "src")',
    'await read("src/order.ts", 1, 80)',
    'await edit("src/order.ts", "old text", "new text")',
    'await run("bun test order")',
    "EOF",
    `Helpers print their own result, capped: read(path, from?, to?) search(pattern, path?, {glob, context, fixed}) files(glob, path?) run(cmd) edit(path, old, new) edits(path, [[old, new], ...]) write(path, content) diff(path?) history() undo(scripts?) recipes() recipe(name, args) saveRecipe(name, description, code, {args, project})${hasMem() ? " mem.{ls,get,for,search,set,rm,reindex,dir}" : ""} print(value).`,
    "Pass {quiet: true} as the last argument to get the value without printing it, then print only what matters. Use Promise.all for independent calls.",
    "Text with backticks, quotes or ${}: before the code write a line `<<<OLD`, the raw text, and a line `>>>`; then OLD is a variable.",
    "RECIPES: an individual process that you repeat MUST be saved with saveRecipe before you finish, so the next session runs it in one call. Use an existing recipe when one fits.",
    `Recipes: ${list.map((r) => `${r.name}(${r.args})`).join(", ") || "none yet"}. Details: recipes(). Full guide: skill bun-tools.`,
  ].join("\n");
}

function reminder({ cwd }: Context) {
  const names = recipeList(cwd).slice(0, RECIPES_SHOWN).map((r) => r.name).join(", ");
  return `bun-tools: one \`${RUNNER} "label" <<'EOF'\` script per step, with all its searches, reads, edits and commands. A process you repeat MUST become a recipe with saveRecipe before you finish. Recipes: ${names || "none yet"}.`;
}

const hasMem = () => selection()["mango-mem"] === "on" && existsSync(join(import.meta.dir, "../mango-mem/lib.ts"));
const scriptOf = (command: string) => command.match(/<<-?\s*['"]?(\w+)['"]?\n([\s\S]*?)\n\1\s*$/)?.[2] ?? "";

function signature(script: string) {
  const code = script.replace(/^<<<\w+\n[\s\S]*?\n>>>$/gm, "").replace(/(["'`])(?:\\.|(?!\1)[^\\])*\1/g, "S").replace(/\d+/g, "N").replace(/\s+/g, " ").trim();
  const calls = code.match(/\b(read|search|files|run|edits?|write|diff|mem\.\w+)\(/g)?.length ?? 0;
  return calls >= REPEAT_MIN_CALLS ? Bun.hash(code).toString(36) : null;
}

function gate({ call, cwd, model, mine }: Context): Verdict {
  const { kind, name, command, path } = call!;
  if (kind === "shell") {
    if (!SCRIPT.test(command)) {
      if (hasMem() && /^mango(-mem|-tools\s+mem)\b/.test(command.trim())) {
        return { deny: `bun-tools: use \`mem.*\` helpers inside one \`${RUNNER}\` script instead of calling \`mango-mem\` directly:\n${RUNNER} "Query memories" <<'EOF'\nawait mem.for("path/to/file")\nEOF` };
      }
      return { deny: `bun-tools: the only shell command allowed is one \`${RUNNER}\` script, with nothing after its EOF line. Put this command and the other steps you need in it:\n${RUNNER} "label" <<'EOF'\nawait run(${JSON.stringify(command.slice(0, 200))})\nEOF` };
    }
    writeJson(join(STATE, "sessions", `${slug(cwd)}.json`), { model });
    const script = scriptOf(command);
    mine.scripts = (mine.scripts ?? 0) + 1;
    if (/\bsaveRecipe\(/.test(script)) mine.recipesSaved = (mine.recipesSaved ?? 0) + 1;
    if (/\brecipe\(/.test(script) || /^mango-tools run recipe\s/.test(command)) mine.recipesRun = (mine.recipesRun ?? 0) + 1;
    const sig = signature(script);
    if (sig) {
      const seen = readJson(signatures, {});
      seen[sig] = { count: (seen[sig]?.count ?? 0) + 1, asked: seen[sig]?.asked ?? false };
      writeJson(signatures, seen);
      if (seen[sig].count >= 2 && !seen[sig].asked) mine.repeated = sig;
    }
    return "allow";
  }
  if (kind === "other") return undefined;
  if (call!.harnessPath || (kind === "read" && BINARY.has(extname(path).toLowerCase()))) return "ask";
  return { deny: `bun-tools: ${name} is blocked. Use ${HELPER[kind]} inside one script with the other steps you need:\n${RUNNER} "label" <<'EOF'\n...\nEOF` };
}

function stop({ mine }: Context) {
  if (!mine.repeated || mine.recipesSaved) return null;
  const seen = readJson(signatures, {});
  seen[mine.repeated].asked = true;
  writeJson(signatures, seen);
  mine.repeated = null;
  return "bun-tools: you ran the same kind of script before. Save it now with saveRecipe(name, description, code, {args}) so it is one call next time, then finish. If a listed recipe already does it or it cannot be reused, finish without saving.";
}

export default {
  name: "bun-tools",
  description: "One Bun script per step, with edit history, undo and recipes.",
  needs: ["rg", "diff", "git"],
  skill: { name: "bun-tools", file: join(import.meta.dir, "SKILL.md") },
  session,
  reminder,
  gates: ["shell", "read", "edit", "write", "search"],
  gate,
  stop,
} satisfies Tool;
