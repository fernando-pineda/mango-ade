import { cpSync, existsSync, mkdirSync, readFileSync, rmSync, rmdirSync } from "node:fs";
import { join } from "node:path";
import { configDir, tilde } from "../../core/paths.ts";
import type { AuthStatus, Check, Tool } from "../../core/tools.ts";
import { checkAuth, checkSkills, detectAuthStatus, resolveBinary, syncSkills, xdgConfig, xdgData } from "../shared.ts";

const rootDir = () => join(xdgConfig(), "opencode");
const pluginsDir = () => join(rootDir(), "plugins");
const pluginDir = () => join(pluginsDir(), "mango-tools");
const pluginFile = () => join(pluginDir(), "index.ts");
const pluginSource = () => join(import.meta.dir, "plugin.ts");
const hookScript = () => join(configDir(), "adapters/opencode/hooks.ts");
const skillsRoot = () => join(rootDir(), "skills");
const authFiles = () => [join(xdgData(), "opencode", "auth.json"), join(rootDir(), "opencode.json")];

function pruneEmptyDir(dir: string) {
  try {
    rmdirSync(dir);
  } catch (error) {
    const code = (error as { code?: string }).code;
    if (code !== "ENOENT" && code !== "ENOTEMPTY" && code !== "EEXIST") throw error;
  }
}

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
  if (installed) {
    mkdirSync(pluginDir(), { recursive: true });
    rmSync(pluginFile(), { force: true });
    cpSync(pluginSource(), pluginFile());
  } else {
    rmSync(pluginDir(), { recursive: true, force: true });
  }
  syncSkills(skillsRoot(), id, tools, installed);
  if (!installed) {
    pruneEmptyDir(pluginsDir());
    pruneEmptyDir(skillsRoot());
    pruneEmptyDir(rootDir());
  }
}

export function checks(tools: Tool[]): Check[] {
  const file = pluginFile();
  const script = hookScript();
  const hasPlugin = existsSync(file) && readFileSync(file, "utf8").includes("mango-tools");
  const hooks: Check = !hasPlugin
    ? { state: "fail", label: "OpenCode hooks", detail: `no mango-tools plugin in ${tilde(file)}` }
    : existsSync(script)
      ? { state: "ok", label: "OpenCode hooks", detail: tilde(file) }
      : { state: "fail", label: "OpenCode hooks", detail: `${tilde(script)} is missing` };
  return [hooks, checkSkills("OpenCode", skillsRoot(), tools), checkAuth("OpenCode", authStatus(), "opencode auth login")];
}