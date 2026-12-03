import { join, resolve } from "node:path";
import { bucketOfFile, dirAnchor, markMemorySaved, slug, wasMemorySavedSince, WIKI_ROOT } from "../core/paths.ts";
import { type Context, type Tool } from "../core/tools.ts";
import { GLOBAL_BUCKET, bucketInfo, formatForOutput, memoriesFor } from "./lib.ts";

const WORK_CALLS = 3;

function session({ cwd }: Context) {
  const info = bucketInfo({ cwd });
  return [
    `mango-mem: project memories live in ${info.dir} (outside the repository). Never write memory files inside the repository.`,
    "Use `mango-mem for <path>`, `mango-mem get <id>`, `mango-mem ls`, `mango-mem search <q>`, `mango-mem set <id> -d \"...\" -t project -p \"src/**\"`, `mango-mem rm <id>`.",
    "Before editing a file or area, check `mango-mem for <path>` so you load path-scoped memories for what you touch.",
    "Save a memory in the same turn when the user states a decision, corrects you or shares a preference, or when you learn a non-code fact (machines, external paths, procedures, constraints). Do not ask first. Update or delete outdated memories instead of adding duplicates; pass `paths` globs when a memory applies to specific directories or files.",
    "Do not save what the code or git history already shows. Full guide: skill mango-mem.",
  ].join("\n");
}

function brief({ cwd }: Context) {
  const { results } = memoriesFor([cwd], { cwd });
  if (!results.length) return null;
  return `Memories relevant here (mango-mem for <cwd> --brief):\n${formatForOutput(results, { brief: true })}`;
}

function reminder() {
  return "mango-mem: check `mango-mem for <path>` before editing an area; save decisions, corrections and non-code facts in this turn via `mango-mem set` without asking; fix or remove outdated memories.";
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
  const wikiBucket = join(WIKI_ROOT, slug(info.mainRoot || dirAnchor(cwd)));
  if (wasMemorySavedSince([info.dir, GLOBAL_BUCKET, wikiBucket], turnStarted)) turn.saved = true;
}

const stop = ({ turn }: Context) =>
  (turn.calls ?? 0) >= WORK_CALLS && !turn.saved
    ? `mango-mem: this turn took ${turn.calls} tool calls and saved no memory or wiki page. Save now via \`mango-mem set\` (or \`mango-wiki set\` when that tool is installed) what a new session would have to find out again: a decision or correction from the user, how to reach a machine or service, where something lives outside the repository, or a procedure that worked. Update the entry that already covers it. If the turn produced nothing of that kind, finish.`
    : null;

export default {
  name: "mango-mem",
  description: "Markdown memories with path scoping and CLI.",
  needs: ["git"],
  skill: { name: "mango-mem", file: join(import.meta.dir, "SKILL.md") },
  session,
  brief,
  reminder,
  after,
  stop,
} satisfies Tool;
