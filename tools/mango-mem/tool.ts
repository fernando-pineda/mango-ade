import { join } from "node:path";
import { type Context, type Tool } from "../core/tools.ts";
import { bucketInfo, formatForOutput, memoriesFor } from "./lib.ts";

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

export default {
  name: "mango-mem",
  description: "Markdown memories with path scoping and CLI.",
  needs: ["git"],
  skill: { name: "mango-mem", file: join(import.meta.dir, "SKILL.md") },
  session,
  brief,
  reminder,
} satisfies Tool;
