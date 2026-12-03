import { existsSync, readdirSync } from "node:fs";
import { join } from "node:path";
import type { Adapter } from "../core/tools.ts";
import { resolveBinary } from "./shared.ts";

const PREFERRED_ORDER = ["antigravity", "claude", "codex", "opencode", "cursor", "gemini", "vibe"];
const ADAPTER_ALIASES: Record<string, string> = {
  agy: "antigravity",
  "claude-code": "claude",
  "cursor-agent": "cursor",
};

export function canonicalAdapter(name: string): string {
  const key = name.trim().toLowerCase();
  return ADAPTER_ALIASES[key] ?? key;
}

export function discoverAdapterIds(root = join(import.meta.dir, "..")): string[] {
  const adaptersDir = join(root, "adapters");
  if (!existsSync(adaptersDir)) return [];
  const found = readdirSync(adaptersDir, { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && existsSync(join(adaptersDir, entry.name, "install.ts")))
    .map((entry) => entry.name);
  return found.sort((a, b) => {
    const ai = PREFERRED_ORDER.indexOf(a);
    const bi = PREFERRED_ORDER.indexOf(b);
    if (ai >= 0 && bi >= 0) return ai - bi;
    if (ai >= 0) return -1;
    if (bi >= 0) return 1;
    return a.localeCompare(b);
  });
}

export async function loadAdapters(root = join(import.meta.dir, ".."), ids?: readonly string[]): Promise<Adapter[]> {
  const list = ids ? [...ids] : discoverAdapterIds(root);
  const loaded = await Promise.all(
    list.map(async (id) => {
      const mod = await import(join(root, "adapters", id, "install.ts"));
      return {
        id: mod.id ?? id,
        command: mod.command,
        commands: mod.commands ?? [mod.command],
        label: mod.label,
        detect: mod.detect ?? (() => resolveBinary(mod.commands ?? [mod.command]) !== null),
        authStatus: mod.authStatus ?? (() => (resolveBinary(mod.commands ?? [mod.command]) ? "unknown" : "not_installed")),
        install: mod.install,
        checks: mod.checks,
      } satisfies Adapter;
    }),
  );
  return loaded;
}

export function detectedAdapters(adapters: readonly Adapter[]): Adapter[] {
  return adapters.filter((adapter) => adapter.detect());
}