import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { CONFIG, mainRoot, slug } from "../core/paths.ts";
import { changesFiles, type Context, type Tool } from "../core/tools.ts";

const INDEX_LINES = 40;
const ROOT = join(CONFIG, "memory");
const dirOf = (cwd: string) => join(ROOT, slug(mainRoot(cwd)));

function session({ cwd }: Context) {
  const dir = dirOf(cwd);
  const index = join(dir, "MEMORY.md");
  const lines = existsSync(index) ? readFileSync(index, "utf8").trim().split("\n") : [];
  const shown = lines.length > INDEX_LINES ? [...lines.slice(0, INDEX_LINES), `... ${lines.length - INDEX_LINES} more lines in ${index}; shorten the index ...`] : lines;
  return [
    `memory-md: this project's memory is in ${dir}, outside the repository. Never write memory files inside the project.`,
    "MEMORY.md is the index, one line per memory: `- [Title](file.md): one-line summary`. Each memory is its own file with frontmatter `name`, `description`, `type` (user, feedback, project or reference) and a short body.",
    "Read a memory file before working on what it covers.",
    "Save a memory when the user states a decision, corrects you or shares a preference, and when you learn a project fact that the code does not show. Update or delete a memory that is wrong or outdated instead of adding a second one.",
    "Do not save what the code or the git history already shows. Format and examples: skill memory-md.",
    shown.length ? `Index:\n${shown.join("\n")}` : "Index: no memories yet.",
  ].join("\n");
}

const reminder = ({ cwd }: Context) => `memory-md: save decisions, corrections and project facts the code does not show in ${dirOf(cwd)} (index MEMORY.md); fix or delete outdated memories.`;

function after({ call, turn }: Context) {
  const saves = call!.kind === "shell" ? /\b(write|edits?)\(\s*["'`][^"'`]*mango-tools\/memory\//.test(call!.command) : changesFiles(call!) && call!.path.includes(ROOT);
  if (saves) turn.saved = true;
  else if (changesFiles(call!)) turn.changed = true;
}

const stop = ({ cwd, turn }: Context) => (turn.changed && !turn.saved ? `memory-md: this turn changed files and saved no memory. If it produced a decision, a correction from the user or a project fact the code does not show, save it now in ${dirOf(cwd)}. Otherwise finish.` : null);

export default {
  name: "memory-md",
  description: "Per-project memory files kept outside the repository, loaded at session start and maintained every turn.",
  skill: { name: "memory-md", file: join(import.meta.dir, "SKILL.md") },
  session,
  reminder,
  after,
  stop,
} satisfies Tool;
