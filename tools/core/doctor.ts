import { resolveBinary } from "../adapters/shared.ts";
import { checks as launcherChecks } from "./launcher.ts";
import type { Adapter, Check, Tool } from "./tools.ts";
import { step } from "./ui.ts";

const MIN_BUN = "1.3.0";
const REGISTRY_MS = 2000;
type Package = { name: string; version: string };

export function requirements(tools: Tool[], adapters: readonly Adapter[]): Check[] {
  const users = new Map<string, string[]>();
  for (const tool of tools) for (const command of tool.needs ?? []) users.set(command, [...(users.get(command) ?? []), tool.name]);
  const installedAdapters = adapters.filter((adapter) => adapter.detect());
  const providerChecks: Check[] = adapters.map((adapter) => {
    const found = resolveBinary(adapter.commands ?? [adapter.command]);
    if (found) return { state: "ok", label: adapter.id, detail: `${adapter.label} (${found}, ${adapter.authStatus().replace("_", " ")})` };
    return {
      state: installedAdapters.length === 0 ? "fail" : "warn",
      label: adapter.id,
      detail: `${adapter.label} (${adapter.command}) not on PATH`,
    };
  });
  return [
    Bun.semver.order(Bun.version, MIN_BUN) >= 0 ? { state: "ok", label: "bun", detail: Bun.version } : { state: "fail", label: "bun", detail: `${Bun.version}; ${MIN_BUN} or newer is needed` },
    ...providerChecks,
    ...[...users].map(([command, names]): Check => (Bun.which(command) ? { state: "ok", label: command } : { state: "fail", label: command, detail: `not on PATH; needed by ${names.join(", ")}` })),
  ];
}

export async function newer({ name, version }: Package) {
  const latest = await fetch(`https://registry.npmjs.org/${name}/latest`, { signal: AbortSignal.timeout(REGISTRY_MS) }).then((reply) => reply.json(), () => null);
  return latest?.version && Bun.semver.order(latest.version, version) > 0 ? `${latest.version} is out; update with \`npx ${name}@latest\`` : null;
}

export async function doctor(tools: Tool[], adapters: readonly Adapter[], installed: boolean, pack: Package) {
  const update = await newer(pack);
  const bins = [
    "mango-tools",
    ...(tools.some((tool) => tool.name === "mango-mem") ? ["mango-mem"] : []),
    ...(tools.some((tool) => tool.name === "mango-wiki") ? ["mango-wiki"] : []),
  ];
  const activeAdapters = adapters.filter((adapter) => adapter.detect());
  const checks = [
    { state: update ? "warn" : "ok", label: "version", detail: update ? `${pack.version}; ${update}` : pack.version } as Check,
    ...requirements(tools, adapters),
    ...(installed
      ? [...launcherChecks(bins), ...activeAdapters.flatMap((adapter) => adapter.checks(tools))]
      : [{ state: "warn", label: "mango-tools", detail: "not installed yet" } as Check]),
    ...tools.flatMap((tool) => tool.checks?.() ?? []),
  ];
  for (const check of checks) step(check.state, check.label, check.detail);
  return checks.every((check) => check.state !== "fail");
}