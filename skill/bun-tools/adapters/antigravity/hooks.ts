import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { extname, join, resolve } from "node:path";
import { CONFIG, STATE, readJson, recipeList, slug, writeJson } from "../../lib.ts";

const RECIPES_SHOWN = 30;
const REPEAT_MIN_CALLS = 3;
const BINARY = new Set([".png", ".jpg", ".jpeg", ".gif", ".webp", ".pdf", ".ico", ".bmp"]);
const BLOCKED = "read_file|edit_file|write_file|view_file|grep_search|find|list_directory|code_search";
export const MATCHER = `run_command|${BLOCKED}`;

const runner = `bun ${join(CONFIG, "run.ts").replace(homedir(), "~")}`;

function intro(cwd: string) {
  const list = recipeList(cwd).slice(0, RECIPES_SHOWN);
  return [
    "bun-tools is active. Shell commands must start with `bun`. The native read, edit, write and search tools are blocked for project files.",
    "Do a whole step in ONE call: put every search, read, edit and command it needs in one script.",
    `${runner} <<'EOF'`,
    'const hits = await search("createOrder", "src")',
    'await read("src/order.ts", 1, 80)',
    'await edit("src/order.ts", "old text", "new text")',
    'await run("bun test order")',
    "EOF",
    "Helpers print their own result, capped: read(path, from?, to?) search(pattern, path?, {glob, context, fixed}) files(glob, path?) run(cmd) edit(path, old, new) edits(path, [[old, new], ...]) write(path, content) diff(path?) history() undo(scripts?) recipes() recipe(name, args) saveRecipe(name, description, code, {args, project}) print(value).",
    "Pass {quiet: true} as the last argument to get the value without printing it, then print only what matters. Use Promise.all for independent calls.",
    "Text with backticks, quotes or ${}: before the code write a line `<<<OLD`, the raw text, and a line `>>>`; then OLD is a variable.",
    "RECIPES: an individual process that you repeat MUST be saved with saveRecipe before you finish, so the next session runs it in one call. Use an existing recipe when one fits.",
    `Recipes: ${list.map((r) => `${r.name}(${r.args})`).join(", ") || "none yet"}. Details: recipes(). Full guide: skill bun-tools.`,
  ].join("\n");
}

function reminder(cwd: string) {
  const names = recipeList(cwd).slice(0, RECIPES_SHOWN).map((r) => r.name).join(", ");
  return `bun-tools reminder: one \`${runner} <<'EOF'\` script per step, with all its searches, reads, edits and commands. A process you repeat MUST become a recipe with saveRecipe before you finish. Recipes: ${names || "none yet"}.`;
}

const message = (text: string) => ({ injectSteps: [{ systemMessage: { systemMessage: text } }] });

function scriptOf(command: string) {
  return command.match(/<<-?\s*['"]?(\w+)['"]?\n([\s\S]*?)\n\1\s*$/)?.[2] ?? "";
}

function signature(script: string) {
  const code = script.replace(/^<<<\w+\n[\s\S]*?\n>>>$/gm, "").replace(/(["'`])(?:\\.|(?!\1)[^\\])*\1/g, "S").replace(/\d+/g, "N").replace(/\s+/g, " ").trim();
  const calls = code.match(/\b(read|search|files|run|edits?|write|diff)\(/g)?.length ?? 0;
  return calls >= REPEAT_MIN_CALLS ? Bun.hash(code).toString(36) : null;
}

function allowedPath(path: string, input: any) {
  const full = resolve(input.cwd ?? ".", path ?? "");
  return full.startsWith(join(homedir(), ".gemini")) || full.startsWith(input.artifactDirectoryPath ?? "\0") || full.includes("/skills/");
}

function gate(input: any, conv: any) {
  const { name, args } = input.toolCall;
  if (name === "run_command") {
    const command = String(args.CommandLine ?? "").trim();
    if (!/^bun(\s|$)/.test(command)) return `bun-tools: shell commands must start with \`bun\`. Put this command and the other steps you need in one script:\n${runner} <<'EOF'\nawait run(${JSON.stringify(command.slice(0, 200))})\nEOF`;
    const script = scriptOf(command);
    conv.scripts += 1;
    if (/\bsaveRecipe\(/.test(script)) conv.recipesSaved += 1;
    if (/\brecipe\(/.test(script) || /run\.ts\s+recipe\s/.test(command)) conv.recipesRun += 1;
    const sig = signature(script);
    if (sig) {
      const seen = readJson(join(STATE, "signatures.json"), {});
      seen[sig] = { count: (seen[sig]?.count ?? 0) + 1, asked: seen[sig]?.asked ?? false };
      writeJson(join(STATE, "signatures.json"), seen);
      if (seen[sig].count >= 2 && !seen[sig].asked) conv.repeated = sig;
    }
    return null;
  }
  const path = args.Path ?? args.AbsolutePath ?? args.TargetFile ?? "";
  if (allowedPath(path, input) || (name === "read_file" && BINARY.has(extname(path).toLowerCase()))) return "";
  const helper = name === "edit_file" ? "edit(path, old, new)" : name === "write_file" ? "write(path, content)" : name === "read_file" || name === "view_file" ? "read(path, from, to)" : "search(pattern, path) or files(glob)";
  return `bun-tools: ${name} is blocked. Use ${helper} inside one script with the other steps you need:\n${runner} <<'EOF'\n...\nEOF`;
}

if (import.meta.main) {
  const input = JSON.parse(await Bun.stdin.text());
  const event = input.hookEventName;
  const off = existsSync(join(STATE, "off"));
  const file = join(STATE, "conversations", `${input.conversationId}.json`);
  const conv = readJson(file, { id: input.conversationId, cwd: input.cwd, started: Date.now(), turns: 0, invocations: 0, tools: {}, denied: 0, scripts: 0, recipesSaved: 0, recipesRun: 0, repeated: null });
  conv.model = input.modelName;
  conv.mode = off ? "off" : "on";
  conv.updated = Date.now();
  let output: any = {};

  if (event === "SessionStart" && !off) output = message(intro(input.cwd));
  if (event === "PreInvocation") {
    conv.invocations += 1;
    if (input.invocationNum === 0) {
      conv.turns += 1;
      if (conv.turns > 1 && !off) output = message(reminder(input.cwd));
    }
  }
  if (event === "PreToolUse") {
    writeJson(join(STATE, "sessions", `${slug(input.cwd)}.json`), { model: input.modelName });
    const reason = gate(input, conv);
    if (reason) conv.denied += 1;
    output = reason ? { decision: "deny", reason } : { decision: reason === null ? "allow" : "ask" };
  }
  if (event === "PostToolUse") conv.tools[input.toolCall.name] = (conv.tools[input.toolCall.name] ?? 0) + 1;
  if (event === "Stop") {
    output = { decision: "stop" };
    if (!off && conv.repeated && conv.recipesSaved === 0 && !input.continuationActive && input.terminationReason === "NO_TOOL_CALL") {
      const seen = readJson(join(STATE, "signatures.json"), {});
      seen[conv.repeated].asked = true;
      writeJson(join(STATE, "signatures.json"), seen);
      conv.repeated = null;
      output = { decision: "continue", reason: "bun-tools: you ran the same kind of script before. Save it now with saveRecipe(name, description, code, {args}) so it is one call next time, then finish. If a listed recipe already does it or it cannot be reused, finish without saving." };
    }
  }

  writeJson(file, conv);
  console.log(JSON.stringify(output));
}
