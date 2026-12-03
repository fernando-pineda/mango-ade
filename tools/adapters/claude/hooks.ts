import { resolve, join } from "node:path";
import { handle, type Event } from "../../core/dispatch.ts";
import type { Call } from "../../core/tools.ts";
import { userHome } from "../shared.ts";

export const TOOL_KINDS: Record<string, Call["kind"]> = {
  Bash: "shell",
  Read: "read",
  Edit: "edit",
  MultiEdit: "edit",
  Write: "write",
  NotebookEdit: "edit",
  Grep: "search",
  Glob: "search",
  LS: "search",
};

const EVENTS: Record<string, Event["type"]> = {
  SessionStart: "session",
  UserPromptSubmit: "invocation",
  PreToolUse: "before",
  PostToolUse: "after",
  Stop: "stop",
};

function call(input: any): Call | undefined {
  const name = input.tool_name;
  if (!name) return undefined;
  const args = input.tool_input ?? {};
  const path = String(args.file_path ?? args.path ?? "");
  const full = resolve(input.cwd ?? ".", path);
  const claudeRoot = process.env.CLAUDE_CONFIG_DIR || join(userHome(), ".claude");
  const harnessPath = full.startsWith(claudeRoot) || full.includes("/skills/");
  return {
    kind: TOOL_KINDS[name] ?? "other",
    name,
    command: String(args.command ?? "").trim(),
    path,
    harnessPath,
  };
}

if (import.meta.main) {
  const input = JSON.parse(await Bun.stdin.text());
  const type = EVENTS[input.hook_event_name];
  if (!type) process.exit(0);
  const result = await handle({
    type,
    harness: "claude",
    conversation: String(input.session_id ?? "claude"),
    cwd: String(input.cwd ?? process.cwd()),
    model: String(input.model ?? "claude"),
    turnStart: type === "invocation",
    mainThread: input.agent_id && input.agent_id !== "main" ? false : undefined,
    call: call(input),
    canContinue: !input.stop_hook_active,
    response: () => String(input.last_assistant_message ?? ""),
  });
  if (type === "before") {
    if (typeof result.verdict === "object") {
      console.log(JSON.stringify({ hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "deny", permissionDecisionReason: result.verdict.deny } }));
    } else if (result.verdict === "allow") {
      console.log(JSON.stringify({ hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "allow" } }));
    }
  } else if (type === "stop" && result.continue) {
    console.log(JSON.stringify({ decision: "block", reason: result.continue }));
  } else if (result.message) {
    console.log(JSON.stringify({ hookSpecificOutput: { hookEventName: input.hook_event_name, additionalContext: result.message } }));
  }
}