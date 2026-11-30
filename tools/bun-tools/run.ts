import { rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { helpers, prune } from "./lib.ts";

Object.assign(globalThis, helpers);
prune();

function parse(source: string) {
  const blocks: Record<string, string> = {};
  const code = source.replace(/^<<<([A-Za-z_]\w*)\n([\s\S]*?)\n>>>$/gm, (_, name, text) => {
    blocks[name] = text;
    return "";
  });
  return { blocks, code };
}

function value(text: string) {
  try {
    return JSON.parse(text);
  } catch {
    return text;
  }
}

async function script(source: string) {
  const { blocks, code } = parse(source);
  Object.assign(globalThis, blocks);
  const file = join(tmpdir(), `bun-tools-${process.pid}.ts`);
  writeFileSync(file, `${code}\nexport {};\n`);
  try {
    await import(file);
  } finally {
    rmSync(file);
  }
}

async function main([command, ...rest]: string[]) {
  if (command === "recipe") {
    const [name, ...pairs] = rest;
    const args = pairs.length === 1 && pairs[0].startsWith("{") ? JSON.parse(pairs[0]) : Object.fromEntries(pairs.map((p) => [p.slice(0, p.indexOf("=")), value(p.slice(p.indexOf("=") + 1))]));
    const result = await helpers.recipe(name, args);
    if (result !== undefined) helpers.print(result);
  } else if (command === "recipes") await helpers.recipes();
  else if (command === "history") await helpers.history();
  else if (command === "undo") await helpers.undo(Number(rest[0] ?? 1));
  else await script(await Bun.stdin.text());
}

export async function run(args: string[]) {
  try {
    await main(args);
  } catch (error: any) {
    console.log(`## ERROR\n${error?.message ?? error}`);
    process.exit(1);
  }
}

if (import.meta.main) await run(Bun.argv.slice(2));
