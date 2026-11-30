// description: Replace an exact text in every file that matches a glob and print each diff
// args: old, new, glob, path
// by: bun-tools
export default async function (args: any = {}) {
  const hits = await search(args.old, args.path ?? ".", { fixed: true, glob: args.glob ?? "*", quiet: true });
  const list = [...new Set(hits.map((hit: any) => hit.file))];
  for (const file of list) await edit(file, args.old, args.new, { all: true });
  print(`${list.length} files changed; undo() reverts all of them`);
}
