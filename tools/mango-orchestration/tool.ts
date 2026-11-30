import { join } from "node:path";
import { readJson } from "../core/paths.ts";
import type { Context, Tool } from "../core/tools.ts";

type Provider = { launch: string; default: string; levels: Record<string, { builder: string; reviewer: string }>; planner: string; advisor: string };
const provider = (harness: string): Provider => readJson(join(import.meta.dir, "providers", `${harness}.json`), null);

function session({ harness, model, role }: Context) {
  if (role) return `mango-orchestration: you were launched as the ${role} of another session. Do what the brief asks yourself, do not launch other models, and end with the report the brief asks for. Before you report, stop every process you started and delete your scratch files.`;
  const table = provider(harness);
  const per = (pick: "builder" | "reviewer") => Object.entries(table.levels).map(([level, models]) => `${level} ${models[pick]}`).join(", ");
  const launch = (pick: string) => table.launch.replace("{role}", pick).replace("{model}", "<model>");
  return [
    "mango-orchestration: classify every task before you work on it and make the first line of your reply `Triage: <Low|Medium|Large>, <reason>`.",
    "- Low: one obvious change in one place. Medium: several files or a behavior change with a clear plan. Large: design decisions, security, data, infrastructure or anything hard to revert. A question or a read-only lookup is not a task; answer it yourself.",
    `- You coordinate. Your model is ${model}; the default for this role is ${table.default}. Write the brief, launch the builder, read its report, get the change reviewed, verify it yourself and report.`,
    `- Builder: ${per("builder")}. Launch it with \`${launch("builder")}\` from the project directory. When the builder model is your own model, build it yourself.`,
    `- Reviewer: ${per("reviewer")}. Launch it with \`${launch("reviewer")}\` and ask for a verdict (approve or reject) with each finding as file, line and reason. When the reviewer model is your own model and you did not build the change, review it yourself. The model that built a change never reviews it.`,
    `- Planner: ${table.planner}, launched with \`${launch("planner")}\`. A Large task starts with its plan. Give it the source material, the dependencies and the acceptance criteria together, and ask for stages with a check for each one and the assumptions that would change the plan.`,
    `- Advisor: ${table.advisor}, launched with \`${launch("advisor")}\`. Ask it when a decision is unclear and after a second rejected review.`,
    "- The brief is everything the launched model gets: the goal, the files it owns, what it must not touch, how to verify and what to report. Its report is in the `response` field of the JSON output.",
    "- A builder brief is ONE bounded task with explicit inputs, a result you can inspect and the exact format of the report. Split a Medium task into bounded tasks before you launch the builder.",
    "- A rejected review goes back to the builder with the findings, then to the reviewer again. Nothing is done until the review approves it and you ran the checks yourself.",
    "- One builder at a time per module. Do not start a second task on files a builder is changing.",
    "- HYGIENE, hard rule: a task is not done while its leftovers remain. Before you report it done, remove what you and the models you launched created and nobody uses: worktrees of finished tasks, merged or abandoned branches (local and remote), scratch files and directories, test servers and background processes, stopped containers and the caches of removed worktrees. Check with `git worktree list`, `git branch -a` and the process list, and say in one line what you removed.",
    "- Never remove anything with uncommitted or unpushed work, anything another session uses, secrets, memories or data. When in doubt, leave it and name it in your report.",
  ].join("\n");
}

const reminder = ({ role }: Context) => (role ? `mango-orchestration: you are the ${role}; do the brief yourself and report.` : "mango-orchestration: first line `Triage: <level>, <reason>`; builder and reviewer from the model table, one bounded task per brief, a Large task starts with the planner; nothing is done until it is reviewed, you verified it and its worktrees, branches, scratch and processes are cleaned up.");

export default {
  name: "mango-orchestration",
  description: "Triage with builder, reviewer and advisor models per level.",
  session,
  reminder,
} satisfies Tool;
