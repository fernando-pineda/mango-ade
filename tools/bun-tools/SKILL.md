---
name: bun-tools
description: >-
  Batches searches, file reads, edits and shell commands into one Bun script per step, with an edit history, undo and
  reusable recipes. Use it for every shell command, file read, search and edit, and before repeating a process that
  could be saved as a recipe.
---

# bun-tools

One tool call per step. Put every search, read, edit and command the step needs in one script:

```
mango-tools run "Rename createOrder" <<'EOF'
const [hits] = await Promise.all([search("createOrder", "src"), files("*.test.ts")])
await read("src/order.ts", 1, 80)
await edit("src/order.ts", "old text", "new text")
await run("bun test order")
EOF
```

The text after `run` is a label of 2 to 5 words that says what the step does. It is what the user sees of the call.

Every other shell command is rejected, and so are the native read, edit, write and search tools on project files. Always
quote the heredoc word (`'EOF'`) so the shell leaves the script alone, and put nothing after the closing `EOF` line.

## Helpers

Every helper is a global, is awaited, prints its own result under a `## title` line and returns a value.

| Helper | Returns |
| --- | --- |
| `read(path, from?, to?)` | the text of those lines, `null` when the file is missing |
| `search(pattern, path?, {glob, context, fixed, ignoreCase})` | `[{file, line, text}]`, ripgrep regex |
| `files(glob, path?)` | file paths, ignored files left out |
| `run(cmd, {cwd, env, timeout})` | `{code, ok, out}`, stderr merged into `out` |
| `edit(path, old, new, {all})` | throws on zero matches, and on several unless `all` |
| `edits(path, [[old, new], ...])` | all the edits of one file, or none |
| `write(path, content)` | creates or replaces the file |
| `diff(path?)` | the git diff |
| `history()` | the edit runs of this project, newest first |
| `undo(n?)` | reverts the last `n` scripts that changed files (default 1), refuses when a file changed since |
| `recipes()`, `recipe(name, args)`, `saveRecipe(...)` | see Recipes |
| `mem.{ls,get,for,search,set,rm,reindex,dir}(...)` | per-project and global markdown memories (`mango-mem`) |
| `print(value)` | prints any value |

- Output is capped: 200 lines per result, 40000 characters per script. A long `run` keeps its start and its end.
- To filter before printing, pass `{quiet: true}` as the last argument and `print` only what matters:
  `const t = await run("bun test", {quiet: true}); print(t.out.split("\n").filter((l) => l.includes("fail")).join("\n"))`
- `read`, `search`, `files` and `run` report a failure in their output and the script goes on. `edit`, `edits` and
  `write` throw, the script stops and nothing is written by the failed call.
- Independent calls go in `Promise.all`.

## Text with backticks, quotes or ${}

Do not escape it. Put it in a raw block before the code, then use the name as a variable:

```
mango-tools run "Change the order label" <<'EOF'
<<<OLD
  const label = `order-${id}`;
>>>
<<<NEW
  const label = `order:${id}`;
>>>
await edit("src/order.ts", OLD, NEW)
EOF
```

## History and undo

Every `edit`, `edits`, `write` and `saveRecipe` stores the previous content first. One script is one history entry.
`await undo()` reverts the last script that changed files, `await undo(3)` the last three. Entries are kept 7 days.
From the shell: `mango-tools run history` and `mango-tools run undo 2`.

## Recipes

A recipe is a saved script with arguments. Recipes live outside the project, in `~/.config/mango-tools/recipes/`.

- List them: `await recipes()`.
- Run one inside a script: `await recipe("test-failures", {cmd: "bun test"})`.
- Run one alone: `mango-tools run recipe test-failures cmd="bun test"`.

An individual process that you repeat MUST be saved as a recipe before you finish: the same sequence of steps for a
second time, in this session or a previous one. Use an existing recipe when one fits, and improve it by saving again
under the same name.

```
mango-tools run "Save the test-file recipe" <<'EOF'
<<<CODE
const result = await run(`bun test ${args.file}`, {quiet: true})
print(result.out.split("\n").filter((line) => /fail|error/i.test(line)).join("\n") || "all passed")
return result.ok
>>>
await saveRecipe("test-file", "Run the tests of one file and print only failures", CODE, {args: "file", example: {file: "src/order.test.ts"}})
EOF
```

- `code` is the body of an async function that receives `args`. It uses the same helpers and may `return` a value.
- `{args}` names the arguments, `{example}` runs the recipe once with those arguments and saves only when it works,
  `{project: true}` keeps it for the current project only.
- Leave `example` out for a recipe that changes something it should not change twice.

## Check your work

Read the diff that `edit` prints. After the last edit of a task, run the project's check command in the same script.
