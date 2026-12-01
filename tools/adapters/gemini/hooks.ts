import { join, resolve } from "node:path";
import { handle, type Event } from "../../core/dispatch.ts";
import type { Call } from "../../core/tools.ts";
import { userHome } from "../shared.ts";

export const TOOL_KINDS: Record<string, Call["kind"]> = {
  run_shell_command: "shell",
  read_file: "read",
  replace: "edit",
  write_file: "write",
  grep_search: "search",
  glob: "search",
  list_directory: "search",
};

const EVENTS: Record<string, Event["type"]> = {
  SessionStart: "session",
  BeforeAgent: "invocation",
  BeforeTool: "before",
  AfterTool: "after",
  AfterAgent: "stop",
};

function call(input: any): Call | undefined {
  const name = input.tool_name;
  if (!name) return undefined;
  const args = input.tool_input ?? {};
  const path = String(args.file_path ?? args.path ?? "");
  const full = resolve(input.cwd ?? ".", path);
  const geminiRoot = process.env.GEMINI_CLI_HOME || join(userHome(), ".gemini");
  const harnessPath = full.startsWith(geminiRoot) || full.includes("/skills/");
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
    harness: "gemini",
    conversation: String(input.session_id ?? "gemini"),
    cwd: String(input.cwd ?? process.cwd()),
    model: String(input.model ?? "gemini"),
    turnStart: type === "invocation",
    call: call(input),
    canContinue: !input.stop_hook_active,
    response: () => String(input.prompt_response ?? ""),
  });
  if (type === "before") {
    console.log(JSON.stringify(typeof result.verdict === "object" ? { decision: "deny", reason: result.verdict.deny } : { decision: result.verdict }));
  } else if (type === "stop" && result.continue) {
    console.log(JSON.stringify({ decision: "deny", reason: result.continue }));
  } else if (result.message) {
    console.log(JSON.stringify({ hookSpecificOutput: { hookEventName: input.hook_event_name, additionalContext: result.message } }));
  }
}