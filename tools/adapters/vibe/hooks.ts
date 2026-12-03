import { join, resolve } from "node:path";
import { handle, type Event } from "../../core/dispatch.ts";
import type { Call } from "../../core/tools.ts";
import { userHome } from "../shared.ts";

export const TOOL_KINDS: Record<string, Call["kind"]> = {
  bash: "shell",
  shell: "shell",
  start: "shell",
  run_shell_command: "shell",
  read: "read",
  read_file: "read",
  edit: "edit",
  search_replace: "edit",
  apply_patch: "edit",
  write: "write",
  write_file: "write",
  multi_edit: "edit",
  grep: "search",
  glob: "search",
  ls: "search",
  list_directory: "search",
};

const EVENTS: Record<string, Event["type"]> = {
  session_start: "session",
  pre_agent: "invocation",
  post_tool: "after",
};

function call(input: any): Call | undefined {
  const name = String(input.tool_name ?? "");
  if (!name) return undefined;
  const args = input.tool_input ?? {};
  const path = String(args.file_path ?? args.path ?? "");
  const full = resolve(input.cwd ?? ".", path);
  const vibeRoot = process.env.VIBE_HOME || join(userHome(), ".vibe");
  const harnessPath = full.startsWith(vibeRoot) || full.includes("/skills/");
  const bare = name.includes(".") ? name.slice(name.lastIndexOf(".") + 1) : name;
  return {
    kind: TOOL_KINDS[bare] ?? TOOL_KINDS[name] ?? "other",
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
    harness: "vibe",
    conversation: String(input.session_id ?? "vibe"),
    cwd: String(input.cwd ?? process.cwd()),
    model: String(input.model ?? ""),
    turnStart: type === "invocation" && input.input_kind === "user",
    mainThread: input.parent_session_id ? false : undefined,
    call: call(input),
    canContinue: true,
    response: () => String(input.prompt ?? ""),
  });
  if (result.message) {
    console.log(JSON.stringify({ hook_specific_output: { additional_context: result.message } }));
  }
}
