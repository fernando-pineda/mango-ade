import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { CONFIG, mainRoot, slug } from "../core/paths.ts";
import type { Context, Tool } from "../core/tools.ts";

const INDEX_LINES = 40;
const WORK_CALLS = 3;
const ROOT = join(CONFIG, "memory");
const dirOf = (cwd: string) => join(ROOT, slug(mainRoot(cwd)));

function session({ cwd }: Context) {
  const dir = dirOf(cwd);
  const index = join(dir, "MEMORY.md");
  const lines = existsSync(index) ? readFileSync(index, "utf8").trim().split("\n") : [];
  const shown = lines.length > INDEX_LINES ? [...lines.slice(0, INDEX_LINES), `... ${lines.length - INDEX_LINES} more lines in ${index}; shorten the index ...`] : lines;
  return [
    `memory-md: this project's memory is in ${dir}, outside the repository. Never write memory files inside the project.`,
    "MEMORY.md is the index, one line per memory: `- [Title](file.md): one-line summary`. Each memory is its own file with frontmatter `name`, `description`, `type` (user, feedback, project or reference) and a short body.",
    "Read a memory file before working on what it covers.",
    "Save a memory in the same turn when the user states a decision, corrects you or shares a preference, and when you learn a fact that the code does not show: how to reach a machine or a service, where something lives outside the repository, a command or a procedure that worked, a constraint. Do not ask the user first. Update or delete a memory that is wrong or outdated instead of adding a second one.",
    "Do not save what the code or the git history already shows. Format and examples: skill memory-md.",
    shown.length ? `Index:\n${shown.join("\n")}` : "Index: no memories yet.",
  ].join("\n");
}

const reminder = ({ cwd }: Context) => `memory-md: save decisions, corrections and facts the code does not show (machines, locations, procedures that worked) in ${dirOf(cwd)} (index MEMORY.md) in this turn, without asking; fix or delete outdated memories.`;

function after({ call, turn }: Context) {
  const saves = call!.kind === "shell" ? /\b(write|edits?)\(\s*["'`][^"'`]*mango-tools\/memory\//.test(call!.command) : (call!.kind === "edit" || call!.kind === "write") && call!.path.startsWith(ROOT);
  turn.calls = (turn.calls ?? 0) + 1;
  if (saves) turn.saved = true;
}

const stop = ({ cwd, turn }: Context) =>
  turn.calls >= WORK_CALLS && !turn.saved
    ? `memory-md: this turn took ${turn.calls} tool calls and saved no memory. Save now in ${dirOf(cwd)} what a new session would have to find out again: a decision or correction from the user, how to reach a machine or a service, where something lives outside the repository, a procedure that worked. Update the memory that already covers it. If the turn produced nothing of that kind, finish.`
    : null;

export default {
  name: "memory-md",
  description: "Per-project memory outside the repo, kept up every turn.",
  needs: ["git"],
  skill: { name: "memory-md", file: join(import.meta.dir, "SKILL.md") },
  session,
  reminder,
  after,
  stop,
} satisfies Tool;
