import { existsSync } from "node:fs";
import { join } from "node:path";
import { configDir, readJson, writeJson } from "./paths.ts";

export type Call = { kind: "shell" | "read" | "edit" | "write" | "search" | "other"; name: string; command: string; path: string; harnessPath: boolean };
export type Verdict = { deny: string } | "allow" | "ask" | undefined;
export type Context = {
  harness: string;
  cwd: string;
  model: string;
  role: string | undefined;
  turnStarted: number;
  mainThread?: boolean;
  call?: Call;
  response: () => string;
  mine: Record<string, any>;
  turn: Record<string, any>;
};
export type Check = { state: "ok" | "warn" | "fail"; label: string; detail?: string };
export type AuthStatus = "signed_in" | "signed_out" | "unknown" | "not_installed";
export type Adapter = {
  id: string;
  command: string;
  commands?: readonly string[];
  label: string;
  detect: () => boolean;
  authStatus: () => AuthStatus;
  install: (tools: Tool[], installed: boolean) => void;
  checks: (tools: Tool[]) => Check[];
};
export type Tool = {
  name: string;
  description: string;
  needs?: string[];
  checks?: () => Check[];
  skill?: { name: string; file: string };
  session?: (ctx: Context) => string;
  brief?: (ctx: Context) => string | null | void;
  reminder?: (ctx: Context) => string;
  gates?: Call["kind"][];
  gate?: (ctx: Context) => Verdict;
  after?: (ctx: Context) => string | null | void;
  stop?: (ctx: Context) => string | null;
};

export const NAMES = ["mango-mem", "mango-wiki", "mango-ade", "de-slop-communication", "coding-best-practices", "mango-orchestration"];
export const LEGACY: Record<string, string> = { "memory-md": "mango-mem" };
export const REMOVED: readonly string[] = ["bun-tools"];
const selectionFile = () => join(configDir(), "tools.json");

export const canonicalTool = (name: string) => LEGACY[name] ?? name;

export const selection = (): Record<string, "on" | "off"> => {
  const raw: Record<string, "on" | "off"> = readJson(selectionFile(), {});
  const out: Record<string, "on" | "off"> = {};
  for (const [name, state] of Object.entries(raw)) {
    const key = canonicalTool(name);
    if (!NAMES.includes(key)) continue;
    if (!(key in out) || name === key) out[key] = state;
  }
  return out;
};
export const select = (value: Record<string, "on" | "off">) => writeJson(selectionFile(), value);

export async function load(names: string[], root = join(import.meta.dir, "..")): Promise<Tool[]> {
  return Promise.all(names.map(async (name) => (await import(join(root, name, "tool.ts"))).default));
}

export const active = () => load(NAMES.filter((name) => selection()[name] === "on"));
export const available = (tool: Tool) => !tool.skill || existsSync(tool.skill.file);

export function changesFiles(call: Call) {
  return (call.kind === "edit" || call.kind === "write") && !call.path.startsWith(configDir());
}
