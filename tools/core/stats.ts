import { existsSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { CONFIG, STATE, readJson } from "./paths.ts";

const UNUSED_DAYS = 30;

export async function stats() {
  const dir = join(STATE, "conversations");
  const all = (existsSync(dir) ? readdirSync(dir) : []).map((file) => readJson(join(dir, file), {})).filter((c) => c.turns > 0);
  const sum = (list: any[], pick: (c: any) => number) => list.reduce((total, c) => total + (pick(c) ?? 0), 0);
  const groups = Map.groupBy(all, (c) => c.active.join(", ") || "none");
  console.table(
    [...groups].map(([tools, list]) => {
      const turns = sum(list, (c) => c.turns);
      return {
        "active tools": tools,
        conversations: list.length,
        turns,
        "model calls per turn": (sum(list, (c) => c.invocations) / turns).toFixed(1),
        "tool calls per turn": (sum(list, (c) => sum(Object.values(c.tools), (n) => n)) / turns).toFixed(1),
        rejected: sum(list, (c) => c.denied),
        "asked to continue": sum(list, (c) => c.asked),
        scripts: sum(list, (c) => c.state["bun-tools"]?.scripts),
        "recipes run": sum(list, (c) => c.state["bun-tools"]?.recipesRun),
        "recipes saved": sum(list, (c) => c.state["bun-tools"]?.recipesSaved),
      };
    }),
  );
  if (!existsSync(join(CONFIG, "bun-tools"))) return;
  const { recipeList, RECIPES } = await import(join(CONFIG, "bun-tools/lib.ts"));
  const limit = Date.now() - UNUSED_DAYS * 86400000;
  const stale = recipeList().filter((r: any) => r.scope !== "factory" && (r.last ?? 0) < limit);
  console.log(stale.length ? `Recipes not used in ${UNUSED_DAYS} days:\n${stale.map((r: any) => `  ${r.file}`).join("\n")}` : `Every saved recipe in ${RECIPES} was used in the last ${UNUSED_DAYS} days.`);
}
