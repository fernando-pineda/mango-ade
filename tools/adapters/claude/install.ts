import { join } from "node:path";
import { configDir } from "../../core/paths.ts";
import type { AuthStatus, Check, Tool } from "../../core/tools.ts";
import { checkAuth, checkCommandHooks, checkSkills, detectAuthStatus, mergeCommandHooks, resolveBinary, syncSkills, userHome } from "../shared.ts";
import { TOOL_KINDS } from "./hooks.ts";

const rootDir = () => process.env.CLAUDE_CONFIG_DIR || join(userHome(), ".claude");
const settingsFile = () => join(rootDir(), "settings.json");
const skillsRoot = () => join(rootDir(), "skills");
const hookScript = () => join(configDir(), "adapters/claude/hooks.ts");
const authFiles = () => [join(rootDir(), ".credentials.json"), join(userHome(), ".claude.json")];

export const id = "claude";
export const command = "claude";
export const commands = ["claude"] as const;
export const label = "Claude Code";

export function detect(): boolean {
  return resolveBinary(commands) !== null;
}

export function authStatus(): AuthStatus {
  return detectAuthStatus(commands, authFiles(), ["ANTHROPIC_API_KEY", "CLAUDE_CODE_OAUTH_TOKEN"], false);
}

export function install(tools: Tool[], installed: boolean) {
  const kinds = new Set(tools.flatMap((tool) => tool.gates ?? []));
  const matcher = Object.keys(TOOL_KINDS).filter((name) => kinds.has(TOOL_KINDS[name])).join("|");
  const events = [
    ...(tools.length ? ["SessionStart"] : []),
    "UserPromptSubmit",
    ...(matcher ? ["PreToolUse"] : []),
    "PostToolUse",
    "Stop",
  ];
  mergeCommandHooks(settingsFile(), `bun ${hookScript()}`, events, matcher, installed);
  syncSkills(skillsRoot(), id, tools, installed);
}

export function checks(tools: Tool[]): Check[] {
  return [
    checkCommandHooks("Claude Code", settingsFile(), hookScript()),
    checkSkills("Claude Code", skillsRoot(), tools),
    checkAuth("Claude Code", authStatus(), "claude auth login"),
  ];
}