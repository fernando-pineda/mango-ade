import { StoreError } from "./store.ts";

export type ParsedArgs = {
  command: string;
  positionals: string[];
  cwd?: string;
  project?: string;
  global: boolean;
  includeGlobal: boolean;
  json: boolean;
  help: boolean;
  [key: string]: unknown;
};

export type FlagHandler = (out: ParsedArgs, value: string | undefined) => void;
export type FlagSpec = Record<string, { takes?: boolean; set: FlagHandler }>;

export const flag = (set: FlagHandler): { takes?: boolean; set: FlagHandler } => ({ set });
export const valueFlag = (set: (out: ParsedArgs, value: string) => void): { takes: boolean; set: FlagHandler } => ({
  takes: true,
  set: (out, value) => set(out, value as string),
});

export function baseFlags(extra: FlagSpec = {}): FlagSpec {
  return {
    "--cwd": valueFlag((out, value) => {
      out.cwd = value;
    }),
    "--project": valueFlag((out, value) => {
      out.project = value;
    }),
    "--json": flag((out) => {
      out.json = true;
    }),
    "-h": flag((out) => {
      out.help = true;
    }),
    "--help": flag((out) => {
      out.help = true;
    }),
    ...extra,
  };
}

// Flags shared by the mango-mem and mango-wiki CLIs (both wrap core/store.ts).
export function storeFlags(): FlagSpec {
  return {
    "--full": flag((out) => {
      out.full = true;
    }),
    "--brief": flag((out) => {
      out.brief = true;
    }),
    "--regex": flag((out) => {
      out.regex = true;
    }),
    "-d": valueFlag((out, value) => {
      out.description = value;
    }),
    "--description": valueFlag((out, value) => {
      out.description = value;
    }),
    "--name": valueFlag((out, value) => {
      out.name = value;
    }),
    "-p": valueFlag((out, value) => {
      ((out.paths as string[] | undefined) ??= []).push(value);
      out.hasPaths = true;
    }),
    "--path": valueFlag((out, value) => {
      ((out.paths as string[] | undefined) ??= []).push(value);
      out.hasPaths = true;
    }),
    "--stdin": flag((out) => {
      out.stdin = true;
    }),
  };
}

export function parseArgs(argv: string[], flags: FlagSpec): ParsedArgs {
  const out: ParsedArgs = {
    command: "",
    positionals: [],
    global: false,
    includeGlobal: true,
    json: false,
    help: false,
  };
  let rest = false;
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (!rest && arg === "--") {
      rest = true;
      continue;
    }
    if (!rest && arg.startsWith("-") && arg !== "-") {
      const spec = flags[arg];
      if (!spec) throw new StoreError(`unknown flag ${arg}`, 2);
      const value = spec.takes ? argv[++i] : undefined;
      if (spec.takes && value === undefined) throw new StoreError(`missing value for ${arg}`, 2);
      spec.set(out, value);
      continue;
    }
    if (!out.command) out.command = arg;
    else out.positionals.push(arg);
  }
  return out;
}
