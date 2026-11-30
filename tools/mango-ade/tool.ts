import { existsSync } from "node:fs";
import { join } from "node:path";
import type { Check, Tool } from "../core/tools.ts";

const copies = [join(import.meta.dir, "SKILL.md"), join(import.meta.dir, "../../skill/mango/SKILL.md")];
const mango = (...args: string[]) => Bun.spawnSync(["mango", ...args], { stderr: "ignore" });

function checks(): Check[] {
  if (!Bun.which("mango")) return [{ state: "warn", label: "mango", detail: "not on PATH; the mango skill needs the mango binary" }];
  const ping = mango("ping");
  return [
    { state: "ok", label: "mango", detail: mango("--version").stdout.toString().trim() },
    ping.exitCode === 0 ? { state: "ok", label: "mango daemon", detail: ping.stdout.toString().trim() } : { state: "warn", label: "mango daemon", detail: "not reachable; start it with `mango daemon`" },
  ];
}

export default {
  name: "mango-ade",
  description: "The mango skill: sessions, messages, displays and secrets.",
  skill: { name: "mango", file: copies.find(existsSync) ?? copies[0] },
  checks,
} satisfies Tool;
