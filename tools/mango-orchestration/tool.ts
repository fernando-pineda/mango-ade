import { existsSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { canonicalAdapter } from "../adapters/registry.ts";
import { formatInboxMessages, pendingInbox } from "../core/inbox.ts";
import { readJson } from "../core/paths.ts";
import type { Context, Tool } from "../core/tools.ts";

export type ProviderProfile = {
  launch: string;
  worktreeLaunch: string;
  default: string;
  subagent: string;
  levels: Record<string, { worker: string }>;
  advisor: string;
};

const PROVIDERS_DIR = join(import.meta.dir, "providers");

const FALLBACK_PROFILE: ProviderProfile = {
  launch: "MANGO_ROLE={role} <agent> '<brief>'",
  worktreeLaunch: "mango session new --name <task> --cwd <worktree> -- <agent>",
  default: "default",
  subagent: "default",
  levels: {
    Low: { worker: "default" },
    Medium: { worker: "default" },
    Large: { worker: "default" },
  },
  advisor: "default",
};

export function listProviders(): string[] {
  if (!existsSync(PROVIDERS_DIR)) return [];
  return readdirSync(PROVIDERS_DIR)
    .filter((file) => file.endsWith(".json"))
    .map((file) => file.slice(0, -".json".length))
    .sort();
}

export function resolveProvider(harness?: string): { id: string; profile: ProviderProfile } {
  const requested = canonicalAdapter(harness || process.env.MANGO_PROVIDER || "antigravity");
  const file = join(PROVIDERS_DIR, `${requested}.json`);
  if (existsSync(file)) {
    const parsed = readJson(file, null);
    if (parsed) return { id: requested, profile: parsed };
  }
  const fallbackFile = join(PROVIDERS_DIR, "antigravity.json");
  if (existsSync(fallbackFile)) {
    const parsed = readJson(fallbackFile, null);
    if (parsed) return { id: "antigravity", profile: parsed };
  }
  return { id: requested, profile: FALLBACK_PROFILE };
}

const effectiveRole = (role: string | undefined): string | undefined =>
  role || (process.env.MANGO_PARENT || process.env.MANGO_BOT ? "worker" : undefined);

const KNOWLEDGE =
  "- Knowledge, on every task, small ones included: before you start, run `mango-mem for <path>` and `mango-wiki for <path>` on the files and directories the task touches. Before you report, unless the brief says otherwise, save the owner's decisions and corrections with `mango-mem set`, and record this task's E2E outcome (what you ran and what it showed) and any lesson with `mango-wiki set`, updating the entry that already covers it.";

const report = () =>
  process.env.MANGO_BOT ? `\`mango report "$MANGO_BOT" "<message>"\` with the exact report requested` : `\`mango status done\` and \`mango send "$MANGO_PARENT" ...\` with the exact report requested`;

function workerSession(role: string, table: ProviderProfile): string {
  return [
    `mango-orchestration: you are the single-session ${role} for this task, in your own git worktree. Own it end to end: recon, plan, code, checks and evidence, scaling the effort to the task.`,
    `- Delegation: native subagents (\`invoke_subagent\` on \`${table.subagent}\`) are optional helpers for recon, checks or review; use one when it saves time. Do not spawn nested \`mango session new\` sessions or external CLI models: workers are leaves, and nested sessions escape the orchestrator's cleanup.`,
    "- Review: review the full diff once before you open the PR and fix what it finds; one pass catches most defects without repeating the cost.",
    "- Deliverable: inside a git repo (unless the brief says otherwise), open a PR with Conventional Commits (subject <= 72 chars), no Claude attribution (it leaks tooling into history), and a brief body carrying real `Evidence` tables (UI before/after screenshots via `--attach` or backend request/output) and exact `Checks`. Do not merge PRs: the owner decides when they land.",
    KNOWLEDGE,
    `- Hygiene & reporting: leftovers cost the next session time and disk, so before reporting, stop every process you started, delete scratch/temp files and build/cache leftovers you created (keep committed/pushed work), then report via ${report()}.`,
  ].join("\n");
}

function session({ harness, model, role }: Context): string {
  const { profile: table } = resolveProvider(harness);
  const activeRole = effectiveRole(role);
  if (activeRole) return workerSession(activeRole, table);
  const perWorker = Object.entries(table.levels).map(([level, models]) => `${level} ${models.worker}`).join(", ");
  const launch = (pick: string) => table.launch.replace("{role}", pick).replace("{model}", "<model>");
  const worktreeLaunch = table.worktreeLaunch.replace("{model}", "<model>");
  return [
    "mango-orchestration: classify every task before working and make the first line of your reply `Triage: <Low|Medium|Large>, <reason>`.",
    "- Low: one obvious change in one place. Medium: several files or a behavior change with a clear plan. Large: design decisions, security, data, infrastructure or anything hard to revert. A question or read-only lookup is not a task; answer it yourself.",
    `- You coordinate (your model is ${model}; default ${table.default}). Triage fast and delegate immediately so you stay fast. Launch one Mango worker session per task, not separate sessions for plan, build and review, because each handoff loses context; parallelize independent tasks in separate git worktrees (never overlap files).`,
    `- Inside Mango (\`MANGO_SESSION\` set), launch each task's single worker with \`${worktreeLaunch}\`, collect via \`mango inbox --wait\`, send follow-up fixes to the same worker via \`mango send\`, and close finished sessions. Outside Mango, launch with \`${launch("worker")}\` (report in \`response\` JSON).`,
    `- Worker model by level: ${perWorker}. Advisor: ${table.advisor} (only when a design decision is unclear or after a second failed review). Workers handle recon, planning, coding, one diff review, checks and the PR inside that one session, with native subagents (\`${table.subagent}\`) only as optional helpers.`,
    "- Brief = goal, owned files, off-limits files, verification, and deliverable (inside a git repo: opened PR with Conventional Commits <= 72 chars, real `Evidence` + `Checks` tables, zero Claude attribution, unless told otherwise).",
    "- Review & verify: inspect the worker's PR diff, checks, and evidence yourself. If fixes are needed, send `file:line: reason` findings back to the same worker session. Do not merge PRs unless the user explicitly asks; leave verified PRs open with URL, checks and evidence. Do not block the conversation waiting for background workers.",
    "- Hygiene: stale worktrees, builds, branches and processes pile up and break later tasks, so before reporting done (once a PR is opened or merged), remove all leftovers you and workers created and nobody uses: finished worktrees, build outputs (`target/`, `dist/`, `node_modules/`), caches, temp/scratch files, merged or abandoned branches (local and remote), and background/test processes or stopped containers. Check `git worktree list`, `git branch -a`, and processes; state in one line what you removed. Keep uncommitted/unpushed work, another session's files, secrets, memories and data.",
  ].join("\n");
}

function reminder({ role }: Context): string {
  const activeRole = effectiveRole(role);
  return activeRole
    ? `mango-orchestration: single-session ${activeRole} in your worktree; look up mango-mem and mango-wiki first; own recon, plan, code, checks and PR with Evidence + Checks; native subagents are optional helpers (no nested mango session new); one diff review before the PR; save decisions to mango-mem and this task's E2E outcome and lessons to mango-wiki, clean leftovers, then report.`
    : "mango-orchestration: first line `Triage: <level>, <reason>`; delegate fast to one worker session per task in pre-trusted parallel worktrees (do not split plan/build/review sessions); verify PRs, do not merge unless asked; clean worktrees, builds, caches, scratch, branches, processes.";
}

// PostToolUse/post_tool inbox drain: only in worker sessions on harnesses whose hooks
// inject additional context (claude, vibe), and never from a subagent's tool calls, so
// messages are never consumed into a context that cannot act on them.
function after(ctx: Context): string | null {
  if (!effectiveRole(ctx.role)) return null;
  if (ctx.harness !== "claude" && ctx.harness !== "vibe") return null;
  if (ctx.mainThread === false) return null;
  const messages = pendingInbox();
  if (messages === "error") return "mango inbox check failed; run `mango inbox --last 20` to read recent messages.";
  return messages && messages.length ? formatInboxMessages(messages) : null;
}

export default {
  name: "mango-orchestration",
  description: "Fast triage with one single-session worktree worker per task and strict hygiene.",
  session,
  reminder,
  after,
} satisfies Tool;