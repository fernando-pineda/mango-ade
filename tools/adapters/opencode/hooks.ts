import { join, resolve } from "node:path";
import { handle, type Event } from "../../core/dispatch.ts";
import type { Call } from "../../core/tools.ts";
import { xdgConfig } from "../shared.ts";

export const TOOL_KINDS: Record<string, Call["kind"]> = {
  bash: "shell",
  shell: "shell",
  read: "read",
  read_file: "read",
  edit: "edit",
  patch: "edit",
  apply_patch: "edit",
  multiedit: "edit",
  write: "write",
  write_file: "write",
  grep: "search",
  glob: "search",
  ls: "search",
  list: "search",
};

const EVENTS: Record<string, Event["type"]> = {
  session: "session",
  invocation: "invocation",
  before: "before",
  after: "after",
};

export function callInfo(input: any): Call | undefined {
  const name = String(input.tool_name ?? "");
  if (!name) return undefined;
  const args = input.tool_input ?? {};
  const path = String(args.file_path ?? args.filePath ?? args.path ?? "");
  const full = resolve(input.cwd ?? ".", path);
  const ocRoot = resolve(xdgConfig(), "opencode");
  const harnessPath = Boolean(path) && (full === ocRoot || full.startsWith(`${ocRoot}/`) || full.includes("/skills/"));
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
  const type = EVENTS[input.hook_event_name as string];
  if (!type) process.exit(0);
  const result = await handle({
    type,
    harness: "opencode",
    conversation: String(input.session_id ?? "opencode"),
    cwd: String(input.cwd ?? process.cwd()),
    model: String(input.model ?? "opencode"),
    turnStart: Boolean(input.turn_start),
    mainThread: input.main_thread,
    call: callInfo(input),
  });
  console.log(JSON.stringify(result));
}
