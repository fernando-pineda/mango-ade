import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { canonicalAdapter, loadAdapters } from "../adapters/registry.ts";
import { xdgConfig } from "../adapters/shared.ts";
import { formatInboxMessages, pendingInbox } from "../core/inbox.ts";
import { configDir, readJson, tilde } from "../core/paths.ts";
import type { Check, Context, Tool } from "../core/tools.ts";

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

export type RosterLevel = { when?: string; worker?: string; reviewer?: string; subagents?: string };

export type UserRoster = {
  levels?: Record<string, RosterLevel>;
  advisor?: string;
  subagent?: string;
  rules?: string[];
};

export const WORKER_RANK = ["claude", "codex", "opencode", "antigravity", "gemini", "cursor", "vibe"];

const LEVEL_WHEN: Record<string, string> = {
  Low: "one obvious change in one place",
  Medium: "several files or a behavior change with a clear plan",
  Large: "design decisions, security, data, infrastructure or anything hard to revert",
};

export const rosterFile = () => join(configDir(), "orchestration.json");

const isObject = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);
const isText = (value: unknown) => value === undefined || typeof value === "string";
const errorText = (error: unknown) => (error instanceof Error ? error.message : String(error));

function rosterProblem(roster: unknown): string | null {
  if (!isObject(roster)) return "expected a JSON object";
  if (roster.levels !== undefined && !isObject(roster.levels)) return "levels must be an object keyed by level name";
  for (const [level, entry] of Object.entries(roster.levels ?? {})) {
    if (!isObject(entry)) return `levels.${level} must be an object`;
    const bad = ["when", "worker", "reviewer", "subagents"].find((key) => !isText(entry[key]));
    if (bad) return `levels.${level}.${bad} must be a string`;
  }
  const badText = ["advisor", "subagent"].find((key) => !isText(roster[key]));
  if (badText) return `${badText} must be a string`;
  if (roster.rules !== undefined && !(Array.isArray(roster.rules) && roster.rules.every((rule) => typeof rule === "string"))) return "rules must be an array of strings";
  return null;
}

export function userRoster(): UserRoster | null {
  const file = rosterFile();
  if (!existsSync(file)) return null;
  const roster = JSON.parse(readFileSync(file, "utf8"));
  const problem = rosterProblem(roster);
  if (problem) throw new Error(problem);
  return roster;
}

function mangoDisabled(): Set<string> {
  const file = join(xdgConfig(), "mango", "providers.toml");
  if (!existsSync(file)) return new Set();
  try {
    const parsed = Bun.TOML.parse(readFileSync(file, "utf8")) as { provider?: { id?: string; enabled?: boolean }[] };
    return new Set((parsed.provider ?? []).filter((entry) => entry.enabled === false && entry.id).map((entry) => canonicalAdapter(entry.id!)));
  } catch {
    return new Set();
  }
}

export async function availableProviders(): Promise<string[]> {
  const profiles = listProviders();
  const disabled = mangoDisabled();
  const installed = new Set((await loadAdapters()).filter((adapter) => adapter.detect()).map((adapter) => adapter.id));
  return [...WORKER_RANK, ...profiles.filter((id) => !WORKER_RANK.includes(id))].filter((id) => profiles.includes(id) && installed.has(id) && !disabled.has(id));
}

export async function workerProvider(harness?: string): Promise<{ id: string; profile: ProviderProfile }> {
  const [best] = await availableProviders();
  return resolveProvider(best ?? harness);
}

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

const COORDINATE = "Triage fast and delegate immediately so you stay fast. Launch one Mango worker session per task, not separate sessions for plan, build and review, because each handoff loses context; parallelize independent tasks in separate git worktrees (never overlap files).";
const SINGLE_COORDINATE = "Delegate immediately so you stay fast. Launch one Mango worker session per task, not separate sessions for plan, build and review, because each handoff loses context; parallelize independent tasks in separate git worktrees (never overlap files).";
const ADVISOR_WHEN = "only when a design decision is unclear or after a second failed review";
const COORDINATOR_TAIL = [
  "- Brief = goal, owned files, off-limits files, verification, and deliverable (inside a git repo: opened PR with Conventional Commits <= 72 chars, real `Evidence` + `Checks` tables, zero Claude attribution, unless told otherwise).",
  "- Review & verify: inspect the worker's PR diff, checks, and evidence yourself. If fixes are needed, send `file:line: reason` findings back to the same worker session. Do not merge PRs unless the user explicitly asks; leave verified PRs open with URL, checks and evidence. Do not block the conversation waiting for background workers.",
  "- Hygiene: stale worktrees, builds, branches and processes pile up and break later tasks, so before reporting done (once a PR is opened or merged), remove all leftovers you and workers created and nobody uses: finished worktrees, build outputs (`target/`, `dist/`, `node_modules/`), caches, temp/scratch files, merged or abandoned branches (local and remote), and background/test processes or stopped containers. Check `git worktree list`, `git branch -a`, and processes; state in one line what you removed. Keep uncommitted/unpushed work, another session's files, secrets, memories and data.",
];

function triage(levels: string[], when: (level: string) => string | undefined): string[] {
  const defined = levels.map((level) => [level, when(level)]).filter(([, text]) => text).map(([level, text]) => `${level}: ${text}.`);
  return [
    `mango-orchestration: classify every task before working and make the first line of your reply \`Triage: <${levels.join("|")}>, <reason>\`.`,
    `- ${[...defined, "A question or read-only lookup is not a task; answer it yourself."].join(" ")}`,
  ];
}

function workerSession(role: string, delegation: string, extra: string[] = [], rostered = false): string {
  return [
    `mango-orchestration: you are the single-session ${role} for this task, in your own git worktree. Own it end to end: recon, plan, code, checks and evidence, scaling the effort to the task.`,
    rostered
      ? `- Delegation: follow the roster's planner/reviewer setup${delegation}. Do not spawn nested \`mango session new\` sessions: nested sessions escape the orchestrator's cleanup.`
      : `- Delegation: native subagents${delegation} are optional helpers for recon, checks or review; use one when it saves time. Do not spawn nested \`mango session new\` sessions or external CLI models: workers are leaves, and nested sessions escape the orchestrator's cleanup.`,
    rostered
      ? "- Review: review the plan and the full final diff as configured in the roster and fix what it finds; one pass catches most defects without repeating the cost."
      : "- Review: review the full diff once before you open the PR and fix what it finds; one pass catches most defects without repeating the cost.",
    "- Deliverable: inside a git repo (unless the brief says otherwise), open a PR with Conventional Commits (subject <= 72 chars), no Claude attribution (it leaks tooling into history), and a brief body carrying real `Evidence` tables (UI before/after screenshots via `--attach` or backend request/output) and exact `Checks`. Do not merge PRs: the owner decides when they land.",
    ...extra,
    KNOWLEDGE,
    `- Hygiene & reporting: leftovers cost the next session time and disk, so before reporting, stop every process you started, delete scratch/temp files and build/cache leftovers you created (keep committed/pushed work), then report via ${report()}.`,
  ].join("\n");
}

const rosterSource = () => `user-defined in \`${tilde(rosterFile())}\`, replacing the built-in provider defaults`;

function levelLine(level: string, { worker, reviewer, subagents }: RosterLevel, withWorker: boolean): string {
  const parts = [withWorker && worker && `worker \`${worker}\``, reviewer && `reviewer ${reviewer}`, subagents && `subagents ${subagents}`].filter(Boolean);
  return `${level}: ${parts.join("; ") || "no roster entry"}`;
}

function userSession(roster: UserRoster, role: string | undefined, model: string): string {
  const levels = roster.levels ?? {};
  const names = Object.keys(levels).length ? Object.keys(levels) : Object.keys(LEVEL_WHEN);
  const rules = (roster.rules ?? []).map((rule) => `- ${rule}`);
  if (role) {
    const byLevel = Object.entries(levels).filter(([, entry]) => entry.reviewer || entry.subagents);
    const rosterLine = byLevel.length ? [`- Roster by level (${rosterSource()}): ${byLevel.map(([level, entry]) => levelLine(level, entry, false)).join(". ")}.`] : [];
    return workerSession(role, roster.subagent ? ` (${roster.subagent})` : "", [...rosterLine, ...rules], true);
  }
  if (names.length === 1) {
    return [
      `mango-orchestration: single unified worker setup (no triage). You coordinate (your model is ${model}). ${SINGLE_COORDINATE}`,
      "- Inside Mango (`MANGO_SESSION` set), launch each task's single worker with the command below, collect via `mango inbox --wait`, send follow-up fixes to the same worker via `mango send`, and close finished sessions.",
      `- Roster (${rosterSource()}):`,
      ...Object.entries(levels).map(([level, entry]) => `  - ${levelLine(level, entry, true)}.`),
      ...(roster.advisor ? [`- Advisor: ${roster.advisor} (${ADVISOR_WHEN}).`] : []),
      ...rules,
      ...COORDINATOR_TAIL,
    ].join("\n");
  }
  return [
    ...triage(names, (level) => levels[level]?.when ?? LEVEL_WHEN[level]),
    `- You coordinate (your model is ${model}). ${COORDINATE}`,
    ...(Object.keys(levels).length
      ? [
          "- Inside Mango (`MANGO_SESSION` set), launch each task's single worker with the command of its level below, collect via `mango inbox --wait`, send follow-up fixes to the same worker via `mango send`, and close finished sessions.",
          `- Roster (${rosterSource()}):`,
          ...Object.entries(levels).map(([level, entry]) => `  - ${levelLine(level, entry, true)}.`),
        ]
      : []),
    ...(roster.advisor ? [`- Advisor: ${roster.advisor} (${ADVISOR_WHEN}).`] : []),
    ...rules,
    ...COORDINATOR_TAIL,
  ].join("\n");
}

function rosterError(error: unknown): string {
  return `mango-orchestration: cannot read ${tilde(rosterFile())}: ${errorText(error)}. Fix the file (\`mango-tools --doctor\` checks it); no orchestration roster applies until then.`;
}

async function session({ harness, model, role }: Context): Promise<string> {
  const activeRole = effectiveRole(role);
  let roster: UserRoster | null;
  try {
    roster = userRoster();
  } catch (error) {
    return rosterError(error);
  }
  if (roster) return userSession(roster, activeRole, model);
  const { profile: own } = resolveProvider(harness);
  if (activeRole) return workerSession(activeRole, ` (\`invoke_subagent\` on \`${own.subagent}\`)`);
  const { id: workerId, profile: table } = await workerProvider(harness);
  const perWorker = Object.entries(table.levels).map(([level, models]) => `${level} ${models.worker}`).join(", ");
  const launch = (pick: string) => table.launch.replace("{role}", pick).replace("{model}", "<model>");
  const worktreeLaunch = table.worktreeLaunch.replace("{model}", "<model>");
  return [
    ...triage(Object.keys(LEVEL_WHEN), (level) => LEVEL_WHEN[level]),
    `- You coordinate (your model is ${model}; default ${own.default}). ${COORDINATE}`,
    `- Inside Mango (\`MANGO_SESSION\` set), launch each task's single worker with \`${worktreeLaunch}\`, collect via \`mango inbox --wait\`, send follow-up fixes to the same worker via \`mango send\`, and close finished sessions. Outside Mango, launch with \`${launch("worker")}\` (report in \`response\` JSON).`,
    `- Workers run on ${workerId}, the best provider available in Mango on this machine. Worker model by level: ${perWorker}. Advisor: ${table.advisor} (${ADVISOR_WHEN}). Workers handle recon, planning, coding, one diff review, checks and the PR inside that one session, with native subagents (\`${table.subagent}\`) only as optional helpers.`,
    ...COORDINATOR_TAIL,
  ].join("\n");
}

function checks(): Check[] {
  const label = "orchestration roster";
  try {
    const roster = userRoster();
    if (!roster) return [{ state: "ok", label, detail: "built-in defaults, workers on the best provider available in Mango" }];
    return [{ state: "ok", label, detail: `${tilde(rosterFile())} (levels: ${Object.keys(roster.levels ?? {}).join(", ") || "none"})` }];
  } catch (error) {
    return [{ state: "fail", label, detail: `${tilde(rosterFile())}: ${errorText(error)}` }];
  }
}

function activeRoster(): UserRoster | null {
  try {
    return userRoster();
  } catch {
    return null;
  }
}

function reminder({ role }: Context): string {
  const activeRole = effectiveRole(role);
  const roster = activeRoster();
  if (activeRole) {
    return roster
      ? `mango-orchestration: single-session ${activeRole} in your worktree; look up mango-mem and mango-wiki first; follow the roster planner/reviewer flow (no nested mango session new); own code, checks and PR with Evidence + Checks; save decisions to mango-mem and E2E/lessons to mango-wiki, clean leftovers, then report.`
      : `mango-orchestration: single-session ${activeRole} in your worktree; look up mango-mem and mango-wiki first; own recon, plan, code, checks and PR with Evidence + Checks; native subagents are optional helpers (no nested mango session new); one diff review before the PR; save decisions to mango-mem and this task's E2E outcome and lessons to mango-wiki, clean leftovers, then report.`;
  }
  const single = Boolean(roster?.levels && Object.keys(roster.levels).length === 1);
  return single
    ? "mango-orchestration: single unified worker setup (no triage); delegate fast to one worker session per task in pre-trusted parallel worktrees; verify PRs, do not merge unless asked; clean worktrees, builds, caches, scratch, branches, processes."
    : "mango-orchestration: first line `Triage: <level>, <reason>`; delegate fast to one worker session per task in pre-trusted parallel worktrees (do not split plan/build/review sessions); verify PRs, do not merge unless asked; clean worktrees, builds, caches, scratch, branches, processes.";
}

// PostToolUse/post_tool inbox drain: only in worker sessions on harnesses whose hooks
// inject additional context (claude, vibe, opencode), and never from a subagent's tool calls, so
// messages are never consumed into a context that cannot act on them.
function after(ctx: Context): string | null {
  if (!effectiveRole(ctx.role)) return null;
  if (ctx.harness !== "claude" && ctx.harness !== "vibe" && ctx.harness !== "opencode") return null;
  if (ctx.mainThread === false) return null;
  const messages = pendingInbox();
  if (messages === "error") return "mango inbox check failed; run `mango inbox --last 20` to read recent messages.";
  return messages && messages.length ? formatInboxMessages(messages) : null;
}

export default {
  name: "mango-orchestration",
  description: "Fast triage with one single-session worktree worker per task and strict hygiene.",
  checks,
  session,
  reminder,
  after,
} satisfies Tool;