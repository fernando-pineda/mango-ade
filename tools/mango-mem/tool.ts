import { existsSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { bucketOfFile, markMemorySaved, wasMemorySavedSince } from "../core/paths.ts";
import { selection, type Context, type Tool } from "../core/tools.ts";
import { GLOBAL_BUCKET, bucketInfo } from "./lib.ts";

const INDEX_LINES = 40;
const WORK_CALLS = 3;

function readIndex(file: string): string[] {
  if (!existsSync(file)) return [];
  const text = readFileSync(file, "utf8").trim();
  return text ? text.split("\n") : [];
}

function session({ cwd }: Context) {
  const info = bucketInfo({ cwd });
  const lines = readIndex(info.index);
  const shown = lines.length > INDEX_LINES ? [...lines.slice(0, INDEX_LINES), `... ${lines.length - INDEX_LINES} more lines; use for/search to find memories ...`] : lines;
  const globalLines = readIndex(join(GLOBAL_BUCKET, "MEMORY.md"));
  const usesBun = selection()["bun-tools"] === "on";
  const cmds = usesBun
    ? "Inside `mango-tools run`, use `mem.for(path)`, `mem.get(id)`, `mem.ls()`, `mem.search(query)`, `mem.set(id, body, {description, type, paths})`, `mem.rm(id)`, `mem.reindex()`."
    : "Use `mango-mem for <path>`, `mango-mem get <id>`, `mango-mem ls`, `mango-mem search <q>`, `mango-mem set <id> -d \"...\" -t project -p \"src/**\"`, `mango-mem rm <id>`.";
  return [
    `mango-mem: project memories live in ${info.dir} (outside the repository). Never write memory files inside the repository.`,
    cmds,
    "Before editing a file or area, check `mem.for(path)` / `mango-mem for <path>` so you load path-scoped memories for what you touch.",
    "Save a memory in the same turn when the user states a decision, corrects you or shares a preference, or when you learn a non-code fact (machines, external paths, procedures, constraints). Do not ask first. Update or delete outdated memories instead of adding duplicates; pass `paths` globs when a memory applies to specific directories or files.",
    "Do not save what the code or git history already shows. Full guide: skill mango-mem.",
    shown.length ? `Index:\n${shown.join("\n")}` : "Index: no memories yet.",
    ...(globalLines.length ? [`Global index:\n${globalLines.slice(0, 15).join("\n")}`] : []),
  ].join("\n");
}

function reminder() {
  const usesBun = selection()["bun-tools"] === "on";
  return usesBun
    ? "mango-mem: check `mem.for(path)` before editing an area; save decisions, corrections and non-code facts in this turn via `mem.set(id, body, {description, type, paths})` without asking; fix or remove outdated memories."
    : "mango-mem: check `mango-mem for <path>` before editing an area; save decisions, corrections and non-code facts in this turn via `mango-mem set` without asking; fix or remove outdated memories.";
}

function after({ call, cwd, turn, turnStarted }: Context) {
  turn.calls = (turn.calls ?? 0) + 1;
  if (call && (call.kind === "edit" || call.kind === "write") && call.path) {
    const bucket = bucketOfFile(resolve(cwd, call.path));
    if (bucket) {
      markMemorySaved(bucket);
      turn.saved = true;
    }
  }
  const info = bucketInfo({ cwd });
  if (wasMemorySavedSince([info.dir, GLOBAL_BUCKET], turnStarted)) turn.saved = true;
}

const stop = ({ turn }: Context) =>
  (turn.calls ?? 0) >= WORK_CALLS && !turn.saved
    ? `mango-mem: this turn took ${turn.calls} tool calls and saved no memory. Save now via \`mem.set\` / \`mango-mem set\` what a new session would have to find out again: a decision or correction from the user, how to reach a machine or service, where something lives outside the repository, or a procedure that worked. Update the memory that already covers it. If the turn produced nothing of that kind, finish.`
    : null;

export default {
  name: "mango-mem",
  description: "Markdown memories with path scoping, CLI and bun-tools helpers.",
  needs: ["git"],
  skill: { name: "mango-mem", file: join(import.meta.dir, "SKILL.md") },
  session,
  reminder,
  after,
  stop,
} satisfies Tool;
