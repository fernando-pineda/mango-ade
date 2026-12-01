import { join } from "node:path";
import type { AuthStatus, Check, Tool } from "../../core/tools.ts";
import { checkAuth, checkSkills, detectAuthStatus, resolveBinary, syncSkills, xdgConfig, xdgData } from "../shared.ts";

const rootDir = () => join(xdgConfig(), "opencode");
const skillsRoot = () => join(rootDir(), "skills");
const authFiles = () => [join(xdgData(), "opencode", "auth.json"), join(rootDir(), "opencode.json")];

export const id = "opencode";
export const command = "opencode";
export const commands = ["opencode"] as const;
export const label = "OpenCode";

export function detect(): boolean {
  return resolveBinary(commands) !== null;
}

export function authStatus(): AuthStatus {
  return detectAuthStatus(commands, authFiles(), ["OPENCODE_API_KEY"], false);
}

export function install(tools: Tool[], installed: boolean) {
  syncSkills(skillsRoot(), id, tools, installed);
}

export function checks(tools: Tool[]): Check[] {
  return [
    checkSkills("OpenCode", skillsRoot(), tools),
    checkAuth("OpenCode", authStatus(), "opencode auth login"),
  ];
}