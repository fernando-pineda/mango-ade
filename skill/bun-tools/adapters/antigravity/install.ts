import { cpSync, existsSync, mkdirSync, rmSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { CONFIG, STATE, readJson, writeJson } from "../../lib.ts";
import { MATCHER } from "./hooks.ts";

const root = join(homedir(), ".gemini/config");
const hooksFile = join(root, "hooks.json");
const skillDir = join(root, "skills/bun-tools");
const hook = { type: "command", command: `bun ${join(CONFIG, "adapters/antigravity/hooks.ts")}`, timeout: 10 };
const hooks = readJson(hooksFile, {});

if (Bun.argv[2] === "uninstall") {
  delete hooks["bun-tools"];
  if (Object.keys(hooks).length === 0) rmSync(hooksFile, { force: true });
  else writeJson(hooksFile, hooks);
  rmSync(skillDir, { recursive: true, force: true });
} else {
  const measure = { PreInvocation: [hook], PostToolUse: [{ matcher: "*", hooks: [hook] }], Stop: [hook] };
  hooks["bun-tools"] = existsSync(join(STATE, "off")) ? measure : { ...measure, SessionStart: [hook], PreToolUse: [{ matcher: MATCHER, hooks: [hook] }] };
  writeJson(hooksFile, hooks);
  mkdirSync(skillDir, { recursive: true });
  cpSync(join(CONFIG, "SKILL.md"), join(skillDir, "SKILL.md"));
}
console.log(existsSync(skillDir) ? `antigravity: hooks in ${hooksFile}, skill in ${skillDir}` : "antigravity: removed");
