# mango-tools

Skills, rules, turn reminders and hooks for coding agents, in one installer. It is independent of the Mango daemon and
CLI. Antigravity CLI (`agy`) is the only harness supported today; a harness is one folder in `adapters/`.

```
npx @mango-ade/tools                       # pick the tools in a list
npx @mango-ade/tools --tools bun-tools,mango-mem
npx @mango-ade/tools --all
npx @mango-ade/tools --doctor              # check bun, agy, the hooks, the skills and the mango daemon
npx @mango-ade/tools --off [tool]           # stop the rules of every tool or one; measurements keep running
npx @mango-ade/tools --on [tool]
npx @mango-ade/tools --stats                # steps per turn by set of active tools
npx @mango-ade/tools --uninstall [tool] [--purge]
```

From a checkout of the repository, `tools/setup.sh` takes the same arguments.

The installer puts `mango-tools` (and `mango-mem` when `mango-mem` is selected) in `~/.local/bin` (or `~/.bun/bin`). After that the same arguments work as
`mango-tools --doctor`, agents run scripts with `mango-tools run`, and memories are queried via `mango-mem` (or `mango-tools mem`).

`mango-tools --update` installs the newest version from npm with the tools you already have. Recipes, memories and
measurements stay. With `npx`, ask for `@mango-ade/tools@latest`: plain `npx @mango-ade/tools` can reuse an older copy from
its cache.

It needs `bun` and `agy`. `bun-tools` also needs `rg`, `diff` and `git`; `coding-best-practices` needs `npx`.

| Tool | What it installs |
|---|---|
| `bun-tools` | One Bun script per step for searches, reads, edits and commands, with edit history, undo and recipes. Skill, rules, reminder, a gate that allows only `mango-tools run` scripts in the shell and blocks the native file tools. |
| `mango-mem` | Per-project and global markdown memories with `paths:` scoping, nested IDs, `mango-mem` CLI, and `bun-tools` `mem.*` helpers. Skill, rules, reminder. |
| `mango-ade` | The `mango` skill from `skill/mango`. Skill only. |
| `de-slop-communication` | Writing rules for replies and messages. Skill, rules, reminder, a check of the final reply. |
| `coding-best-practices` | Code rules, best-practice skill search per stack with `npx skills`, a review pack per project. Skill, rules, reminder. |
| `mango-orchestration` | Task triage with a builder and reviewer model per level, a planner for large tasks and an advisor. Rules and reminder only. The model table is `mango-orchestration/providers/<harness>.json`. |

Everything is stored outside your repositories:

- `~/.config/mango-tools/`: the installed tools, `recipes/`, `memory/<project>/`, `packs/<project>/`.
- `~/.cache/mango-tools/history/`: the edit history of `bun-tools`, kept 7 days.
- `~/.local/state/mango-tools/`: measurements per conversation.
- `~/.local/bin/mango-tools` and `~/.local/bin/mango-mem`: two-line launchers.

One hook process runs per harness event. Each tool is a folder with a `tool.ts` that declares its parts: session rule,
turn reminder line, gate, check after a tool call, request at the end of a turn, and skill.
