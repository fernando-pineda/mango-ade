import { join } from "node:path";
import type { AuthStatus, Check, Tool } from "../../core/tools.ts";
import { checkAuth, checkSkills, detectAuthStatus, resolveBinary, syncSkills, userHome } from "../shared.ts";

const rootDir = () => process.env.CODEX_HOME || join(userHome(), ".codex");
const skillsRoot = () => join(rootDir(), "skills");
const authFiles = () => [join(rootDir(), "auth.json")];

export const id = "codex";
export const command = "codex";
export const commands = ["codex"] as const;
export const label = "OpenAI Codex CLI";

export function detect(): boolean {
  return resolveBinary(commands) !== null;
}

export function authStatus(): AuthStatus {
  return detectAuthStatus(commands, authFiles(), ["OPENAI_API_KEY", "CODEX_API_KEY"], false);
}

export function install(tools: Tool[], installed: boolean) {
  syncSkills(skillsRoot(), id, tools, installed);
}

export function checks(tools: Tool[]): Check[] {
  return [
    checkSkills("Codex", skillsRoot(), tools),
    checkAuth("Codex", authStatus(), "codex login"),
  ];
}