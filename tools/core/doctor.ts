import { check as launcher } from "./launcher.ts";
import type { Check, Tool } from "./tools.ts";
import { step } from "./ui.ts";

const MIN_BUN = "1.1.0";
type Adapter = { command: string; label: string; checks: (tools: Tool[]) => Check[] };

export function requirements(tools: Tool[], adapters: Adapter[]): Check[] {
  const users = new Map<string, string[]>();
  for (const tool of tools) for (const command of tool.needs ?? []) users.set(command, [...(users.get(command) ?? []), tool.name]);
  return [
    Bun.semver.order(Bun.version, MIN_BUN) >= 0 ? { state: "ok", label: "bun", detail: Bun.version } : { state: "fail", label: "bun", detail: `${Bun.version}; ${MIN_BUN} or newer is needed` },
    ...adapters.map((adapter): Check => (Bun.which(adapter.command) ? { state: "ok", label: adapter.command, detail: adapter.label } : { state: "fail", label: adapter.command, detail: `${adapter.label} is not on PATH` })),
    ...[...users].map(([command, names]): Check => (Bun.which(command) ? { state: "ok", label: command } : { state: "fail", label: command, detail: `not on PATH; needed by ${names.join(", ")}` })),
  ];
}

export function doctor(tools: Tool[], adapters: Adapter[], installed: boolean) {
  const checks = [...requirements(tools, adapters), ...(installed ? [launcher(), ...adapters.flatMap((adapter) => adapter.checks(tools))] : [{ state: "warn", label: "mango-tools", detail: "not installed yet" } as Check]), ...tools.flatMap((tool) => tool.checks?.() ?? [])];
  for (const check of checks) step(check.state, check.label, check.detail);
  return checks.every((check) => check.state !== "fail");
}
