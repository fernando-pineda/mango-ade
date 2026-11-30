import { existsSync } from "node:fs";
import { join } from "node:path";
import { CONFIG, mainRoot, slug } from "../core/paths.ts";
import { changesFiles, type Context, type Tool } from "../core/tools.ts";

const CHECK = /\b(test|tests|spec|lint|eslint|biome|clippy|check|tsc|typecheck|mypy|pyright|ruff|vet|build|compile|pytest|jest|vitest|rspec|phpunit|validate)\b/i;
const AGENT = { antigravity: "antigravity-cli" } as Record<string, string>;
const packOf = (cwd: string) => join(CONFIG, "packs", slug(mainRoot(cwd)), "review-pack.md");

function session({ cwd, harness }: Context) {
  const pack = packOf(cwd);
  return [
    "coding-best-practices: rules for every code change.",
    "- Match the local pattern: naming, file layout, argument order and error handling as in the surrounding code.",
    "- DRY. Search before writing. If the same logic would appear twice, extract it.",
    "- SOLID where it removes real coupling: one responsibility per unit, depend on the interfaces that exist. No speculative abstraction; solve what was asked, not what might be asked.",
    "- No defensive filler: no catch that swallows an error, no default that hides a bug.",
    "- No explanatory comments; the code explains itself. Tool directives (lint or type ignores) are the only exception.",
    "- Touch only what the task needs.",
    "- Check an API against the installed source or the official docs of the installed version before you use it. Do not rely on memory.",
    `- Before you write in a language or framework that has no best-practice skill in your skill list, load the skill coding-best-practices and follow its search (\`npx skills find\`, install with \`-g -a ${AGENT[harness]} -y\`).`,
    "- Before you finish, run the project's own checks (tests, lint, types, build) for what you changed and fix what fails.",
    existsSync(pack) ? `Review pack of this project, read it before writing code: ${pack}` : `No review pack for this project yet. The skill writes it to ${pack}.`,
  ].join("\n");
}

const reminder = () => "coding-best-practices: local pattern, DRY, no speculative abstraction, no explanatory comments, APIs checked against installed source or official docs, best-practice skill for the stack, project checks run before finishing.";

function after({ call, turn }: Context) {
  if (changesFiles(call!)) turn.changed = true;
  if (call!.kind === "shell" && CHECK.test(call!.command)) turn.checked = true;
}

const stop = ({ turn }: Context) => (turn.changed && !turn.checked ? "coding-best-practices: this turn changed files and ran no check. Run the project's tests, lint, types or build for what you changed and fix what fails. If the project has no check for it, say so and finish." : null);

export default {
  name: "coding-best-practices",
  description: "Code rules (DRY, SOLID, local patterns), best-practice skill search per stack, current docs and checks before finishing.",
  skill: { name: "coding-best-practices", file: join(import.meta.dir, "SKILL.md") },
  session,
  reminder,
  after,
  stop,
} satisfies Tool;
