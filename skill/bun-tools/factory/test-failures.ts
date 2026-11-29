// description: Run a test command and print only the failing lines and the summary
// args: cmd, match
// by: bun-tools
export default async function (args: any = {}) {
  const result = await run(args.cmd, { quiet: true });
  const match = new RegExp(args.match ?? "fail|error|panic|✗|not ok|expected|received|\\d+ pass", "i");
  const lines = result.out.split("\n");
  const keep = lines.filter((line: string) => match.test(line));
  print(`exit ${result.code}, ${lines.length} lines of output\n${(result.ok && keep.length === 0 ? lines.slice(-5) : keep).join("\n")}`);
  return result.ok;
}
