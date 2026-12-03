import { join } from "node:path";
import type { Context, Tool } from "../core/tools.ts";
import { bucketInfo, formatForOutput, pagesFor } from "./lib.ts";

function session({ cwd }: Context) {
  const info = bucketInfo({ cwd });
  return [
    `mango-wiki: project wiki pages live in ${info.dir} (outside the repository). Never write wiki pages inside the repository.`,
    "Use `mango-wiki for <path>`, `mango-wiki get <id>`, `mango-wiki ls`, `mango-wiki search <q>`, `mango-wiki set <id> -d \"...\" -p \"src/**\"`, `mango-wiki rm <id>`.",
    "Before working in an area, check `mango-wiki for <path>` for hard-won lessons, maps, and E2E notes about it; save new pages the same turn when you learn something a new session would need.",
    "Do not duplicate what the code, git history, or mango-mem memories already show. Full guide: skill mango-wiki.",
  ].join("\n");
}

function brief({ cwd }: Context) {
  const { results } = pagesFor([cwd], { cwd });
  if (!results.length) return null;
  return `Wiki pages relevant here (mango-wiki for <cwd> --brief):\n${formatForOutput(results, { brief: true })}`;
}

export default {
  name: "mango-wiki",
  description: "Per-project wiki pages outside the repository, with path scoping and the mango-wiki CLI.",
  needs: ["git"],
  skill: { name: "mango-wiki", file: join(import.meta.dir, "SKILL.md") },
  session,
  brief,
} satisfies Tool;
