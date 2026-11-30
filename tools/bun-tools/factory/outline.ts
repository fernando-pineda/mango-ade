// description: Print the declarations of files with their line numbers, to read only what is needed
// args: glob, path
// by: bun-tools
export default async function (args: any = {}) {
  const match = "^\\s*(export |pub |async |static |public |private |protected )*(function|class|interface|type|enum|const|def|fn|struct|impl|trait|mod|func)\\s+\\w+";
  await search(match, args.path ?? ".", { glob: args.glob ?? "*" });
}
