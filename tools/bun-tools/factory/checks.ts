// description: Run several commands in parallel and print only the ones that fail
// args: cmds
// by: bun-tools
export default async function (args: any = {}) {
  const results = await Promise.all(args.cmds.map((cmd: string) => run(cmd, { quiet: true })));
  const failed = results.map((result: any, i: number) => ({ cmd: args.cmds[i], ...result })).filter((result: any) => !result.ok);
  for (const result of failed) print(`FAILED ${result.cmd} (exit ${result.code})\n${result.out.split("\n").slice(-40).join("\n")}`);
  print(`${results.length - failed.length} of ${results.length} passed`);
  return failed.length === 0;
}
