// description: Search a pattern and print each match with its surrounding lines, grouped by file
// args: pattern, path, context
// by: bun-tools
export default async function (args: any = {}) {
  const context = args.context ?? 8;
  const hits = await search(args.pattern, args.path ?? ".", { quiet: true });
  if (hits.length === 0) return print(`no matches for ${args.pattern}`);
  const byFile = Map.groupBy(hits, (hit: any) => hit.file);
  for (const [file, list] of byFile) {
    let end = 0;
    for (const hit of list) {
      if (hit.line <= end) continue;
      end = hit.line + context;
      await read(file, Math.max(1, hit.line - context), end);
    }
  }
}
