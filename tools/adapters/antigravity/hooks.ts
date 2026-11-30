import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { handle, type Event } from "../../core/dispatch.ts";
import type { Call } from "../../core/tools.ts";

export const TOOL_KINDS: Record<string, Call["kind"]> = {
  run_command: "shell",
  read_file: "read",
  view_file: "read",
  edit_file: "edit",
  write_file: "write",
  grep_search: "search",
  find: "search",
  list_directory: "search",
  code_search: "search",
};
const EVENTS: Record<string, Event["type"]> = { SessionStart: "session", PreInvocation: "invocation", PreToolUse: "before", PostToolUse: "after", Stop: "stop" };

function call(input: any): Call | undefined {
  if (!input.toolCall) return undefined;
  const { name, args = {} } = input.toolCall;
  const path = String(args.Path ?? args.AbsolutePath ?? args.TargetFile ?? "");
  const full = resolve(input.cwd ?? ".", path);
  const harnessPath = full.startsWith(join(homedir(), ".gemini")) || full.startsWith(input.artifactDirectoryPath ?? "\0") || full.includes("/skills/");
  return { kind: TOOL_KINDS[name] ?? "other", name, command: String(args.CommandLine ?? "").trim(), path, harnessPath };
}

function steps(transcript: string) {
  if (!transcript || !existsSync(transcript)) return [];
  return readFileSync(transcript, "utf8").split("\n").filter(Boolean).map((line) => JSON.parse(line));
}

const lastReply = (transcript: string) => steps(transcript).findLast((step) => step.source === "MODEL" && step.type === "PLANNER_RESPONSE")?.content ?? "";
const userSpoke = (transcript: string) => (steps(transcript).findLast((step) => step.source !== "SYSTEM_SDK")?.type ?? "USER_INPUT") === "USER_INPUT";

if (import.meta.main) {
  const input = JSON.parse(await Bun.stdin.text());
  const type = EVENTS[input.hookEventName];
  const result = await handle({
    type,
    harness: "antigravity",
    conversation: input.conversationId,
    cwd: input.cwd,
    model: input.modelName,
    turnStart: input.invocationNum === 0 && userSpoke(input.transcriptPath),
    call: call(input),
    canContinue: !input.continuationActive && input.terminationReason === "NO_TOOL_CALL",
    response: () => lastReply(input.transcriptPath),
  });
  const message = result.message ? { injectSteps: [{ systemMessage: { systemMessage: result.message } }] } : {};
  if (type === "before") console.log(JSON.stringify(typeof result.verdict === "object" ? { decision: "deny", reason: result.verdict.deny } : { decision: result.verdict }));
  else if (type === "stop") console.log(JSON.stringify(result.continue ? { decision: "continue", reason: result.continue } : { decision: "stop" }));
  else console.log(JSON.stringify(message));
}
