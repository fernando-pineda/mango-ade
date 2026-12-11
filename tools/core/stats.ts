import { existsSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { STATE, readJsonSafe } from "./paths.ts";

export async function stats() {
  const dir = join(STATE, "conversations");
  const all = (existsSync(dir) ? readdirSync(dir) : [])
    .filter((file) => file.endsWith(".json"))
    .map((file) => readJsonSafe(join(dir, file), {}))
    .filter((c) => c.turns > 0);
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
      };
    }),
  );
}
