import { cpSync, existsSync, mkdirSync, rmSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { CONFIG, readJson, tilde, writeJson } from "../../core/paths.ts";
import type { Check, Tool } from "../../core/tools.ts";
import { TOOL_KINDS } from "./hooks.ts";

const root = join(homedir(), ".gemini/config");
const hooksFile = join(root, "hooks.json");
const record = join(CONFIG, "antigravity.json");
const skillDir = (name: string) => join(root, "skills", name);

export const command = "agy";
export const label = "Antigravity CLI";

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
}

export function checks(tools: Tool[]): Check[] {
  const entry = readJson(hooksFile, {})["mango-tools"];
  const script = entry?.PreInvocation?.[0]?.command.replace(/^bun /, "");
  const skills = tools.flatMap((tool) => (tool.skill ? [tool.skill.name] : []));
  const missing = skills.filter((name) => !existsSync(join(skillDir(name), "SKILL.md")));
  return [
    !entry ? { state: "fail", label: "Antigravity hooks", detail: `no mango-tools entry in ${tilde(hooksFile)}` } : existsSync(script) ? { state: "ok", label: "Antigravity hooks", detail: tilde(hooksFile) } : { state: "fail", label: "Antigravity hooks", detail: `${tilde(script)} is missing` },
    missing.length ? { state: "fail", label: "Antigravity skills", detail: `missing: ${missing.join(", ")}` } : { state: "ok", label: "Antigravity skills", detail: `${skills.length} in ${tilde(join(root, "skills"))}` },
  ];
}
