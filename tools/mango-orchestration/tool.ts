import { join } from "node:path";
import { readJson } from "../core/paths.ts";
import type { Context, Tool } from "../core/tools.ts";

type Provider = {
  launch: string;
  worktreeLaunch: string;
  default: string;
  subagent: string;
  levels: Record<string, { builder: string; reviewer: string }>;
  planner: string;
  advisor: string;
};

const provider = (harness: string): Provider => readJson(join(import.meta.dir, "providers", `${harness}.json`), null);

function workerSession(role: string, table: Provider): string {
  return [
    `mango-orchestration: you are the ${role} working in your own git worktree. Own the full flow end-to-end: recon, best-practice skill exploration, implementation, checks, and evidence.`,
    `- Delegation: use ONLY native subagents (\`invoke_subagent\` on \`${table.subagent}\`) if you need helpers. Never spawn external CLI models (\`agy -p\`, etc.) or nested \`mango session new\` sessions.`,
    "- Deliverable: inside a git repo (unless the brief explicitly says otherwise), open a PR with Conventional Commits (subject <= 72 chars), zero Claude attribution, and a brief body carrying real `Evidence` tables (UI before/after screenshots via `--attach` or backend request/output) and exact `Checks`.",
    "- Hygiene: before reporting, stop every process you started, delete scratch/temp files and build/cache leftovers you created (keep committed/pushed work), and return the exact report the brief asks for.",
  ].join("\n");
}

function session({ harness, model, role }: Context): string {
  const table = provider(harness);
  if (role) return workerSession(role, table);
  const per = (pick: "builder" | "reviewer") => Object.entries(table.levels).map(([level, models]) => `${level} ${models[pick]}`).join(", ");
  const launch = (pick: string) => table.launch.replace("{role}", pick).replace("{model}", "<model>");
  const worktreeLaunch = table.worktreeLaunch.replace("{model}", "<model>");
  return [
    "mango-orchestration: classify every task before working and make the first line of your reply `Triage: <Low|Medium|Large>, <reason>`.",
    "- Low: one obvious change in one place. Medium: several files or a behavior change with a clear plan. Large: design decisions, security, data, infrastructure or anything hard to revert. A question or read-only lookup is not a task; answer it yourself.",
    `- You coordinate (your model is ${model}; default ${table.default}). Triage fast and delegate immediately so you stay fast, parallelizing independent tasks in separate git worktrees by default (one builder per module; never overlap files).`,
    `- Inside Mango (\`MANGO_SESSION\` set), launch worktree sessions with \`${worktreeLaunch}\` (pre-trusts the folder without prompts), collect via \`mango inbox --wait\`, and close finished sessions. Outside Mango, launch with \`${launch("<role>")}\` (report in \`response\` JSON).`,
    `- Builder: ${per("builder")}. Reviewer: ${per("reviewer")} (review yourself when reviewer matches your model and you did not build; the builder model never reviews).`,
    `- Planner: ${table.planner} (Large starts with its plan: source material, dependencies, acceptance criteria, staged checks, assumptions). Advisor: ${table.advisor} (when a decision is unclear or after a second rejected review).`,
    "- Brief = goal, owned files, off-limits files, verification, and deliverable (inside a git repo: opened PR with Conventional Commits <= 72 chars, real Evidence + Checks tables, zero Claude attribution, unless told otherwise). Split Medium tasks into bounded briefs.",
    "- Review and verify worker PRs: a rejected review returns to the builder with `file:line: reason` findings, then to the reviewer again. Nothing is done until review approves and you ran checks yourself.",
    "- HYGIENE, hard rule: before reporting done (and after merging), remove all leftovers you and launched models created and nobody uses: finished worktrees, build outputs (`target/`, `dist/`, `node_modules/`), caches, temp/scratch files, merged or abandoned branches (local and remote), and background/test processes or stopped containers. Check `git worktree list`, `git branch -a`, and processes; state in one line what you removed. Never remove uncommitted/unpushed work, another session's files, secrets, memories, or data.",
  ].join("\n");
}

const reminder = ({ role }: Context): string =>
  role
    ? `mango-orchestration: as ${role}, own the full flow in your worktree (recon, skills, code, checks, PR with Evidence + Checks tables unless told otherwise); delegate ONLY via native subagents; stop processes and clean scratch/build leftovers before reporting.`
    : "mango-orchestration: first line `Triage: <level>, <reason>`; delegate fast into parallel git worktrees (`--settings '{\"trustedWorkspaces\":[\"<worktree>\"]}'`); builder/reviewer/planner/advisor from table; verify PRs and checks; clean worktrees, build outputs, caches, scratch, branches and processes.";

export default {
  name: "mango-orchestration",
  description: "Triage with builder, reviewer and advisor models per level.",
  session,
  reminder,
} satisfies Tool;
