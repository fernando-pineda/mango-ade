import { baseFlags, parseArgs, storeFlags, valueFlag, type ParsedArgs } from "../core/cli.ts";
import { tilde, WIKI_ROOT } from "../core/paths.ts";
import { StoreError } from "../core/store.ts";
import {
  WikiError,
  bucketInfo,
  formatForOutput,
  formatRecord,
  formatSearchHits,
  formatSummaryLine,
  getPage,
  listPages,
  migrateLegacyWiki,
  pagesFor,
  removePage,
  searchPages,
  setPage,
  type ScopeInput,
} from "./lib.ts";

const USAGE = `usage: mango-wiki <command> [args] [flags]

commands:
  ls
  get <id> [<id2>...]
  for <path> [<path2>...] [--full | --brief]
  search <query> [--regex]
  set <id> [-d|--description <text>] [-p|--path <glob>...] [--name <title>] [--stdin]
  rm <id> [<id2>...]
  dir
  migrate --from <dir>

global flags:
  --cwd <dir>      base working directory (default: current directory)
  --project <dir>  explicit project directory
  --json           output JSON
  -h, --help       show this help`;

type WikiArgs = ParsedArgs & {
  full: boolean;
  brief: boolean;
  regex: boolean;
  description?: string;
  name?: string;
  paths: string[];
  hasPaths: boolean;
  stdin: boolean;
  from?: string;
};

function parse(argv: string[]): WikiArgs {
  const parsed = parseArgs(
    argv,
    baseFlags({
      ...storeFlags(),
      "--from": valueFlag((out, value) => {
        out.from = value;
      }),
    }),
  ) as WikiArgs;
  parsed.full = Boolean(parsed.full);
  parsed.brief = Boolean(parsed.brief);
  parsed.regex = Boolean(parsed.regex);
  parsed.paths = (parsed.paths as string[] | undefined) ?? [];
  parsed.hasPaths = Boolean(parsed.hasPaths);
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
    };
    type CliOutput =
      | ReturnType<typeof listPages>
      | ReturnType<typeof pagesFor>["results"]
      | ReturnType<typeof searchPages>
      | ReturnType<typeof setPage>
      | ReturnType<typeof removePage>[]
      | ReturnType<typeof bucketInfo>
      | ReturnType<typeof migrateLegacyWiki>;
    const print = (text: string, data: CliOutput) => {
      console.log(parsed.json ? JSON.stringify(data, null, 2) : text);
    };

    switch (parsed.command) {
      case "ls": {
        const list = listPages(scope);
        print(list.length ? list.map(formatSummaryLine).join("\n") : "(no pages)", list);
        return 0;
      }
      case "get": {
        if (parsed.positionals.length === 0) throw new WikiError("get requires at least one id", 2);
        const records = parsed.positionals.map((id) => {
          const rec = getPage(id, scope);
          if (!rec) throw new WikiError(`page not found: ${id}`, 1);
          return rec;
        });
        print(records.map(formatRecord).join("\n\n---\n\n"), records);
        return 0;
      }
      case "for": {
        if (parsed.positionals.length === 0) throw new WikiError("for requires at least one path", 2);
        const { results } = pagesFor(parsed.positionals, scope);
        print(formatForOutput(results, { full: parsed.full, brief: parsed.brief }), results);
        return 0;
      }
      case "search": {
        if (parsed.positionals.length === 0) throw new WikiError("search requires a query", 2);
        const hits = searchPages(parsed.positionals.join(" "), { ...scope, regex: parsed.regex });
        print(formatSearchHits(hits), hits);
        return 0;
      }
      case "set": {
        const [id, ...bodyParts] = parsed.positionals;
        if (!id) throw new WikiError("set requires an id", 2);
        let body: string | undefined = bodyParts.length > 0 ? bodyParts.join(" ") : undefined;
        if (body === undefined && (parsed.stdin || !process.stdin.isTTY)) {
          const piped = await Bun.stdin.text();
          if (piped.trim()) body = piped;
        }
        const record = setPage({
          ...scope,
          id,
          body,
          description: parsed.description,
          name: parsed.name,
          paths: parsed.hasPaths ? parsed.paths : undefined,
        });
        print(`saved ${record.id} (${tilde(record.file)})`, record);
        return 0;
      }
      case "rm": {
        if (parsed.positionals.length === 0) throw new WikiError("rm requires at least one id", 2);
        const removed = parsed.positionals.map((id) => removePage(id, scope));
        print(removed.map((item) => `removed ${item.id}`).join("\n"), removed);
        return 0;
      }
      case "dir": {
        const info = bucketInfo(scope);
        print(info.dir, info);
        return 0;
      }
      case "migrate": {
        if (!parsed.from) throw new WikiError("migrate requires --from <dir>", 2);
        const result = migrateLegacyWiki(parsed.from);
        print(
          `migrated ${result.copied} pages, appended ${result.appended}, skipped ${result.skipped}, ${result.symlinked} symlinks not followed, into ${tilde(WIKI_ROOT)} (${result.buckets.length} project buckets; source kept at ${parsed.from})`,
          result,
        );
        return 0;
      }
      default:
        throw new WikiError(`unknown command ${JSON.stringify(parsed.command)}`, 2);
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
