import { cpSync, existsSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { delimiter, dirname, join } from "node:path";
import { configDir, readJson, tilde, writeJson } from "../core/paths.ts";
import type { AuthStatus, Check, Tool } from "../core/tools.ts";

export const userHome = () => process.env.HOME || homedir();

export const xdgConfig = () => process.env.XDG_CONFIG_HOME || join(userHome(), ".config");

export const xdgData = () => process.env.XDG_DATA_HOME || join(userHome(), ".local/share");

export function resolveBinary(commands: readonly string[], pathEnv = process.env.PATH ?? ""): string | null {
  const dirs = pathEnv.split(delimiter).filter(Boolean);
  for (const name of commands) {
    for (const dir of dirs) {
      const candidate = join(dir, name);
      try {
        if (statSync(candidate).isFile()) return candidate;
      } catch {}
    }
  }
  return null;
}

export function hasNonEmptyFile(paths: readonly string[]): boolean {
  for (const file of paths) {
    try {
      const stat = statSync(file);
      if (stat.isFile() && stat.size > 2) return true;
    } catch {}
  }
  return false;
}

export function hasNonEmptyEnv(names: readonly string[]): boolean {
  return names.some((name) => {
    const value = process.env[name];
    return typeof value === "string" && value.trim().length > 0;
  });
}

export function detectAuthStatus(
  commands: readonly string[],
  authFiles: readonly string[],
  authEnvVars: readonly string[],
  unknownWhenUnverified = false,
): AuthStatus {
  if (!resolveBinary(commands)) return "not_installed";
  if (hasNonEmptyEnv(authEnvVars) || hasNonEmptyFile(authFiles)) return "signed_in";
  return unknownWhenUnverified ? "unknown" : "signed_out";
}

export function adapterRecord(id: string): string {
  return join(configDir(), `${id}.json`);
}

export function syncSkills(skillsRoot: string, id: string, tools: Tool[], installed: boolean): void {
  const record = adapterRecord(id);
  const previous: string[] = readJson(record, { skills: [] }).skills ?? [];
  for (const name of previous) rmSync(join(skillsRoot, name), { recursive: true, force: true });
  const skills = installed ? tools.flatMap((tool) => (tool.skill ? [tool.skill] : [])) : [];
  for (const skill of skills) {
    const dir = join(skillsRoot, skill.name);
    mkdirSync(dir, { recursive: true });
    cpSync(skill.file, join(dir, "SKILL.md"));
  }
  if (installed) writeJson(record, { skills: skills.map((skill) => skill.name) });
  else rmSync(record, { force: true });
}

export function checkSkills(label: string, skillsRoot: string, tools: Tool[]): Check {
  const skills = tools.flatMap((tool) => (tool.skill ? [tool.skill.name] : []));
  const missing = skills.filter((name) => !existsSync(join(skillsRoot, name, "SKILL.md")));
  return missing.length
    ? { state: "fail", label: `${label} skills`, detail: `missing: ${missing.join(", ")}` }
    : { state: "ok", label: `${label} skills`, detail: `${skills.length} in ${tilde(skillsRoot)}` };
}

export function checkAuth(label: string, status: AuthStatus, loginHint: string): Check {
  if (status === "signed_in") return { state: "ok", label: `${label} auth`, detail: "signed in" };
  if (status === "unknown") return { state: "ok", label: `${label} auth`, detail: `run \`${loginHint}\` if not signed in` };
  if (status === "signed_out") return { state: "warn", label: `${label} auth`, detail: `not signed in; run \`${loginHint}\`` };
  return { state: "warn", label: `${label} auth`, detail: "not installed" };
}

export function mergeCommandHooks(
  settingsFile: string,
  hookCommand: string,
  events: readonly string[],
  matcher: string,
  installed: boolean,
): void {
  const settings = readJson(settingsFile, {});
  const hooks: Record<string, any[]> = typeof settings.hooks === "object" && settings.hooks !== null ? { ...settings.hooks } : {};
  const isOurs = (entry: any): boolean => {
    if (typeof entry?.command === "string" && entry.command.includes("mango-tools")) return true;
    if (Array.isArray(entry?.hooks)) return entry.hooks.some((item: any) => typeof item?.command === "string" && item.command.includes("mango-tools"));
    return false;
  };
  for (const key of Object.keys(hooks)) {
    const kept = Array.isArray(hooks[key]) ? hooks[key].filter((entry) => !isOurs(entry)) : [];
    if (kept.length) hooks[key] = kept;
    else delete hooks[key];
  }
  if (installed) {
    const commandHook = { type: "command", command: hookCommand, timeout: 10 };
    for (const event of events) {
      const entry =
        (event === "PreToolUse" || event === "BeforeTool") && matcher
          ? { matcher, hooks: [commandHook] }
          : event === "PostToolUse" || event === "AfterTool"
            ? { matcher: "*", hooks: [commandHook] }
            : { hooks: [commandHook] };
      hooks[event] = [...(hooks[event] ?? []), entry];
    }
  }
  if (Object.keys(hooks).length) settings.hooks = hooks;
  else delete settings.hooks;
  if (Object.keys(settings).length === 0) rmSync(settingsFile, { force: true });
  else writeJson(settingsFile, settings);
}

const escapeRegExp = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

// Inserts or removes a marker-delimited block in a text file, preserving the rest.
// The block always goes after any existing content, so in TOML no top-level keys of
// the user's file land after our [[hooks]] table and get absorbed into it.
function writeMarkedBlock(file: string, begin: string, end: string, block: string | null): void {
  const text = existsSync(file) ? readFileSync(file, "utf8") : "";
  const cleaned = text.replace(new RegExp(`${escapeRegExp(begin)}[\\s\\S]*?${escapeRegExp(end)}\\n?`), "").replace(/\s+$/, "");
  if (!block) {
    if (cleaned) {
      mkdirSync(dirname(file), { recursive: true });
      writeFileSync(file, `${cleaned}\n`);
    } else {
      rmSync(file, { force: true });
    }
    return;
  }
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, `${cleaned ? `${cleaned}\n\n` : ""}${begin}\n${block}\n${end}\n`);
}

export function syncMarkedBlock(file: string, begin: string, end: string, lines: readonly string[], installed: boolean): void {
  writeMarkedBlock(file, begin, end, installed && lines.length ? lines.join("\n") : null);
}

export function mergeTomlHooksBlock(file: string, begin: string, end: string, block: string, installed: boolean): void {
  writeMarkedBlock(file, begin, end, installed && block ? block : null);
}

export function checkCommandHooks(label: string, settingsFile: string, scriptPath: string): Check {
  const settings = readJson(settingsFile, {});
  const hooks = settings?.hooks;
  const serialized = hooks ? JSON.stringify(hooks) : "";
  if (!serialized.includes("mango-tools")) {
    return { state: "fail", label: `${label} hooks`, detail: `no mango-tools entry in ${tilde(settingsFile)}` };
  }
  return existsSync(scriptPath)
    ? { state: "ok", label: `${label} hooks`, detail: tilde(settingsFile) }
    : { state: "fail", label: `${label} hooks`, detail: `${tilde(scriptPath)} is missing` };
}