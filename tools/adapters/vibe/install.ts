import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { configDir, tilde } from "../../core/paths.ts";
import type { AuthStatus, Check, Tool } from "../../core/tools.ts";
import {
  checkAuth,
  checkSkills,
  detectAuthStatus,
  mergeTomlHooksBlock,
  resolveBinary,
  syncMarkedBlock,
  syncSkills,
  userHome,
} from "../shared.ts";

const vibeHome = () => process.env.VIBE_HOME || join(userHome(), ".vibe");
const hooksFile = () => join(vibeHome(), "hooks.toml");
const skillsRoot = () => join(vibeHome(), "skills");
const agentsMdFile = () => join(vibeHome(), "AGENTS.md");
const hookScript = () => join(configDir(), "adapters/vibe/hooks.ts");
const HOOKS_BEGIN = "# mango-tools hooks begin";
const HOOKS_END = "# mango-tools hooks end";
const RULES_BEGIN = "<!-- mango-tools rules begin -->";
const RULES_END = "<!-- mango-tools rules end -->";

export const id = "vibe";
export const command = "vibe";
export const commands = ["vibe", "vibe-acp"] as const;
export const label = "Mistral Vibe";

export function detect(): boolean {
  return resolveBinary(commands) !== null;
}

export function authStatus(): AuthStatus {
  // Mirrors the vibe provider spec in crates/mango-session/src/providers.rs.
  return detectAuthStatus(
    commands,
    [join(vibeHome(), "whoami_cache.json"), join(vibeHome(), ".env"), join(vibeHome(), "config.toml")],
    ["MISTRAL_API_KEY"],
    false,
  );
}

export function install(tools: Tool[], installed: boolean) {
  syncSkills(skillsRoot(), id, tools, installed);
  const rules = tools.map((tool) => `- \`${tool.name}\`: ${tool.description}`);
  syncMarkedBlock(agentsMdFile(), RULES_BEGIN, RULES_END, rules.length ? ["## mango-tools", "", ...rules] : [], installed);
  const hookCommand = JSON.stringify(`bun ${hookScript()}`);
  const entries = [
    ...(tools.length
      ? [
          [
            "[[hooks]]",
            'name = "mango-tools-session-start"',
            'type = "session_start"',
            `command = ${hookCommand}`,
            "timeout = 10.0",
            'description = "Inject the mango-tools session brief (memories and wiki pages) as context"',
          ].join("\n"),
        ]
      : []),
    [
      "[[hooks]]",
      'name = "mango-tools-turn"',
      'type = "pre_agent"',
      'match = "main"',
      `command = ${hookCommand}`,
      "timeout = 5.0",
      'description = "Inject mango-tools turn reminders"',
    ].join("\n"),
    [
      "[[hooks]]",
      'name = "mango-tools-inbox"',
      'type = "post_tool"',
      `command = ${hookCommand}`,
      "timeout = 5.0",
      'description = "Inject new mango inbox messages for this worker session after tool calls"',
    ].join("\n"),
  ].join("\n\n");
  mergeTomlHooksBlock(hooksFile(), HOOKS_BEGIN, HOOKS_END, installed && tools.length ? entries : "", installed && tools.length > 0);
}

export function checks(tools: Tool[]): Check[] {
  const hooks = existsSync(hooksFile()) ? readFileSync(hooksFile(), "utf8") : "";
  const rules = existsSync(agentsMdFile()) ? readFileSync(agentsMdFile(), "utf8") : "";
  return [
    hooks.includes(HOOKS_BEGIN) && existsSync(hookScript())
      ? { state: "ok", label: "Vibe hooks", detail: tilde(hooksFile()) }
      : { state: "fail", label: "Vibe hooks", detail: `no mango-tools block in ${tilde(hooksFile())}` },
    checkSkills("Vibe", skillsRoot(), tools),
    rules.includes("mango-tools rules")
      ? { state: "ok", label: "Vibe rules", detail: tilde(agentsMdFile()) }
      : { state: "fail", label: "Vibe rules", detail: `no mango-tools block in ${tilde(agentsMdFile())}` },
    checkAuth("Vibe", authStatus(), "vibe"),
  ];
}
