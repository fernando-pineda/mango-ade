import { cpSync, mkdirSync, rmSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { CONFIG, readJson, writeJson } from "../../core/paths.ts";
import type { Tool } from "../../core/tools.ts";
import { TOOL_KINDS } from "./hooks.ts";

const root = join(homedir(), ".gemini/config");
const hooksFile = join(root, "hooks.json");
const record = join(CONFIG, "antigravity.json");
const skillDir = (name: string) => join(root, "skills", name);

export const command = "agy";

export function install(tools: Tool[], installed: boolean) {
  const hook = { type: "command", command: `bun ${join(CONFIG, "adapters/antigravity/hooks.ts")}`, timeout: 10 };
  const hooks = readJson(hooksFile, {});
  const kinds = new Set(tools.flatMap((tool) => tool.gates ?? []));
  const matcher = Object.keys(TOOL_KINDS).filter((name) => kinds.has(TOOL_KINDS[name])).join("|");
  delete hooks["mango-tools"];
  if (installed)
    hooks["mango-tools"] = {
      ...(tools.length ? { SessionStart: [hook] } : {}),
      PreInvocation: [hook],
      ...(matcher ? { PreToolUse: [{ matcher, hooks: [hook] }] } : {}),
      PostToolUse: [{ matcher: "*", hooks: [hook] }],
      Stop: [hook],
    };
  if (Object.keys(hooks).length === 0) rmSync(hooksFile, { force: true });
  else writeJson(hooksFile, hooks);

  const skills = tools.flatMap((tool) => (tool.skill ? [tool.skill] : []));
  for (const name of readJson(record, { skills: [] }).skills) rmSync(skillDir(name), { recursive: true, force: true });
  for (const skill of skills) {
    mkdirSync(skillDir(skill.name), { recursive: true });
    cpSync(skill.file, join(skillDir(skill.name), "SKILL.md"));
  }
  if (installed) writeJson(record, { skills: skills.map((skill) => skill.name) });
  return installed ? `Antigravity: hooks in ${hooksFile}, ${skills.length} skills in ${join(root, "skills")}` : "Antigravity: hooks and skills removed";
}
