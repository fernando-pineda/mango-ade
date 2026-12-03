import { join } from "node:path";
import { STATE, readJson, writeJson } from "./paths.ts";
import { clipLines } from "./store.ts";
import { active, type Call, type Context } from "./tools.ts";

const SESSION_CHARS = 4000;
const SESSION_TOTAL_CHARS = 7000;
const BRIEF_CHARS = 1200;
const REMINDER_CHARS = 500;
const AFTER_CHARS = 2000;

const clipAfter = (text: string, max: number) =>
  text.length > max ? `${text.slice(0, max)}\n... truncated; run \`mango inbox --last 20\` for the full history ...` : text;

export type Event = {
  type: "session" | "invocation" | "before" | "after" | "stop";
  harness: string;
  conversation: string;
  cwd: string;
  model: string;
  turnStart?: boolean;
  mainThread?: boolean;
  call?: Call;
  canContinue?: boolean;
  response: () => string;
};
export type Result = { message?: string; verdict?: { deny: string } | "allow" | "ask"; continue?: string };

const clip = (text: string, max: number) => (text.length > max ? `${text.slice(0, max)}\n... cut at ${max} characters ...` : text);

export async function handle(event: Event): Promise<Result> {
  const tools = await active();
  const file = join(STATE, "conversations", `${event.conversation}.json`);
  const conv = readJson(file, { id: event.conversation, cwd: event.cwd, started: Date.now(), turns: 0, invocations: 0, tools: {}, denied: 0, asked: 0, state: {}, turn: {} });
  conv.model = event.model;
  conv.active = tools.map((tool) => tool.name);
  conv.updated = Date.now();
  if (event.type === "invocation") {
    conv.invocations += 1;
    if (event.turnStart) {
      conv.turns += 1;
      conv.turn = { _started: Date.now() };
    }
  }
  const turnStarted = typeof conv.turn._started === "number" ? conv.turn._started : conv.started;
  const context = (name: string): Context => ({
    harness: event.harness,
    cwd: event.cwd,
    model: event.model,
    role: process.env.MANGO_ROLE,
    turnStarted,
    mainThread: event.mainThread,
    call: event.call,
    response: event.response,
    mine: (conv.state[name] ??= {}),
    turn: (conv.turn[name] ??= {}),
  });
  const each = <T>(pick: (tool: (typeof tools)[number], ctx: Context) => T) => tools.map((tool) => pick(tool, context(tool.name))).filter((value) => value !== undefined && value !== null && value !== "") as NonNullable<T>[];
  const result: Result = {};

  if (event.type === "session") {
    const rules = each((tool, ctx) => tool.session && clip(tool.session(ctx), SESSION_CHARS)).join("\n\n");
    const briefParts = each((tool, ctx) => {
      const brief = tool.brief?.(ctx);
      return typeof brief === "string" && brief ? clipLines(brief, BRIEF_CHARS) : undefined;
    });
    const briefText = briefParts.join("\n\n");
    // Briefs are titles+descriptions only: they get whatever room the rules leave, so
    // the cap never cuts a tool's rules (mango-orchestration sorts last).
    const room = SESSION_TOTAL_CHARS - (rules ? rules.length + 2 : 0) - 60;
    const brief = briefText ? (room > 0 ? clipLines(briefText, room) : "... session briefs omitted: the rules alone fill the session context cap ...") : "";
    result.message = [rules, brief].filter(Boolean).join("\n\n") || undefined;
  }
  if (event.type === "invocation" && event.turnStart && conv.turns > 1) {
    const lines = each((tool, ctx) => tool.reminder && clip(tool.reminder(ctx).replace(/\n/g, " "), REMINDER_CHARS));
    if (lines.length) result.message = `Reminders for this turn:\n${lines.map((line) => `- ${line}`).join("\n")}`;
  }
  if (event.type === "before") {
    const verdicts = each((tool, ctx) => tool.gate?.(ctx));
    const denial = verdicts.find((verdict) => typeof verdict === "object");
    if (denial) conv.denied += 1;
    result.verdict = denial ?? (verdicts.length && verdicts.every((verdict) => verdict === "allow") ? "allow" : "ask");
  }
  if (event.type === "after") {
    conv.tools[event.call!.name] = (conv.tools[event.call!.name] ?? 0) + 1;
    const notes = each((tool, ctx) => {
      const out = tool.after?.(ctx);
      return typeof out === "string" && out ? clipAfter(out, AFTER_CHARS) : undefined;
    });
    if (notes.length) result.message = notes.join("\n\n");
  }
  if (event.type === "stop" && event.canContinue && !conv.turn.asked) {
    const requests = each((tool, ctx) => tool.stop?.(ctx));
    if (requests.length) {
      conv.turn.asked = true;
      conv.asked += 1;
      result.continue = requests.join("\n");
    }
  }

  writeJson(file, conv);
  return result;
}
