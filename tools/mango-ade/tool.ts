import { existsSync } from "node:fs";
import { join } from "node:path";
import type { Tool } from "../core/tools.ts";

const copies = [join(import.meta.dir, "SKILL.md"), join(import.meta.dir, "../../skill/mango/SKILL.md")];

export default {
  name: "mango-ade",
  description: "The mango skill: drive Mango sessions, messages, displays and secrets from a terminal agent.",
  skill: { name: "mango", file: copies.find(existsSync) ?? copies[0] },
} satisfies Tool;
