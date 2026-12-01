import { existsSync, rmSync } from "node:fs";
import { join } from "node:path";
import { configDir, readJson, tilde, writeJson } from "../../core/paths.ts";
import type { AuthStatus, Check, Tool } from "../../core/tools.ts";
import { checkAuth, checkSkills, detectAuthStatus, resolveBinary, syncSkills, userHome } from "../shared.ts";
import { TOOL_KINDS } from "./hooks.ts";

const rootDir = () => join(userHome(), ".gemini/config");
const hooksFile = () => join(rootDir(), "hooks.json");
const skillsRoot = () => join(rootDir(), "skills");
const authFiles = () => {
  const geminiHome = process.env.GEMINI_HOME || join(userHome(), ".gemini");
  return [
    join(geminiHome, "antigravity-cli", "jetski_state.pbtxt"),
    join(geminiHome, "antigravity", "antigravity_state.pbtxt"),
    join(geminiHome, "antigravity", "oauth_creds.json"),
    join(geminiHome, "oauth_creds.json"),
    join(geminiHome, "google_accounts.json"),
  ];
};

export const id = "antigravity";
export const command = "agy";
export const commands = ["agy"] as const;
export const label = "Antigravity CLI";

export function detect(): boolean {
  return resolveBinary(commands) !== null;
}

export function authStatus(): AuthStatus {
  return detectAuthStatus(commands, authFiles(), ["GEMINI_API_KEY"], false);
}

export function install(tools: Tool[], installed: boolean) {
  const hook = { type: "command", command: `bun ${join(configDir(), "adapters/antigravity/hooks.ts")}`, timeout: 10 };
  const file = hooksFile();
  const hooks = readJson(file, {});
  const kinds = new Set(tools.flatMap((tool) => tool.gates ?? []));
  const matcher = Object.keys(TOOL_KINDS).filter((name) => kinds.has(TOOL_KINDS[name])).join("|");
  delete hooks["mango-tools"];
  if (installed) {
    hooks["mango-tools"] = {
      ...(tools.length ? { SessionStart: [hook] } : {}),
      PreInvocation: [hook],
      ...(matcher ? { PreToolUse: [{ matcher, hooks: [hook] }] } : {}),
      PostToolUse: [{ matcher: "*", hooks: [hook] }],
      Stop: [hook],
    };
  }
  if (Object.keys(hooks).length === 0) rmSync(file, { force: true });
  else writeJson(file, hooks);

  syncSkills(skillsRoot(), id, tools, installed);
}

export function checks(tools: Tool[]): Check[] {
  const file = hooksFile();
  const entry = readJson(file, {})["mango-tools"];
  const script = entry?.PreInvocation?.[0]?.command.replace(/^bun /, "");
  return [
    !entry
      ? { state: "fail", label: "Antigravity hooks", detail: `no mango-tools entry in ${tilde(file)}` }
      : existsSync(script)
        ? { state: "ok", label: "Antigravity hooks", detail: tilde(file) }
        : { state: "fail", label: "Antigravity hooks", detail: `${tilde(script)} is missing` },
    checkSkills("Antigravity", skillsRoot(), tools),
    checkAuth("Antigravity", authStatus(), "agy"),
  ];
}