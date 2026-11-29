import { existsSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { CONFIG, STATE, readJson, recipeList } from "./lib.ts";

const UNUSED_DAYS = 30;
const dir = join(STATE, "conversations");
const all = (existsSync(dir) ? readdirSync(dir) : []).map((file) => readJson(join(dir, file), {})).filter((c) => c.turns > 0);
const sum = (list: any[], pick: (c: any) => number) => list.reduce((total, c) => total + pick(c), 0);
const tools = (c: any) => sum(Object.values(c.tools), (n) => n);

const rows = ["on", "off"].map((mode) => {
  const list = all.filter((c) => c.mode === mode);
  const turns = sum(list, (c) => c.turns) || 1;
  return {
    "bun-tools": mode,
    conversations: list.length,
    turns: sum(list, (c) => c.turns),
    "model calls per turn": (sum(list, (c) => c.invocations) / turns).toFixed(1),
    "tool calls per turn": (sum(list, tools) / turns).toFixed(1),
    rejected: sum(list, (c) => c.denied),
    scripts: sum(list, (c) => c.scripts),
    "recipes run": sum(list, (c) => c.recipesRun),
    "recipes saved": sum(list, (c) => c.recipesSaved),
  };
});
console.table(rows);

const limit = Date.now() - UNUSED_DAYS * 86400000;
const stale = recipeList().filter((r) => r.scope !== "factory" && (r.last ?? 0) < limit);
console.log(stale.length ? `Recipes not used in ${UNUSED_DAYS} days:\n${stale.map((r) => `  ${r.file}`).join("\n")}` : `Every saved recipe in ${join(CONFIG, "recipes")} was used in the last ${UNUSED_DAYS} days.`);
