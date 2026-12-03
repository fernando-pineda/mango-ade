import { baseFlags, flag, parseArgs, storeFlags, valueFlag, type ParsedArgs } from "../core/cli.ts";
import { tilde } from "../core/paths.ts";
import { StoreError } from "../core/store.ts";
import {
  MemError,
  bucketInfo,
  formatForOutput,
  formatRecord,
  formatSearchHits,
  formatSummaryLine,
  getMemory,
  listMemories,
  memoriesFor,
  reindexMemories,
  removeMemory,
  searchMemories,
  setMemory,
  type ScopeInput,
} from "./lib.ts";

const USAGE = `usage: mango-mem <command> [args] [flags]

commands:
  ls [--type <t>] [--scoped | --unscoped]
  get <id> [<id2>...]
  for <path> [<path2>...] [--full | --brief]
  search <query> [--type <t>] [--regex]
  set <id> [body] [-d|--description <text>] [-t|--type <t>] [-p|--path <glob>...] [--clear-paths] [--name <title>] [--stdin]
  rm <id> [<id2>...]
  reindex
  dir

global flags:
  --cwd <dir>      base working directory (default: current directory)
  --project <dir>  explicit project directory
  -g, --global     use global memory store
  --no-global      exclude global memories from ls, for, search
  --json           output JSON
  -h, --help       show this help`;

type MemArgs = ParsedArgs & {
  type?: string;
  scoped?: boolean;
  full: boolean;
  brief: boolean;
  regex: boolean;
  description?: string;
  name?: string;
  paths: string[];
  hasPaths: boolean;
  clearPaths: boolean;
  stdin: boolean;
};

function parse(argv: string[]): MemArgs {
  const parsed = parseArgs(
    argv,
    baseFlags({
      ...storeFlags(),
      "-g": flag((out) => {
        out.global = true;
      }),
      "--global": flag((out) => {
        out.global = true;
      }),
      "--no-global": flag((out) => {
        out.includeGlobal = false;
      }),
      "-t": valueFlag((out, value) => {
        out.type = value;
      }),
      "--type": valueFlag((out, value) => {
        out.type = value;
      }),
      "--scoped": flag((out) => {
        out.scoped = true;
      }),
      "--unscoped": flag((out) => {
        out.scoped = false;
      }),
      "--clear-paths": flag((out) => {
        out.clearPaths = true;
      }),
    }),
  ) as MemArgs;
  parsed.full = Boolean(parsed.full);
  parsed.brief = Boolean(parsed.brief);
  parsed.regex = Boolean(parsed.regex);
  parsed.paths = (parsed.paths as string[] | undefined) ?? [];
  parsed.hasPaths = Boolean(parsed.hasPaths);
  parsed.clearPaths = Boolean(parsed.clearPaths);
  parsed.stdin = Boolean(parsed.stdin);
  return parsed;
}

export async function main(argv: string[]): Promise<number> {
  try {
    const parsed = parse(argv);
    if (parsed.help || !parsed.command) {
      console.log(USAGE);
      return parsed.help ? 0 : 2;
    }
    const scope: ScopeInput = {
      ...(parsed.cwd ? { cwd: parsed.cwd } : {}),
      ...(parsed.project ? { project: parsed.project } : {}),
      ...(parsed.global ? { global: true } : {}),
    };
    type CliOutput =
      | ReturnType<typeof listMemories>
      | ReturnType<typeof memoriesFor>["results"]
      | ReturnType<typeof searchMemories>
      | ReturnType<typeof setMemory>
      | ReturnType<typeof setMemory>[]
      | ReturnType<typeof removeMemory>[]
      | ReturnType<typeof bucketInfo>;
    const print = (text: string, data: CliOutput) => {
      console.log(parsed.json ? JSON.stringify(data, null, 2) : text);
    };

    switch (parsed.command) {
      case "ls": {
        const list = listMemories({ ...scope, type: parsed.type, scoped: parsed.scoped, includeGlobal: parsed.includeGlobal });
        print(list.length ? list.map(formatSummaryLine).join("\n") : "(no memories)", list);
        return 0;
      }
      case "get": {
        if (parsed.positionals.length === 0) throw new MemError("get requires at least one id", 2);
        const records = parsed.positionals.map((id) => {
          const rec = getMemory(id, scope);
          if (!rec) throw new MemError(`memory not found: ${id}`, 1);
          return rec;
        });
        print(records.map(formatRecord).join("\n\n---\n\n"), records);
        return 0;
      }
      case "for": {
        if (parsed.positionals.length === 0) throw new MemError("for requires at least one path", 2);
        const { results } = memoriesFor(parsed.positionals, { ...scope, includeGlobal: parsed.includeGlobal });
        print(formatForOutput(results, { full: parsed.full, brief: parsed.brief }), results);
        return 0;
      }
      case "search": {
        if (parsed.positionals.length === 0) throw new MemError("search requires a query", 2);
        const hits = searchMemories(parsed.positionals.join(" "), {
          ...scope,
          type: parsed.type,
          regex: parsed.regex,
          includeGlobal: parsed.includeGlobal,
        });
        print(formatSearchHits(hits), hits);
        return 0;
      }
      case "set": {
        const [id, ...bodyParts] = parsed.positionals;
        if (!id) throw new MemError("set requires an id", 2);
        let body: string | undefined = bodyParts.length > 0 ? bodyParts.join(" ") : undefined;
        if (body === undefined && (parsed.stdin || !process.stdin.isTTY)) {
          const piped = await Bun.stdin.text();
          if (piped.trim()) body = piped;
        }
        const record = setMemory({
          ...scope,
          id,
          body,
          description: parsed.description,
          type: parsed.type,
          name: parsed.name,
          paths: parsed.hasPaths ? parsed.paths : undefined,
          clearPaths: parsed.clearPaths,
        });
        print(`saved ${record.id} (${tilde(record.file)})`, record);
        return 0;
      }
      case "rm": {
        if (parsed.positionals.length === 0) throw new MemError("rm requires at least one id", 2);
        const removed = parsed.positionals.map((id) => removeMemory(id, scope));
        print(removed.map((item) => `removed ${item.id}`).join("\n"), removed);
        return 0;
      }
      case "reindex": {
        const list = reindexMemories(scope);
        const info = bucketInfo(scope);
        print(`indexed ${list.length} memories in ${tilde(info.index ?? info.dir)}`, list);
        return 0;
      }
      case "dir": {
        const info = bucketInfo(scope);
        print(info.dir, info);
        return 0;
      }
      default:
        throw new MemError(`unknown command ${JSON.stringify(parsed.command)}`, 2);
    }
  } catch (error) {
    if (error instanceof StoreError) {
      console.error(error.message);
      return error.code;
    }
    console.error(error instanceof Error ? error.message : String(error));
    return 1;
  }
}

if (import.meta.main) {
  process.exit(await main(Bun.argv.slice(2)));
}
