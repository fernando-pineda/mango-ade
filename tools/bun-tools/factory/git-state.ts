// description: Print branch, changed files, diff stat and the last commits in one call
// args: commits
// by: bun-tools
export default async function (args: any = {}) {
  await run(`git status -sb && git diff --stat && git log --oneline -${args.commits ?? 5}`);
}
