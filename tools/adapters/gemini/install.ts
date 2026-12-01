import { join } from "node:path";
import { configDir } from "../../core/paths.ts";
import type { AuthStatus, Check, Tool } from "../../core/tools.ts";
import { checkAuth, checkCommandHooks, checkSkills, detectAuthStatus, mergeCommandHooks, resolveBinary, syncSkills, userHome } from "../shared.ts";
import { TOOL_KINDS } from "./hooks.ts";

const rootDir = () => process.env.GEMINI_CLI_HOME || join(userHome(), ".gemini");
const settingsFile = () => join(rootDir(), "settings.json");
const skillsRoot = () => join(rootDir(), "skills");
const hookScript = () => join(configDir(), "adapters/gemini/hooks.ts");
const authFiles = () => [join(rootDir(), "oauth_creds.json"), join(rootDir(), "google_accounts.json")];

export const id = "gemini";
export const command = "gemini";
export const commands = ["gemini"] as const;
export const label = "Gemini CLI";

export function detect(): boolean {
  return resolveBinary(commands) !== null;
}

export function authStatus(): AuthStatus {
  return detectAuthStatus(commands, authFiles(), ["GEMINI_API_KEY", "GOOGLE_API_KEY"], false);
}

export function install(tools: Tool[], installed: boolean) {
  const kinds = new Set(tools.flatMap((tool) => tool.gates ?? []));
  const matcher = Object.keys(TOOL_KINDS).filter((name) => kinds.has(TOOL_KINDS[name])).join("|");
  const events = [
    ...(tools.length ? ["SessionStart"] : []),
    "BeforeAgent",
    ...(matcher ? ["BeforeTool"] : []),
    "AfterTool",
    "AfterAgent",
  ];
  mergeCommandHooks(settingsFile(), `bun ${hookScript()}`, events, matcher, installed);
  syncSkills(skillsRoot(), id, tools, installed);
}

export function checks(tools: Tool[]): Check[] {
  return [
    checkCommandHooks("Gemini CLI", settingsFile(), hookScript()),
    checkSkills("Gemini CLI", skillsRoot(), tools),
    checkAuth("Gemini CLI", authStatus(), "gemini"),
  ];
}