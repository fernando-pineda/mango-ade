import { join } from "node:path";
import type { AuthStatus, Check, Tool } from "../../core/tools.ts";
import { checkAuth, checkSkills, detectAuthStatus, resolveBinary, syncSkills, userHome, xdgConfig } from "../shared.ts";

const rootDir = () => join(userHome(), ".cursor");
const skillsRoot = () => join(rootDir(), "skills");
const authFiles = () => [join(rootDir(), "auth.json"), join(xdgConfig(), "cursor", "auth.json")];

export const id = "cursor";
export const command = "cursor-agent";
export const commands = ["cursor-agent", "agent"] as const;
export const label = "Cursor CLI";

export function detect(): boolean {
  return resolveBinary(commands) !== null;
}

export function authStatus(): AuthStatus {
  return detectAuthStatus(commands, authFiles(), ["CURSOR_API_KEY", "CURSOR_AUTH_TOKEN"], true);
}

export function install(tools: Tool[], installed: boolean) {
  syncSkills(skillsRoot(), id, tools, installed);
}

export function checks(tools: Tool[]): Check[] {
  return [
    checkSkills("Cursor", skillsRoot(), tools),
    checkAuth("Cursor", authStatus(), "cursor-agent login"),
  ];
}